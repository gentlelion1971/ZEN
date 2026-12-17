import test from 'node:test';
import assert from 'node:assert/strict';
import { deriveTaskState, TASK_STATE_LABELS, isBlockedToolError } from '../../dist/main/task-state.js';
import { newTurnTrace, traceAddTool, traceFinish, traceSetTaskState } from '../../dist/main/chat-trace.js';

test('all seven task states derive from authoritative runtime facts', () => {
  assert.equal(deriveTaskState({ outcome: 'running' }), 'running');
  assert.equal(deriveTaskState({ outcome: 'running', pendingPermission: true }), 'waiting-permission');
  assert.equal(deriveTaskState({ outcome: 'done', awaitingAnswer: true }), 'waiting-answer');
  assert.equal(deriveTaskState({ outcome: 'done' }), 'done');
  assert.equal(deriveTaskState({ outcome: 'error', toolErrors: ['CAPTCHA challenge on page'] }), 'blocked');
  assert.equal(deriveTaskState({ outcome: 'error', blocked: true }), 'blocked');
  assert.equal(deriveTaskState({ outcome: 'stopped' }), 'cancelled');
  assert.equal(deriveTaskState({ outcome: 'error', toolErrors: ['network reset'] }), 'failed');
  assert.equal(Object.keys(TASK_STATE_LABELS).length, 7);
  assert.equal(TASK_STATE_LABELS.done, 'Done — awaiting your next instruction');
});

test('permission waiting never overrides a settled outcome', () => {
  assert.equal(deriveTaskState({ outcome: 'done', pendingPermission: true }), 'done');
  assert.equal(deriveTaskState({ outcome: 'stopped', pendingPermission: true }), 'cancelled');
});

test('trace lifecycle carries running, waiting-permission, then terminal state', () => {
  let trace = newTurnTrace('t1', 'c1', 'send it', { kind: 'chat', thinking: false, model: 'm', reason: 'r' }, 1000);
  assert.equal(trace.taskState, 'running');
  trace = traceSetTaskState(trace, 'waiting-permission');
  assert.equal(trace.taskState, 'waiting-permission');
  trace = traceSetTaskState(trace, 'running');
  trace = traceFinish(trace, 'done', undefined, 2000);
  assert.equal(trace.taskState, 'done');
});

test('blocked derives from recorded tool receipt, failed otherwise', () => {
  const base = newTurnTrace('t2', 'c1', 'open site', { kind: 'web', thinking: false, model: 'm', reason: 'r' }, 1000);
  const challenged = traceAddTool(base, { name: 'web_current_page', ok: false, error: 'Login wall: sign-in required', ts: 1100 });
  assert.equal(traceFinish(challenged, 'error', 'blocked', 2000).taskState, 'blocked');
  const broken = traceAddTool(base, { name: 'web_current_page', ok: false, error: 'socket hang up', ts: 1100 });
  assert.equal(traceFinish(broken, 'error', 'failed', 2000).taskState, 'failed');
  assert.equal(isBlockedToolError('verify you are human'), true);
  assert.equal(isBlockedToolError('timeout'), false);
});

test('explicit waiting-answer and cancelled states persist on trace', () => {
  const base = newTurnTrace('t3', 'c1', 'which one?', { kind: 'chat', thinking: false, model: 'm', reason: 'r' }, 1000);
  assert.equal(traceFinish(base, 'done', undefined, 2000, 'waiting-answer').taskState, 'waiting-answer');
  assert.equal(traceFinish(base, 'stopped', undefined, 2000).taskState, 'cancelled');
});
