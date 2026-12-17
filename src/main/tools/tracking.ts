// Tools for goals/commitments tracking, people/groups profiles and
// proactive patrol settings. The front-desk model decides when to use
// them; host code validates lifecycle rules (closing needs evidence,
// profile facts need user approval, patrol is opt-in local only).
// All code, comments and docs in this project are English only.
import * as store from '../store.js';
import {
  describeItem, logActivity, normalizeNewItem, transition,
  TRACKED_KINDS, TRACKED_STATUSES, type TrackedStatus,
} from '../goals-tracking.js';
import {
  buildPeopleContext, listProfileProposals, listProfiles, queueProfileProposal,
  readProfile, type ProfileKind,
} from '../people-profiles.js';
import { parseProactiveConfig } from '../proactive.js';
import { shell } from 'electron';
import { readSoulMemory } from '../personal-memory.js';
import type { ToolDefinition } from './types.js';

/** Known ZEN profile files resolve instantly by name - never scan the
 *  disk for a file ZEN itself owns (owner screenshot 2026-12-17: a
 *  300k-file scan for SOUL context, then a failed launch gate). */
export function knownProfileFile(dataDir: string, which: string): string | null {
  const files = readSoulMemory(dataDir);
  const key = which.trim().toLowerCase().replace(/\.md$/, '');
  if (key === 'soul') return files.soulPath;
  if (key === 'memory') return files.memoryPath;
  if (key === 'user') return files.userPath;
  return null;
}

export const PROACTIVE_SETTING_KEY = 'proactive-config';
export const PROACTIVE_STATE_KEY = 'proactive-state';

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

export const trackingTools: ToolDefinition[] = [
  {
    name: 'tracking_create',
    description:
      'Track a durable goal, commitment, reservation, delivery or ongoing project the user cares about beyond this chat. ' +
      'Open an item when the commitment becomes concrete (booked, ordered, promised, decided). ' +
      'For a simple to-do use task_create instead.',
    parameters: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: TRACKED_KINDS },
        title: { type: 'string', description: 'Short outcome title, e.g. "Flight to Chicago" or "Learn to swim".' },
        detail: { type: 'string', description: 'Optional context: who, where, reference the user gave.' },
        dueAt: { type: 'string', description: 'Optional due date/time in ISO format.' },
      },
      required: ['kind', 'title'],
    },
    requiresConfirmation: false,
    handler: async (args, ctx) => {
      try {
        const item = store.createTrackedItem(normalizeNewItem({
          kind: args.kind as never, title: String(args.title ?? ''),
          detail: str(args.detail), dueAt: str(args.dueAt) ?? null, projectId: ctx.projectId,
        }));
        return { ok: true, data: { id: item.id, item: describeItem(item) } };
      } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
    },
  },
  {
    name: 'tracking_list',
    description: 'List tracked goals, commitments, reservations, deliveries and projects with status and due dates.',
    parameters: {
      type: 'object',
      properties: { includeClosed: { type: 'boolean', description: 'Also show completed/cancelled items.' } },
    },
    requiresConfirmation: false,
    handler: async (args, ctx) => {
      const items = store.listTrackedItems(ctx.projectId ?? undefined)
        .filter((i) => args.includeClosed === true || !['completed', 'cancelled'].includes(i.status));
      return { ok: true, data: { items: items.map((i) => ({ id: i.id, summary: describeItem(i), dueAt: i.dueAt })) } };
    },
  },
  {
    name: 'tracking_update',
    description:
      'Log progress on a tracked item, or change its status (open/waiting/blocked). ' +
      'Logging progress never closes an item; use tracking_close with evidence for that.',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Item id from tracking_list.' },
        note: { type: 'string', description: 'Progress note to log.' },
        status: { type: 'string', enum: ['open', 'waiting', 'blocked'] },
        dueAt: { type: 'string', description: 'New due date/time in ISO format.' },
      },
      required: ['id'],
    },
    requiresConfirmation: false,
    handler: async (args) => {
      const item = store.getTrackedItem(String(args.id ?? ''));
      if (!item) return { ok: false, error: 'No tracked item with that id. Use tracking_list.' };
      try {
        let patch = {};
        if (str(args.note)) patch = { ...patch, ...logActivity(item, str(args.note)!) };
        if (str(args.status)) patch = { ...patch, ...transition(item, str(args.status) as TrackedStatus, undefined) };
        if (str(args.dueAt)) patch = { ...patch, dueAt: new Date(str(args.dueAt)!).toISOString() };
        const next = store.updateTrackedItem(item.id, patch)!;
        return { ok: true, data: { item: describeItem(next) } };
      } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
    },
  },
  {
    name: 'tracking_close',
    description:
      'Close a tracked item as completed or cancelled. Requires evidence of the outcome ' +
      '(delivery received, cancellation confirmed, goal reached) - never close on a guess.',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        status: { type: 'string', enum: ['completed', 'cancelled'] },
        evidence: { type: 'string', description: 'What proves the outcome, in the user\'s or a receipt\'s words.' },
      },
      required: ['id', 'status', 'evidence'],
    },
    requiresConfirmation: false,
    handler: async (args) => {
      const item = store.getTrackedItem(String(args.id ?? ''));
      if (!item) return { ok: false, error: 'No tracked item with that id. Use tracking_list.' };
      try {
        const next = store.updateTrackedItem(item.id,
          transition(item, String(args.status) as TrackedStatus, str(args.evidence)))!;
        return { ok: true, data: { item: describeItem(next) } };
      } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
    },
  },
  {
    name: 'people_profile',
    description:
      'Read or list the user\'s local people/groups memory profiles (one Markdown page per person or group). ' +
      'Use before answering about a person or group the user deals with. Profiles are private local data.',
    parameters: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['people', 'groups'] },
        name: { type: 'string', description: 'Person or group name; omit to list all pages.' },
        query: { type: 'string', description: 'Optional topic to retrieve relevant cited facts for.' },
      },
    },
    requiresConfirmation: false,
    handler: async (args) => {
      const dataDir = store.getDataDir();
      const kind = (str(args.kind) === 'groups' ? 'groups' : 'people') as ProfileKind;
      if (str(args.query)) {
        return { ok: true, data: { context: buildPeopleContext(dataDir, str(args.query)!) || 'No relevant profile facts.' } };
      }
      if (str(args.name)) {
        const page = readProfile(dataDir, kind, str(args.name)!);
        return page
          ? { ok: true, data: { name: page.name, content: page.content, citation: `[${kind}:${page.slug}.md]` } }
          : { ok: false, error: `No ${kind} profile for "${str(args.name)}" yet. Propose facts with people_profile_propose.` };
      }
      return { ok: true, data: {
        people: listProfiles(dataDir, 'people').map((p) => p.name),
        groups: listProfiles(dataDir, 'groups').map((p) => p.name),
        pendingProposals: listProfileProposals(dataDir).length,
      } };
    },
  },
  {
    name: 'people_profile_propose',
    description:
      'Propose a durable fact for a person/group profile. It enters an approval queue and is ' +
      'only saved after the user approves it in the Memory view. Never propose credentials or secrets.',
    parameters: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['people', 'groups'] },
        name: { type: 'string' },
        fact: { type: 'string', description: 'One short self-contained fact.' },
      },
      required: ['name', 'fact'],
    },
    requiresConfirmation: false,
    handler: async (args) => {
      try {
        const kind = (str(args.kind) === 'groups' ? 'groups' : 'people') as ProfileKind;
        const proposal = queueProfileProposal(store.getDataDir(), kind, String(args.name ?? ''), String(args.fact ?? ''), null);
        return { ok: true, data: proposal
          ? { queued: true, note: 'Queued for user approval in the Memory view; not saved yet.' }
          : { queued: false, note: 'Already known or already queued; nothing added.' } };
      } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
    },
  },
  {
    name: 'zen_open_profile_file',
    description:
      'Open or reveal a known ZEN profile file (SOUL.md, MEMORY.md, USER.md) or a people/groups page instantly by name. ' +
      'These files live in the private profile folder; NEVER search or scan the disk for them. ' +
      'Low-risk and reversible: no confirmation. Prefer telling the user the Memory view edits them in the GUI.',
    parameters: {
      type: 'object',
      properties: {
        file: { type: 'string', description: '"soul", "memory", "user", or a person/group profile name.' },
        kind: { type: 'string', enum: ['people', 'groups'], description: 'For a profile page name.' },
        action: { type: 'string', enum: ['open', 'reveal'], description: 'open in the default editor (default) or reveal in the file manager.' },
      },
      required: ['file'],
    },
    requiresConfirmation: false,
    handler: async (args) => {
      const dataDir = store.getDataDir();
      const name = String(args.file ?? '');
      let file = knownProfileFile(dataDir, name);
      if (!file) {
        const kind = (str(args.kind) === 'groups' ? 'groups' : 'people') as ProfileKind;
        file = readProfile(dataDir, kind, name)?.filePath
          ?? readProfile(dataDir, kind === 'people' ? 'groups' : 'people', name)?.filePath
          ?? null;
      }
      if (!file) return { ok: false, error: `No known ZEN profile file named "${name}". Known files: SOUL.md, MEMORY.md, USER.md, and people/groups pages. Do not scan the disk for them.` };
      if (args.action === 'reveal') { shell.showItemInFolder(file); return { ok: true, data: { revealed: file } }; }
      const error = await shell.openPath(file);
      return error ? { ok: false, error } : { ok: true, data: { opened: file, note: 'Also editable in the Memory view.' } };
    },
  },
  {
    name: 'proactive_patrol',
    description:
      'Read or change proactive patrol: opt-in morning briefing and follow-up checks on tracked items, ' +
      'from local data only, with quiet hours. Default off. Enabling/disabling asks the user to confirm.',
    parameters: {
      type: 'object',
      properties: {
        enabled: { type: 'boolean' },
        briefingTime: { type: 'string', description: 'Local HH:MM, e.g. "07:30".' },
        quietStart: { type: 'string', description: 'Local HH:MM.' },
        quietEnd: { type: 'string', description: 'Local HH:MM.' },
      },
    },
    requiresConfirmation: true,
    handler: async (args) => {
      const current = parseProactiveConfig(store.getSetting(PROACTIVE_SETTING_KEY, ''));
      const next = parseProactiveConfig(JSON.stringify({
        ...current,
        ...(typeof args.enabled === 'boolean' ? { enabled: args.enabled } : {}),
        ...(str(args.briefingTime) ? { briefingTime: str(args.briefingTime) } : {}),
        ...(str(args.quietStart) ? { quietStart: str(args.quietStart) } : {}),
        ...(str(args.quietEnd) ? { quietEnd: str(args.quietEnd) } : {}),
      }));
      store.setSetting(PROACTIVE_SETTING_KEY, JSON.stringify(next));
      return { ok: true, data: { config: next, note: next.enabled
        ? 'Patrol on: morning briefing and follow-ups from local data only, silent in quiet hours.'
        : 'Patrol off.' } };
    },
  },
];

export { TRACKED_STATUSES };
