import test from 'node:test';
import assert from 'node:assert/strict';
import { ResourceAdmission } from '../../dist/main/resource-admission.js';

const budget = {cpuSlots: 2, ramMiB: 4096, gpuSlots: 1, vramMiB: 8192, modelSlots: 1};
const req = (owner, resources, extra = {}) => ({owner, resources, ...extra});
const gpu = {gpuSlots: 1, vramMiB: 6000, modelSlots: 1};
const cpu = {cpuSlots: 1, ramMiB: 512};
const tick = () => new Promise(resolve => setImmediate(resolve));
const zero = {cpuSlots: 0, ramMiB: 0, gpuSlots: 0, vramMiB: 0, modelSlots: 0};

test('atomic GPU/model admission does not block independent CPU work', async () => {
  const gate = new ResourceAdmission(budget);
  const first = await gate.acquire(req('gpu1', gpu));
  const second = gate.acquire(req('gpu2', gpu));
  const independent = await gate.acquire(req('cpu', cpu));
  assert.equal(gate.snapshot().queued, 1);
  assert.deepEqual(gate.snapshot().used, {...zero, ...gpu, ...cpu});
  independent.release(); first.release();
  (await second).release();
  assert.deepEqual(gate.snapshot(), {used: zero, active: 0, queued: 0});
});

test('impossible, invalid, duplicate and saturated requests reject without leaking', async () => {
  const gate = new ResourceAdmission(budget, 1);
  for (const resources of [{}, {cpuSlots: -1}, {ramMiB: NaN}, {gpuSlots: 2}, {bogus: 1}]) {
    await assert.rejects(gate.acquire(req('bad', resources)), RangeError);
  }
  const first = await gate.acquire(req('same', gpu));
  await assert.rejects(gate.acquire(req('same', cpu)), /Duplicate/);
  const second = gate.acquire(req('second', gpu));
  await assert.rejects(gate.acquire(req('third', gpu)), /full/);
  first.release(); (await second).release();
  assert.equal(gate.snapshot().active, 0);
});

test('queued abort removes ownership; running abort retains resources until cleanup', async () => {
  const gate = new ResourceAdmission(budget);
  const controller = new AbortController();
  let finish;
  const work = gate.run(req('active', gpu, {signal: controller.signal}), lease => new Promise(resolve => {
    assert.equal(lease.signal, controller.signal); finish = resolve;
  }));
  await tick();
  const waiting = new AbortController();
  const pending = gate.acquire(req('waiting', gpu, {signal: waiting.signal}));
  waiting.abort(); await assert.rejects(pending, {name: 'AbortError'});
  const next = gate.acquire(req('waiting', gpu));
  controller.abort(); await tick();
  assert.equal(gate.snapshot().queued, 1);
  assert.equal(gate.snapshot().used.gpuSlots, 1);
  finish('cleaned'); assert.equal(await work, 'cleaned');
  (await next).release();
  await assert.rejects(gate.acquire(req('pre', cpu, {signal: waiting.signal})), {name: 'AbortError'});
  assert.deepEqual(gate.snapshot().used, zero);
});

test('exception releases lease; stale release cannot release a new owner', async () => {
  const gate = new ResourceAdmission(budget);
  await assert.rejects(gate.run(req('failure', gpu), () => {throw Error('failure');}), /failure/);
  const old = await gate.acquire(req('same', gpu)); old.release();
  const current = await gate.acquire(req('same', gpu)); old.release();
  assert.equal(gate.snapshot().used.gpuSlots, 1);
  current.release(); assert.deepEqual(gate.snapshot().used, zero);
});

test('interactive preference is bounded; older blocked work reserves conflicting dimensions', async () => {
  const gate = new ResourceAdmission(budget);
  const held = await gate.acquire(req('held', {cpuSlots: 1}));
  const older = gate.acquire(req('older', {cpuSlots: 2}));
  for (let i = 0; i < 3; i++) {
    const lease = await gate.acquire(req(`fast${i}`, {cpuSlots: 1}, {priority: 'interactive'}));
    lease.release();
  }
  const later = gate.acquire(req('later', {cpuSlots: 1}, {priority: 'interactive'}));
  const independent = await gate.acquire(req('gpu', gpu)); independent.release();
  assert.equal(gate.snapshot().queued, 2);
  held.release();
  const first = await older;
  assert.equal(gate.snapshot().queued, 1);
  first.release(); (await later).release();
});

test('20 tasks never oversubscribe or leak any dimension', async () => {
  const gate = new ResourceAdmission(budget);
  let count = 0;
  await Promise.all(Array.from({length: 20}, (_, i) => gate.run(req(`job${i}`, i % 3 ? cpu : {...gpu, ramMiB: 2048}), async () => {
    const {used} = gate.snapshot();
    for (const key of Object.keys(budget)) assert.ok(used[key] <= budget[key] && used[key] >= 0);
    await tick(); count++;
  })));
  assert.equal(count, 20);
  assert.deepEqual(gate.snapshot(), {used: zero, active: 0, queued: 0});
});

test('managed work cannot release early; abort between grant and execution skips callback', async () => {
  const gate = new ResourceAdmission(budget);
  await gate.run(req('managed', gpu), lease => {
    assert.equal(lease.release, undefined);
    assert.ok(Object.isFrozen(lease.resources));
    assert.equal(gate.snapshot().used.gpuSlots, 1);
  });
  const controller = new AbortController();
  const work = gate.run(req('race', gpu, {signal: controller.signal}), () => assert.fail('aborted work started'));
  controller.abort();
  await assert.rejects(work, {name: 'AbortError'});
  assert.deepEqual(gate.snapshot(), {used: zero, active: 0, queued: 0});
});

test('weighted RAM and VRAM limits apply even with spare execution slots', async () => {
  const gate = new ResourceAdmission({...budget, gpuSlots: 2, modelSlots: 2});
  const first = await gate.acquire(req('one', {gpuSlots: 1, vramMiB: 6000, ramMiB: 3072}));
  const second = gate.acquire(req('two', {gpuSlots: 1, vramMiB: 3000, ramMiB: 2048}));
  const third = gate.acquire(req('three', {cpuSlots: 1, ramMiB: 2048}));
  assert.equal(gate.snapshot().queued, 2);
  first.release();
  const leases = await Promise.all([second, third]);
  assert.equal(gate.snapshot().used.ramMiB, 4096);
  for (const lease of leases) lease.release();
  assert.deepEqual(gate.snapshot().used, zero);
});
