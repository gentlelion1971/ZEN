// Scheduled-job tools (v0.2.28): the orchestrator's way to create,
// list and cancel scheduled jobs the user asked for in plain chat
// language. Scheduling is built into the app — the model must NEVER
// suggest cron, Windows Task Scheduler, Zapier, IFTTT, custom scripts
// or an API for scheduling (the system prompt says so too).
// All code, comments, log messages and docs in this project are English only.

import * as store from '../store.js';
import {
  defaultJobName,
  describeJob,
  describeSchedule,
  nextRunAfter,
  parseSchedule,
  parseScheduleObject,
  type ScheduledJobRow,
} from '../scheduled-jobs.js';
import type { ToolDefinition } from './types.js';

/** Hook the main process registers: creating the first job turns on
 *  background running (tray) so the job can fire while the window is
 *  closed. Optional — the tools work without it. */
let onFirstJobCreated: (() => void) | null = null;
export function setScheduledJobHooks(hooks: { onFirstJobCreated?: () => void }): void {
  onFirstJobCreated = hooks.onFirstJobCreated ?? null;
}

/** Find the job a cancel request means: by id, by name, or by clock
 *  time ("cancel the 7am scan"). Returns the match, or an error string
 *  when nothing matches or several match. Pure, unit-tested. */
export function findJobToCancel(
  jobs: ScheduledJobRow[],
  args: { id?: string; name?: string; time?: string },
): { job?: ScheduledJobRow; error?: string } {
  if (args.id) {
    const job = jobs.find((j) => j.id === args.id);
    return job ? { job } : { error: `No scheduled job with id ${args.id}.` };
  }
  let matches = jobs;
  if (args.name) {
    const needle = args.name.toLowerCase();
    matches = matches.filter((j) => j.name.toLowerCase().includes(needle));
  }
  if (args.time) {
    const t = args.time.trim();
    matches = matches.filter((j) => {
      const schedule = parseScheduleObject(j.schedule);
      if (schedule?.kind === 'daily') return schedule.time === t;
      if (schedule?.kind === 'once') {
        const at = new Date(schedule.at);
        return `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}` === t;
      }
      return false;
    });
  }
  if (matches.length === 0) return { error: 'No scheduled job matches that. Use scheduled_job_list to see the jobs.' };
  if (matches.length > 1) {
    return { error: `Several jobs match: ${matches.map((j) => j.name).join(', ')}. Please say which one.` };
  }
  return { job: matches[0] };
}

export const scheduledJobTools: ToolDefinition[] = [
  {
    name: 'scheduled_job_create',
    description:
      'Create a scheduled job the user asked for in plain language. Use this whenever the user wants something done on a schedule ("every morning 7am scan my mailbox", "every weekday at 8:30 check my email"). Scheduling is built into the app — never say you cannot do scheduled tasks, and never suggest cron, Windows Task Scheduler, Zapier, IFTTT, custom scripts, or an API. The schedule is plain words, e.g. "every morning 7am", "every weekday at 8:30", "tomorrow at 3pm".',
    parameters: {
      type: 'object',
      properties: {
        task: {
          type: 'string',
          description: 'What the job does. "mail-scan" = scan the mailbox for urgent mail.',
          enum: ['mail-scan'],
        },
        schedule: {
          type: 'string',
          description: 'When it runs, in the user\'s own words, e.g. "every morning 7am", "every weekday at 8:30", "tomorrow at 3pm".',
        },
        name: { type: 'string', description: 'Optional short name for the job, e.g. "Morning mailbox scan".' },
        accountId: { type: 'string', description: 'Optional email account id for a mail scan (all accounts when omitted).' },
      },
      required: ['task', 'schedule'],
    },
    requiresConfirmation: false,
    handler: async (args) => {
      const scheduleText = String(args.schedule ?? '').trim();
      if (!scheduleText) return { ok: false, error: 'I need a time for the schedule — for example "every morning 7am".' };
      const schedule = parseSchedule(scheduleText);
      if (!schedule) {
        return {
          ok: false,
          error:
            'I could not understand when that should run. Please say a time like "every morning 7am" or "every weekday at 8:30" — and say morning or evening when the hour could be either.',
        };
      }
      const next = nextRunAfter(schedule);
      if (!next) {
        return { ok: false, error: 'That time is already past. Please pick a future time.' };
      }
      // No duplicate mail scans on the same schedule.
      const existing = store.listScheduledJobs().find((j) => j.kind === 'mail-scan' && j.schedule === JSON.stringify(schedule));
      if (existing) {
        return {
          ok: false,
          error: `You already have a mailbox scan ${describeSchedule(schedule)} ("${existing.name}"). Cancel that one first if you want to replace it.`,
        };
      }
      const hour = schedule.kind === 'daily' ? parseInt(schedule.time.split(':')[0], 10) : new Date(schedule.at).getHours();
      const name =
        (args.name as string | undefined)?.trim() ||
        (args.task === 'mail-scan' && hour < 12 ? 'Morning mailbox scan' : defaultJobName('mail-scan'));
      const hadJobs = store.listScheduledJobs().length > 0;
      const job = store.createScheduledJob(
        name,
        'mail-scan',
        JSON.stringify(schedule),
        { accountId: (args.accountId as string | undefined) ?? null },
        next.toISOString(),
      );
      if (!hadJobs) onFirstJobCreated?.();
      return {
        ok: true,
        data: {
          id: job.id,
          name: job.name,
          schedule: describeSchedule(schedule),
          nextRun: next.toISOString(),
          note: 'The job runs while OpenBuddy is open. Background running (tray) is turned on so it also runs while the window is closed — turn on "Start with Windows" in Settings so the morning scan happens after a restart.',
        },
      };
    },
  },
  {
    name: 'scheduled_job_list',
    description: 'List the user\'s scheduled jobs (name, schedule, next run, last result, whether paused).',
    parameters: { type: 'object', properties: {} },
    requiresConfirmation: false,
    handler: async () => {
      const jobs = store.listScheduledJobs();
      return {
        ok: true,
        data: {
          jobs: jobs.map((j) => ({
            id: j.id,
            name: j.name,
            kind: j.kind,
            description: describeJob(j),
            active: j.active === 1,
            nextRunAt: j.nextRunAt,
            lastResult: j.lastResult,
          })),
        },
      };
    },
  },
  {
    name: 'scheduled_job_cancel',
    description: 'Cancel (delete) a scheduled job. Find it by id, by name, or by clock time ("cancel the 7am scan").',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Job id from scheduled_job_list.' },
        name: { type: 'string', description: 'Name or part of the name, e.g. "mailbox scan".' },
        time: { type: 'string', description: 'Clock time "HH:MM" (24-hour), e.g. "07:00".' },
      },
    },
    requiresConfirmation: false,
    handler: async (args) => {
      const found = findJobToCancel(store.listScheduledJobs(), {
        id: (args.id as string | undefined) ?? undefined,
        name: (args.name as string | undefined) ?? undefined,
        time: (args.time as string | undefined) ?? undefined,
      });
      if (!found.job) return { ok: false, error: found.error ?? 'No scheduled job matches that.' };
      store.deleteScheduledJob(found.job.id);
      return { ok: true, data: { cancelled: found.job.name } };
    },
  },
];
