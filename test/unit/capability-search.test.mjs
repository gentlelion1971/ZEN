import test from 'node:test';
import assert from 'node:assert/strict';
import {localToolCatalog,searchCapabilitiesName,discoverName} from '../../dist/main/agent-context.js';

const tool=(name,description)=>({type:'function',function:{name,description,parameters:{type:'object',properties:{}}}});
// Enough tools to force lazy catalog mode.
const pool=[
  tool('computer_inventory','Read actual computer OS, CPU, RAM, disks, partitions, GPU, software inventory or running processes.'),
  tool('file_create_pdf','Create a PDF document from text paragraphs.'),
  ...Array.from({length:30},(_,i)=>tool(`filler_tool_${i}`,`Filler capability number ${i} with a reasonably long description to consume schema budget.`)),
];

test('model searches registry pool and finds inventory for disk/RAM diagram',()=>{
  const catalog=localToolCatalog(pool);
  assert.equal(catalog.lazy,true);
  assert.ok(catalog.current().some(t=>t.function.name===searchCapabilitiesName));
  assert.ok(catalog.current().some(t=>t.function.name===discoverName));
  const result=catalog.searchCapabilities('disk usage ram status chart');
  assert.equal(result.matches[0].name,'computer_inventory');
  assert.match(result.next,/zen_select_tools/);
});

test('missing capability returns acquisition guidance, not give-up',()=>{
  const catalog=localToolCatalog(pool);
  const result=catalog.searchCapabilities('quantum teleportation');
  assert.deepEqual(result.matches,[]);
  assert.match(result.acquisition.guidance,/Do not give up/);
  assert.match(result.acquisition.guidance,/MAKE THE TOOL YOURSELF/);
  assert.match(result.acquisition.guidance,/zen_create_tool/);
  assert.match(result.acquisition.guidance,/alternative/);
});
