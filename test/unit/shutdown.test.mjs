import test from 'node:test';
import assert from 'node:assert/strict';
import { runShutdownSteps, describeShutdownReport } from '../../src/main/shutdown.ts';

test('shutdown steps run in parallel and report by name', async () => {
  const order = [];
  const report = await runShutdownSteps([
    { name: 'browser', run: async () => { await new Promise((r) => setTimeout(r, 30)); order.push('browser'); } },
    { name: 'voice-sidecar', run: () => { order.push('voice'); } },
    { name: 'mcp', run: () => { throw new Error('cleanup failed'); } },
  ], 1000);
  assert.deepEqual(report.completed.sort(), ['browser', 'voice-sidecar']);
  assert.deepEqual(report.failed, ['mcp']);
  assert.deepEqual(report.timedOut, []);
  assert.match(describeShutdownReport(report), /failed: mcp/);
});

test('a hung shutdown step cannot block quit past the deadline', async () => {
  const started = Date.now();
  const report = await runShutdownSteps([
    { name: 'hung-adapter', run: () => new Promise(() => {}) },
    { name: 'remote-server', run: async () => {} },
  ], 60);
  assert.ok(Date.now() - started < 1000, 'deadline bounds the drain');
  assert.deepEqual(report.timedOut, ['hung-adapter']);
  assert.deepEqual(report.completed, ['remote-server']);
  assert.match(describeShutdownReport(report), /did not settle.*hung-adapter/);
});

test('empty shutdown settles immediately', async () => {
  const report = await runShutdownSteps([], 1000);
  assert.deepEqual(report.completed, []);
  assert.deepEqual(report.timedOut, []);
});
