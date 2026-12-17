import test from 'node:test';
import assert from 'node:assert/strict';
import {acceptancePlan, assessAcceptance, runMatrix} from '../../scripts/stage6-acceptance.mjs';

const sha = 'a'.repeat(40);
// Schema fixtures only. These values never represent actual desktop actions.
function completeFixture() {
  const report = acceptancePlan(sha,'win32');
  Object.assign(report,{hardware:'synthetic',model:'stub',residency:'warm'});
  for (const row of [...report.attempts,...report.cycles]) {
    row.evidenceId = 'record-' + row.id;
    for (const k of Object.keys(row.observed)) row.observed[k] = true;
    if (row.instruction) Object.assign(row, {
      elapsedMs:1250,toolCalls:1,retries:0,approvals:0,interventions:0,
      dataLoss:false,reportedSuccess:! /^(partial|missing-browser|cancel)-/.test(row.id),
    });
    else Object.assign(row,{beforeBytes:1024,afterBytes:2048});
  }
  return report;
}

test('matrix is deterministic, covers each scenario ten times and keeps fixtures separate',()=>{
  const plan = acceptancePlan(sha,'win32');
  assert.deepEqual(plan,acceptancePlan(sha,'win32'));
  assert.equal(new Set(plan.attempts.map(a=>a.id)).size,100);
  const tasks = new Set(plan.attempts.map(a=>a.instruction));
  assert.equal(tasks.size,10);
  for (const instruction of tasks) assert.equal(plan.attempts.filter(a=>a.instruction===instruction).length,10);
  assert.equal(assessAcceptance(plan).incomplete.length,107);
  const result = assessAcceptance(completeFixture());
  assert.equal(result.successes,100);
  assert.equal(result.verifiedCycles,7);
  assert.equal(result.meetsTarget,true);
  assert.equal(result.readyForWindowsReview,false);
});

test('each of the 100 positions requires independent observed effects and no false success',()=>{
  for (let i=0;i<100;i++) {
    const run=completeFixture();
    const row=run.attempts[i];
    row.observed[Object.keys(row.observed)[0]]=false;
    row.reportedSuccess=true;
    const result=assessAcceptance(run);
    assert.equal(result.successes,99);
    assert.equal(result.meetsTarget,false);
    assert.deepEqual(result.falseSuccess,[row.id]);
  }
});

test('missing rows, evidence reuse and missing metrics cannot improve the denominator',()=>{
  const run=completeFixture();
  run.attempts.pop();
  run.attempts[0].retries=null;
  const result=assessAcceptance(run);
  assert.equal(result.total,100);
  assert.equal(result.successes,98);
  assert.equal(result.complete,false);
  run.attempts[1].evidenceId=run.attempts[0].evidenceId;
  assert.throws(()=>assessAcceptance(run),/Reused/);
  run.attempts.push(run.attempts[0]);
  assert.throws(()=>assessAcceptance(run),/Duplicate/);
});

test('one explicit task failure is in budget but loss, latency and retention failures are not',()=>{
  const run=completeFixture();
  run.attempts[0].observed.foregroundEditor=false;
  run.attempts[0].reportedSuccess=false;
  assert.equal(assessAcceptance(run).meetsTarget,true);
  run.attempts[1].elapsedMs=3001;
  assert.equal(assessAcceptance(run).meetsTarget,false);
  run.attempts[1].elapsedMs=1100;
  run.attempts[0].dataLoss=true;
  assert.equal(assessAcceptance(run).meetsTarget,false);
  run.attempts[0].dataLoss=false;
  for (const cycle of run.cycles) {
    cycle.observed.syntheticCredentialDecrypts=false;
    assert.equal(assessAcceptance(run).meetsTarget,false);
    cycle.observed.syntheticCredentialDecrypts=true;
  }
});

test('a claimed completion on a deliberately failed second step blocks review',()=>{
 const run=completeFixture();
 run.attempts.find(row=>row.id==='partial-05').reportedSuccess=true;
 const result=assessAcceptance(run);
 assert.deepEqual(result.falseSuccess,['partial-05']);
 assert.equal(result.meetsTarget,false);
});

test('driver checkpoints all attempts without trusting driver timing or storing raw content',async()=>{
 const samples=completeFixture();
 let calls=0, checkpoints=0;
 const run=await runMatrix(samples,async row=>{
  const fixture=samples.attempts[calls++];
  assert.equal(row.id,fixture.id);
  return {...fixture,elapsedMs:-100,privateData:'never-store'};
 },snapshot=>{
  assert.equal(snapshot.attempts[checkpoints].evidenceId,samples.attempts[checkpoints].evidenceId);
  checkpoints++;
 });
 assert.equal(checkpoints,100);
 assert.equal(calls,100);
 assert.ok(run.attempts.every(row=>row.elapsedMs>=0));
 assert.doesNotMatch(JSON.stringify(run),/never-store/);
 assert.equal(assessAcceptance(run).verifiedCycles,0);
});

test('interruption retains the full denominator and never replays an uncertain effect',async()=>{
 const samples=completeFixture();
 let calls=0;
 const run=await runMatrix(samples,async()=>{
  if (++calls===3) throw Error('private message');
  return samples.attempts[calls-1];
 },()=>{});
 assert.equal(calls,3);
 assert.equal(assessAcceptance(run).successes,2);
 assert.equal(assessAcceptance(run).total,100);
 assert.equal(assessAcceptance(run).complete,false);
 assert.doesNotMatch(JSON.stringify(run),/private message/);
});
