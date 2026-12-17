// Background scheduler: due reminders and recurring watches.
// Runs on a 60-second tick. Watches check an inbox or a web page and notify
// the user when something new arrives.
// All code, comments, log messages and docs in this project are English only.

import * as store from './store.js';
import type { ScheduledJobRow } from './scheduled-jobs.js';
import { emailService } from './tools/email.js';
import { browserService } from './tools/browser.js';
import { cleanupAttachments } from './tools/attachments.js';
import { ResourceRuntime, sharedResourceRuntime } from './resource-runtime.js';
import { ResourceLane } from './turn-lane.js';
import { buildBriefing, buildFollowUp, parseProactiveConfig, patrolDecision, type PatrolState } from './proactive.js';

export interface SchedulerDeps {
  mailboxLane?: ResourceLane;
  resourceRuntime?: ResourceRuntime;
  notify: (title: string, body: string) => void;
  // Logical job orchestration owns no lease; acquire only at read/model phases.
  runScheduledJob?: (job: ScheduledJobRow, signal: AbortSignal) => Promise<void>;
}

function nextRunAt(intervalMinutes: number): string {
  return new Date(Date.now() + intervalMinutes * 60_000).toISOString();
}

export class Scheduler {
  private timer: NodeJS.Timeout | null = null;
  private runningJobs = new Set<string>();
  private tasks = new Set<Promise<void>>();
  private ticking?: Promise<void>;
  private controller = new AbortController();
  private readonly runtime: ResourceRuntime;
  private readonly mailbox: ResourceLane;
  isBusy(): boolean { return !!this.ticking || this.runningJobs.size > 0; }

  constructor(private deps: SchedulerDeps) {
    this.runtime=deps.resourceRuntime??deps.mailboxLane?.resourceRuntime??sharedResourceRuntime();
    this.mailbox=deps.mailboxLane??new ResourceLane(2,20,this.runtime);
    if(this.mailbox.resourceRuntime!==this.runtime)throw Error('Scheduler and mailbox must share resource runtime');
  }

  // Detached jobs may be between leases when the runtime starts draining.
  private readonly onRuntimeShutdown = () => this.stop();

  start(): void {
    if (this.timer || this.runtime.closed) return;
    if(this.controller.signal.aborted){if(this.isBusy())return;this.controller=new AbortController();}
    this.runtime.shutdownSignal.addEventListener('abort', this.onRuntimeShutdown, { once: true });
    this.timer = setInterval(() => {
      void this.tick().catch((e) => console.error('[scheduler]', e));
    }, 60_000);
    void this.tick().catch((e) => console.error('[scheduler]', e));
  }

  stop(): void {
    this.runtime.shutdownSignal.removeEventListener('abort', this.onRuntimeShutdown);
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.controller.abort();
  }
  async shutdown(): Promise<void> {
    this.stop();
    await Promise.allSettled([...(this.ticking?[this.ticking]:[]),...this.tasks]);
  }

  private async tick(): Promise<void> {
    if (this.ticking || this.controller.signal.aborted || this.runtime.closed) return;
    const signal=this.controller.signal;
    const work=this.tickImpl(signal);
    this.ticking=work;
    try { await work; } finally { this.ticking=undefined; }
  }

  private async tickImpl(signal:AbortSignal): Promise<void> {
    const now = new Date();
    // Daily cleanup of cached email attachments (temp folder only).
    try {
      this.runAttachmentCleanup(now);
    } catch (e) {
      console.error('[scheduler] attachment cleanup failed:', e);
    }
    // Due reminders.
    for (const r of store.listReminders(false)) {
      if(signal.aborted)return;
      if (new Date(r.remindAt) <= now) {
        this.deps.notify('Reminder', r.title);
        store.completeReminder(r.id);
      }
    }
    // Active watches that are due.
    for (const w of store.listWatches()) {
      if(signal.aborted)return;
      if (!w.active) continue;
      if (w.nextRunAt && new Date(w.nextRunAt) > now) continue;
      const interval = Number(w.config.intervalMinutes ?? 60);
      try {
        if (w.kind === 'email') await this.runEmailWatch(w,signal);
        else if (w.kind === 'web') await this.runWebWatch(w,signal);
      } catch (e) {
        if(signal.aborted||this.runtime.closed)return;
        console.error(`[scheduler] watch ${w.name} failed:`, e);
        // Admission refusal is not an executed watch; leave it due.
        if(e instanceof RangeError||e instanceof Error&&/queue full/.test(e.message))continue;
      }
      if(signal.aborted||this.runtime.closed)return;
      store.markWatchRun(w.id, nextRunAt(interval));
    }
    // Proactive patrol (opt-in, default off, local data only): morning
    // briefing + follow-up on overdue/blocked tracked items, silent in
    // quiet hours. Briefings land in local notifications.
    try {
      this.runProactivePatrol(now);
    } catch (e) {
      console.error('[scheduler] proactive patrol failed:', e);
    }
    // Scheduled jobs remain detached and deduplicated. Their read and model
    // phases use the same runtime; never lease the orchestration itself.
    if (this.deps.runScheduledJob) {
      for (const job of store.listScheduledJobs()) {
        if(signal.aborted||this.runtime.closed)return;
        if(this.runningJobs.size>=20)break;
        if (!job.active || !job.nextRunAt) continue;
        if (new Date(job.nextRunAt) > now) continue;
        if (this.runningJobs.has(job.id)) continue;
        this.runningJobs.add(job.id);
        const task=Promise.resolve().then(()=>{signal.throwIfAborted();return this.deps.runScheduledJob!(job,signal);})
          .catch((e) => {if(!signal.aborted)console.error(`[scheduler] scheduled job ${job.name} failed:`, e);})
          .finally(() => {this.runningJobs.delete(job.id);this.tasks.delete(task);});
        this.tasks.add(task);
      }
    }
  }

  private runProactivePatrol(now: Date): void {
    const config = parseProactiveConfig(store.getSetting('proactive-config', ''));
    if (!config.enabled) return;
    let state: PatrolState = { lastBriefingDate: null, lastFollowUpAt: null };
    try { state = { ...state, ...JSON.parse(store.getSetting('proactive-state', '{}')) }; } catch { /* fresh state */ }
    const action = patrolDecision(config, state, now);
    if (action === 'none') return;
    if (action === 'briefing') {
      const dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString();
      const dayEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).toISOString();
      const body = buildBriefing({
        tracked: store.listTrackedItems(),
        tasks: store.listTasks(undefined),
        reminders: store.listReminders(false),
        events: store.listEvents(dayStart, dayEnd),
      }, now);
      this.deps.notify('Morning briefing', body);
      store.addNotification('briefing', 'Morning briefing', body);
      state.lastBriefingDate = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    } else {
      const body = buildFollowUp(store.listTrackedItems(), now);
      state.lastFollowUpAt = now.toISOString();
      if (body) {
        this.deps.notify('Follow-up', body);
        store.addNotification('follow-up', 'Follow-up', body);
      }
    }
    store.setSetting('proactive-state', JSON.stringify(state));
  }

  /**
   * Delete cached attachment copies older than the retention setting
   * (default 60 days, configurable in Settings). Runs at most once a day;
   * only files inside the attachments temp folder are ever deleted.
   */
  private runAttachmentCleanup(now: Date): void {
    const lastRun = store.getSetting('attachmentCleanupLastRun', '');
    if (lastRun) {
      const last = new Date(lastRun).getTime();
      if (!Number.isNaN(last) && now.getTime() - last < 24 * 60 * 60 * 1000) return;
    }
    store.setSetting('attachmentCleanupLastRun', now.toISOString());
    const result = cleanupAttachments(now);
    if (!result.skipped && result.deleted > 0) {
      console.log(
        `[scheduler] attachment cleanup: deleted ${result.deleted} file(s), freed ${(result.freedBytes / 1024).toFixed(0)} KB`,
      );
    }
  }

  private async runEmailWatch(w: store.WatchRow,signal:AbortSignal): Promise<void> {
    const accountId = String(w.config.accountId ?? '');
    const from = String(w.config.from ?? '');
    const keyword = String(w.config.keyword ?? '');
    const sinceMinutes = Number(w.config.intervalMinutes ?? 60);
    if (!accountId) return;
    const seenKey = `watch-seen:${w.id}`;
    const lastSeen = store.getSetting(seenKey, '');
    // listInbox + client-side filters: the inbox search is plain-text only,
    // so sender/keyword filtering is done here.
    const messages=await this.mailbox.read(accountId,()=>emailService.listInbox(accountId,30),signal);
    signal.throwIfAborted();
    if(this.runtime.closed)return;
    let fresh = messages.filter((m) => new Date(m.date).getTime() > Date.now() - sinceMinutes * 60_000);
    if (from) {
      const f = from.toLowerCase();
      fresh = fresh.filter((m) => m.from.toLowerCase().includes(f));
    }
    if (keyword) {
      const k = keyword.toLowerCase();
      fresh = fresh.filter((m) => `${m.subject} ${m.snippet}`.toLowerCase().includes(k));
    }
    if (fresh.length === 0) return;
    const newest = fresh[0];
    if (lastSeen && newest.uid <= Number(lastSeen)) return;
    store.setSetting(seenKey, String(newest.uid));
    const body = `${fresh.length} new message(s)${from ? ` from ${from}` : ''}${keyword ? ` matching "${keyword}"` : ''}: ${newest.subject}`;
    this.deps.notify(`Watch: ${w.name}`, body);
    // Also record it for the companion phone app, which polls notifications.
    store.addNotification('watch', `Watch: ${w.name}`, body);
  }

  private async runWebWatch(w: store.WatchRow,signal:AbortSignal): Promise<void> {
    const url = String(w.config.url ?? '');
    const keyword = String(w.config.keyword ?? '');
    if (!url || !keyword) return;
    // Browser provider currently has no signal argument. Keep the lease until
    // its finally/close settles, then suppress notifications after stop.
    const page = await this.runtime.run({owner:'watch:'+w.id,kind:'browser-io',priority:'background',signal},()=>browserService.fetchPageText(url));
    signal.throwIfAborted();
    if(this.runtime.closed)return;
    if (page.text.toLowerCase().includes(keyword.toLowerCase())) {
      this.deps.notify(`Watch: ${w.name}`, `Keyword "${keyword}" found on ${url}.`);
    }
  }
}
