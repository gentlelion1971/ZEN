import test from 'node:test';
import assert from 'node:assert/strict';
import {planResidency, keepAliveFor} from '../../dist/main/model-residency.js';

const frontdesk = {model: 'qwen3.5:9b', role: 'frontdesk', vramMiB: 6600, lastUsedAt: 100};
const vision = {model: 'vision:7b', role: 'specialist', vramMiB: 3000, lastUsedAt: 10};
const image = {model: 'image:sd', role: 'specialist', vramMiB: 2500, lastUsedAt: 50};

test('residency: fits alongside residents without eviction', () => {
  const plan = planResidency(9216, [frontdesk], {model: 'vision:7b', role: 'specialist', estimatedVramMiB: 2000});
  assert.equal(plan.admit, true);
  assert.deepEqual(plan.evict, []);
  assert.equal(plan.projectedVramMiB, 8600);
});

test('residency: under pressure expires idle specialists LRU-first, front desk stays warm', () => {
  const plan = planResidency(9216, [frontdesk, vision, image],
    {model: 'coder:14b', role: 'specialist', estimatedVramMiB: 2000});
  assert.equal(plan.admit, true);
  assert.deepEqual(plan.evict, ['vision:7b', 'image:sd']);
  assert.ok(plan.keepWarm.includes('qwen3.5:9b'));
  assert.ok(!plan.evict.includes('qwen3.5:9b'));
});

test('residency: busy specialist is never evicted; request queues instead', () => {
  const plan = planResidency(9216, [frontdesk, {...vision, busy: true}],
    {model: 'coder:14b', role: 'specialist', estimatedVramMiB: 2000});
  assert.equal(plan.admit, false);
  assert.deepEqual(plan.evict, []);
});

test('residency: front-desk load evicts specialists, never the reverse', () => {
  const plan = planResidency(9216, [vision, image],
    {model: 'qwen3.5:9b', role: 'frontdesk', estimatedVramMiB: 6600});
  assert.equal(plan.admit, true);
  assert.deepEqual(plan.evict, ['vision:7b']);
});

test('residency: already resident, unknown budget, and oversized model', () => {
  assert.equal(planResidency(9216, [frontdesk],
    {model: 'qwen3.5:9b', role: 'frontdesk', estimatedVramMiB: 6600}).admit, true);
  const cpu = planResidency(0, [], {model: 'qwen3:8b', role: 'specialist', estimatedVramMiB: 6000});
  assert.equal(cpu.admit, true);
  assert.deepEqual(cpu.evict, []);
  assert.equal(planResidency(9216, [],
    {model: 'huge:70b', role: 'specialist', estimatedVramMiB: 40000}).admit, false);
  assert.throws(() => planResidency(-1, [], {model: 'x', role: 'specialist', estimatedVramMiB: 1}), RangeError);
});

test('residency: keep-alive pins front desk, expires specialists', () => {
  assert.equal(keepAliveFor('frontdesk'), -1);
  assert.equal(keepAliveFor('specialist'), '5m');
});
