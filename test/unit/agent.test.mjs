// Unit tests for the chat-agent email fixes (src/main/agent.ts, agent-log.ts,
// src/main/tools/email.ts).
// Regression test for v0.2.11: the Email view listed messages while the chat
// agent kept refusing email with "I'm unable to retrieve any emails...".
// The refusal was not in code — it was model-generated — and once saved to
// the chat history every later turn copied it, because tool calls/results
// are in-memory only and the history holds only user + assistant text.
// The system prompt only nudged the model ("call the email tools... never
// claim you cannot access email"), with no MUST and no ban on answering
// without a tool call. Separately, in a project chat (default permissions
// allow no email accounts) the tool failed with a bare "not allowed"
// message the model paraphrased away, and the prompt still listed the
// accounts — a trap with no hint of the fix.
// Run: npm run build && npm run test:unit
// All code, comments, log messages and docs in this project are English only.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildSystemPrompt } from '../../dist/main/agent.js';
import { logAgentEvent } from '../../dist/main/agent-log.js';
import { emailTools } from '../../dist/main/tools/email.js';
import { __dataDir } from './store-stub.mjs';

const ACCOUNTS = [{ id: 'acct-gmail-1', label: 'test-user@example.com', username: 'test-user@example.com' }];
const MAIN_PERMS = {
  allowedFolders: [],
  canSendEmail: true,
  allowedEmailAccounts: ['*'],
  canBrowseWeb: true,
  canRunBrowser: true,
  canWriteFiles: true,
  canRunCommands: false,
};
const PROJECT_PERMS_NONE = { ...MAIN_PERMS, canSendEmail: false, allowedEmailAccounts: [] };

test('buildSystemPrompt: email rule is a MUST with the exact tool sequence', () => {
  const prompt = buildSystemPrompt([], null, ACCOUNTS, MAIN_PERMS);
  assert.match(prompt, /MUST call email_list_accounts first/);
  assert.match(prompt, /email_list_inbox/);
  assert.match(prompt, /in this same turn, before writing any reply/);
  assert.match(prompt, /without first calling an email tool in this turn/);
  assert.match(prompt, /quote that exact error message/);
});

test('buildSystemPrompt: charts and diagrams — format, table alongside, mermaid', () => {
  const prompt = buildSystemPrompt([], null, ACCOUNTS, MAIN_PERMS);
  // The exact ```chart JSON format the renderer parses (chart-spec.ts).
  assert.match(prompt, /```chart/);
  assert.match(prompt, /"type": "bar" \| "line" \| "pie" \| "scatter"/);
  assert.match(prompt, /"labels": \["\.\.\."\]/);
  assert.match(prompt, /exactly one dataset/);
  // The numbers must also appear as plain text next to the chart.
  assert.match(prompt, /ALWAYS also give the same numbers as a plain table or list/);
  // Diagrams use a mermaid fence, kept small.
  assert.match(prompt, /```mermaid/);
  assert.match(prompt, /flowchart TD/);
  // The math line from v0.2.18 is still there, untouched.
  assert.match(prompt, /write formulas as LaTeX math/);
  assert.match(prompt, /escaped dollar sign/);
});

test('buildSystemPrompt: charts — data first, worked NVDA example, never echo raw tool JSON (v0.2.23)', () => {
  const prompt = buildSystemPrompt([], null, ACCOUNTS, MAIN_PERMS);
  // A chart needs a SERIES: the model must fetch it before drawing.
  assert.match(prompt, /A chart needs a SERIES of points, never a single number/);
  assert.match(prompt, /call web_search FIRST/);
  // The concrete worked example for the exact request that failed.
  assert.match(prompt, /show me the nvidia stock price in the last month in a graph/);
  assert.match(prompt, /table of dates and closing prices/);
  assert.match(prompt, /about 20 trading days/);
  // The bare-JSON-blob failure must not repeat.
  assert.match(prompt, /never echo raw tool output/);
  assert.match(prompt, /\{"price": "\$150\.49"\}/);
  assert.match(prompt, /tool results are inputs for your answer, not the answer itself/);
});

test('buildSystemPrompt: created files — real folder, never claim without a tool path (v0.2.23)', () => {
  const prompt = buildSystemPrompt([], null, ACCOUNTS, MAIN_PERMS, 'qwen3:14b (local Ollama model)', 'D:\\OpenBuddy Files');
  assert.match(prompt, /"OpenBuddy Files" folder: D:\\OpenBuddy Files/);
  assert.match(prompt, /never invent a path like \/path\/to\/answer\.docx/);
  assert.match(prompt, /NEVER claim a file was created unless a file tool returned \{"created": true, "path": "\.\.\."\}/);
  assert.match(prompt, /quote that exact path/);
  assert.match(prompt, /warn the user in plain language before saving/);
  // Without a folder the rule is omitted, not half-written.
  const noFolder = buildSystemPrompt([], null, ACCOUNTS, MAIN_PERMS);
  assert.doesNotMatch(noFolder, /OpenBuddy Files/);
});

test('buildSystemPrompt: app self-knowledge — OpenBuddy has an avatar and avatar_set (v0.2.24)', () => {
  // The model answered "I don't have an avatar" because nothing told it
  // what OpenBuddy is. The prompt must now name the app, the avatar, the
  // tool, and the Settings path — and the image-generation limit.
  const prompt = buildSystemPrompt([], null, ACCOUNTS, MAIN_PERMS);
  assert.match(prompt, /You are OpenBuddy — the assistant in this desktop app/);
  assert.match(prompt, /Never say you do not have an avatar/);
  assert.match(prompt, /avatar_set tool/);
  assert.match(prompt, /Settings → Assistant avatar/);
  assert.match(prompt, /PNG\/JPG\/WebP under 2 MB/);
  assert.match(prompt, /Today view shows today/);
  assert.match(prompt, /phone button in the composer/);
  // v0.2.26: image generation now EXISTS (image_generate tool) — the
  // model must never say it cannot draw.
  assert.match(prompt, /generate a picture from a description \(call the image_generate tool/);
  assert.match(prompt, /never say you cannot draw/);
  assert.doesNotMatch(prompt, /image generation is not available yet/);
});

test('buildSystemPrompt: project with no allowed accounts says so and names the fix', () => {
  const project = { id: 'proj-1', name: 'email scanning', notes: '', folderPath: '', permissions: PROJECT_PERMS_NONE };
  const prompt = buildSystemPrompt([], project, ACCOUNTS, PROJECT_PERMS_NONE);
  assert.match(prompt, /NO email accounts are allowed in this project/);
  assert.match(prompt, /Per-project permissions/);
  assert.match(prompt, /allowedEmailAccounts/);
});

test('buildSystemPrompt: project with "*" allows all accounts', () => {
  // The access line is only added for a project chat (main chat has no
  // project, and its permissions are ['*'] by construction).
  const project = { id: 'proj-1', name: 'general', notes: '', folderPath: '', permissions: MAIN_PERMS };
  const prompt = buildSystemPrompt([], project, ACCOUNTS, MAIN_PERMS);
  assert.match(prompt, /all connected accounts are allowed/);
});

test('email_list_inbox: project-blocked error names the project and the fix', async () => {
  const tool = emailTools.find((t) => t.name === 'email_list_inbox');
  assert.ok(tool, 'email_list_inbox tool not found');
  const result = await tool.handler(
    { accountId: 'acct-gmail-1' },
    { projectId: 'proj-email-scanning', permissions: PROJECT_PERMS_NONE },
  );
  assert.equal(result.ok, false);
  assert.match(result.error, /acct-gmail-1/);
  assert.match(result.error, /proj-email-scanning/);
  assert.match(result.error, /Per-project permissions/);
  assert.match(result.error, /allowedEmailAccounts/);
});

test('logAgentEvent: writes tool name, ok and error only — no bodies or secrets', () => {
  const logPath = path.join(__dataDir(), 'agent-log.jsonl');
  logAgentEvent({ type: 'tool', chatId: 'chat-1', projectId: null, tool: 'email_list_inbox', ok: false, error: 'boom' });
  const lines = fs.readFileSync(logPath, 'utf8').trim().split('\n');
  const last = JSON.parse(lines[lines.length - 1]);
  assert.equal(last.tool, 'email_list_inbox');
  assert.equal(last.ok, false);
  assert.equal(last.error, 'boom');
  assert.ok(!('args' in last) && !('body' in last) && !('password' in last));
});

test('buildSystemPrompt: empty email search must be reported empty, never filled with recent mail', () => {
  const prompt = buildSystemPrompt([], null, ACCOUNTS, MAIN_PERMS);
  assert.match(prompt, /No emails found for/);
  assert.match(prompt, /NEVER fill an empty search by listing recent inbox mail/);
  assert.match(prompt, /NEVER call email_list_inbox as a substitute for a failed search/);
  assert.match(prompt, /sports\.example\.org/);
});

test('buildSystemPrompt: empty email search MUST be retried with different terms before answering', () => {
  const prompt = buildSystemPrompt([], null, ACCOUNTS, MAIN_PERMS);
  assert.match(prompt, /MUST retry at least once with different terms/);
  assert.match(prompt, /single word/);
  assert.match(prompt, /sender domain/);
  assert.match(prompt, /Only after at least one retry still returns empty/);
});

test('buildSystemPrompt: model tag so the model can answer "what is your model"', () => {
  const prompt = buildSystemPrompt([], null, ACCOUNTS, MAIN_PERMS, 'qwen3:14b (local Ollama model)');
  assert.match(prompt, /qwen3:14b/);
  assert.match(prompt, /If the user asks what model you are, answer with that tag/);
  // Without a tag the prompt must not invent one.
  assert.ok(!buildSystemPrompt([], null, ACCOUNTS, MAIN_PERMS).includes('underlying model'));
});
