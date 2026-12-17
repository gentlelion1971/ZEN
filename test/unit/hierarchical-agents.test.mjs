import test from 'node:test';
import assert from 'node:assert/strict';
import {HierarchyRuntime, PriorityScheduler, resolveNeed, verificationTier, deterministicVerify, DEFAULT_LIMITS} from '../../dist/main/hierarchical-agents.js';

const profile=(id,role,capabilities,toolPool=[])=>({id,title:id,role,capabilities,toolPool,resourceClass:'model'});
const frontdesk=profile('frontdesk','frontdesk',['intake']);
const pm=profile('pm','project-manager',['plan','assemble']);
const shopping=profile('shopping','sub-agent',['shopping'],['web_current_page']);
const drawing=profile('drawing','sub-agent',['drawing'],['computer_inventory']);
const task=(id,capability,extra={})=>({id,title:id,capability,priority:'normal',dependsOn:[],stakes:'routine',...extra});

test('hierarchy end-to-end: frontdesk -> PM -> sub-agents -> assembly -> frontdesk',async()=>{
  const events=[];
  const runtime=new HierarchyRuntime();
  const outcome=await runtime.runProject('compare shoes and draw disk chart',frontdesk,pm,[shopping,drawing],{
    planProject:async()=>[task('t1','shopping'),task('t2','drawing',{dependsOn:['t1']})],
    runSubAgent:async(t,agent,prior)=>({text:`${t.id} done by ${agent.profile.id} prior=${prior.length}`,receipts:[{tool:'x',ok:true}],claimedEffects:['x'],confidence:0.95}),
    assemble:async(req,results)=>`assembled ${results.map(r=>r.text).join(' + ')}`,
    sampleRoll:()=>0.99,
    onEvent:(e)=>events.push(e.type),
  });
  assert.equal(outcome.state,'done');
  assert.match(outcome.text,/assembled t1 done by shopping prior=0 \+ t2 done by drawing prior=1/);
  assert.ok(events.includes('project-created')&&events.includes('pm-created')&&events.includes('assembled')&&events.includes('delivered'));
  const roles=outcome.nodes.map(n=>n.profile.role);
  assert.ok(roles.includes('frontdesk')&&roles.includes('project-manager')&&roles.filter(r=>r==='sub-agent').length===2);
});

test('resolution order: tool pool, then agent pool, then web, then escalate to parent/root',async()=>{
  const nodes=new Map();
  const fd={id:'fd',profile:frontdesk,parentId:null,depth:0,state:'running',children:[],agentPool:[pm],stepsUsed:0,stepBudget:25};
  const pmNode={id:'pm1',profile:{...pm,toolPool:['computer_inventory']},parentId:'fd',depth:1,state:'running',children:[],agentPool:[shopping],stepsUsed:0,stepBudget:25};
  nodes.set('fd',fd);nodes.set('pm1',pmNode);
  assert.deepEqual(await resolveNeed(pmNode,{capability:'drawing',tool:'computer_inventory'},nodes),{kind:'tool',tool:'computer_inventory'});
  const agent=await resolveNeed(pmNode,{capability:'shopping'},nodes);
  assert.equal(agent.kind,'agent');assert.equal(agent.profile.id,'shopping');
  const web=await resolveNeed(pmNode,{capability:'astrology'},nodes,async()=>'found a solution');
  assert.equal(web.kind,'web');
  const esc=await resolveNeed(pmNode,{capability:'astrology'},nodes,async()=>null);
  assert.equal(esc.kind,'escalate');assert.equal(esc.toParentId,null);
  assert.ok(esc.tried.some(t=>t.includes('escalating to parent fd')));
  assert.ok(esc.tried.some(t=>t.includes('web search found no solution')));
});

test('unknown capability escalates honestly, project blocked not false-done',async()=>{
  const runtime=new HierarchyRuntime();
  const outcome=await runtime.runProject('teleport me',frontdesk,pm,[shopping],{
    planProject:async()=>[task('t1','teleportation')],
    runSubAgent:async()=>{throw new Error('must not run');},
    assemble:async(req,results)=>`could not: ${results[0].verification.detail}`,
    webSearch:async()=>null,
  });
  assert.equal(outcome.state,'failed');
  assert.ok(outcome.escalations.length>0);
});

test('priority scheduler: urgent before low under model concurrency 1, classes independent',async()=>{
  const scheduler=new PriorityScheduler({...DEFAULT_LIMITS,modelConcurrency:1});
  const order=[];let release;
  const gate=new Promise(r=>{release=r;});
  const first=scheduler.schedule('first','normal','model',async()=>{await gate;order.push('first');});
  const low=scheduler.schedule('low','low','model',async()=>{order.push('low');});
  const urgent=scheduler.schedule('urgent','urgent','model',async()=>{order.push('urgent');});
  const io=scheduler.schedule('io','low','io',async()=>{order.push('io');});
  await io; // io class not blocked by model queue
  release();
  await Promise.all([first,low,urgent]);
  assert.deepEqual(order,['io','first','urgent','low']);
});

test('scheduler cancel queued job',async()=>{
  const scheduler=new PriorityScheduler({...DEFAULT_LIMITS,modelConcurrency:1});
  let release;const gate=new Promise(r=>{release=r;});
  const first=scheduler.schedule('a','normal','model',async()=>{await gate;});
  const second=scheduler.schedule('b','normal','model',async()=>{});
  assert.equal(scheduler.cancel('b'),true);
  await assert.rejects(second,/cancelled/);
  release();await first;
});

test('verifier tiers: deterministic routine, LLM high-stakes/low-confidence, deferred under pressure, sampling',()=>{
  const base={stakes:'routine',confidence:0.95,receipts:[{tool:'x',ok:true}],claimedEffects:['x'],resourcePressure:'normal',sampleRoll:0.99};
  assert.equal(verificationTier(base),'deterministic');
  assert.equal(verificationTier({...base,stakes:'high'}),'llm');
  assert.equal(verificationTier({...base,confidence:0.4}),'llm');
  assert.equal(verificationTier({...base,claimedEffects:['missing']}),'llm');
  assert.equal(verificationTier({...base,confidence:0.4,resourcePressure:'high'}),'deferred');
  assert.equal(verificationTier({...base,stakes:'high',resourcePressure:'high'}),'llm'); // high stakes never deferred
  assert.equal(verificationTier({...base,sampleRoll:0.01}),'sampled-llm');
});

test('deterministic verify catches false completion without receipt',()=>{
  assert.equal(deterministicVerify({text:'done',receipts:[],claimedEffects:['file_create_pdf']}).status,'fail');
  assert.equal(deterministicVerify({text:'done',receipts:[{tool:'file_create_pdf',ok:true}],claimedEffects:['file_create_pdf']}).status,'pass');
  assert.equal(deterministicVerify({text:'',receipts:[],claimedEffects:[]}).status,'fail');
});

test('LLM verifier is a separate role and can fail a sub-result',async()=>{
  const runtime=new HierarchyRuntime();
  const outcome=await runtime.runProject('important',frontdesk,pm,[shopping],{
    planProject:async()=>[task('t1','shopping',{stakes:'high'})],
    runSubAgent:async()=>({text:'claimed',receipts:[{tool:'x',ok:true}],claimedEffects:['x'],confidence:0.9}),
    assemble:async()=>'assembled',
    llmVerify:async(t,result,verifier)=>{
      assert.equal(verifier.profile.role,'verifier');
      return {status:'fail',detail:'evidence does not support claim'};
    },
  });
  assert.equal(outcome.results[0].verification.tier,'llm');
  assert.equal(outcome.results[0].ok,false);
  assert.equal(outcome.state,'failed');
});
