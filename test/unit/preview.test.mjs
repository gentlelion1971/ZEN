import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {ActionEvidence,falseCompletionClaim,zeroToolAnswerStands} from '../../dist/main/action-evidence.js';
import {importProfile,previousProfiles} from '../../dist/main/profile-migration.js';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zen-migration-'));
  t.after(() => fs.rmSync(root,{recursive:true,force:true}));
  const current = path.join(root,'ZEN');
  const source = path.join(root,'previous data');
  const legacy = path.join(root,'local-agent-app');
  for (const dir of [current,source,legacy]) fs.mkdirSync(dir);
  fs.writeFileSync(path.join(legacy,'data-location.json'),JSON.stringify({dataDir:source}));
  const db = new DatabaseSync(path.join(source,'local-agent.db'));
  db.exec("CREATE TABLE settings (key TEXT,value TEXT); INSERT INTO settings VALUES ('personal-skills','synthetic')");
  db.close();
  return {root,source,current};
}
test('copy a relocated profile, retain original and refuse overwrite',async t=>{
  const {root,source,current}=fixture(t);
  assert.deepEqual(previousProfiles(root,current),[fs.realpathSync(source)]);
  const original = fs.readFileSync(path.join(source,'local-agent.db'));
  await importProfile(source,current,file=>{
    const db = new DatabaseSync(file);
    assert.equal(db.prepare('SELECT value FROM settings').get().value,'synthetic');
    db.close();
  });
  const {dataDir}=JSON.parse(fs.readFileSync(path.join(current,'data-location.json')));
  assert.deepEqual(fs.readFileSync(path.join(dataDir,'local-agent.db')),original);
  assert.deepEqual(fs.readFileSync(path.join(source,'local-agent.db')),original);
  assert.deepEqual(previousProfiles(root,current),[]);
  await assert.rejects(importProfile(source,current,()=>{}),/already/);
});
test('failed verification removes staging without publishing a pointer',async t=>{
  const {source,current}=fixture(t);
  await assert.rejects(importProfile(source,current,()=>{throw Error('bad database')}),/bad database/);
  assert.deepEqual(fs.readdirSync(current),[]);
  assert.ok(fs.existsSync(path.join(source,'local-agent.db')));
});
test('unverified input, failed steps and no tools cannot establish completion',()=>{
  // No pending effects and no tool ran: an information answer stands
  // (persistence fix 2026-12-17, no canned gate failure).
  assert.equal(new ActionEvidence().issue(false),undefined);
  // Pending effects with no successful tool still cannot complete.
  assert.match(new ActionEvidence(['navigate']).issue(false), /No tool/);
  const evidence = new ActionEvidence();
  evidence.record('computer_mouse_move',{ok:true,data:{verified:true}});
  assert.equal(evidence.issue(false),undefined);
  evidence.fail();
  assert.match(evidence.issue(false),/1 failed/);
  evidence.record('computer_keyboard_text',{ok:true,data:{outcomeVerified:false}});
  assert.match(evidence.issue(false),/text entry/);
});

import {runtimeAsset,verifyRuntime} from '../../dist/main/ollama-runtime.js';
test('setup selects the pinned binary for each supported platform',()=>{
  assert.equal(runtimeAsset('win32','x64').name,'OllamaSetup.exe');
  assert.equal(runtimeAsset('linux','arm64').name,'ollama-linux-arm64.tar.zst');
  assert.equal(runtimeAsset('linux','x64').name,'ollama-linux-amd64.tar.zst');
  assert.equal(runtimeAsset('darwin','arm64').name,'ollama-darwin.tgz');
  assert.throws(()=>runtimeAsset('linux','ia32'),/Unsupported/);
});
test('setup rejects truncated or corrupted runtime archives before executing',async t=>{
  const {root}=fixture(t);
  const file=path.join(root,'archive');
  const expected={size:3,sha256:'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'};
  fs.writeFileSync(file,'ab');
  await assert.rejects(verifyRuntime(file,expected),/Incomplete/);
  fs.writeFileSync(file,'abd');
  await assert.rejects(verifyRuntime(file,expected),/checksum/);
  fs.writeFileSync(file,'abc');
  await verifyRuntime(file,expected);
});

test('inspection cannot satisfy typing and one movement cannot satisfy two',()=>{
  const evidence = new ActionEvidence(['move','type','move']);
  evidence.record('computer_desktop_windows',{ok:true,data:[]});
  evidence.record('computer_mouse_move',{ok:true,data:{verified:true}});
  const partial=evidence.issue(false);
  assert.match(partial,/Verified: cursor position/);
  assert.match(partial,/No successful call for: text entry, cursor position/);
  evidence.record('computer_mouse_move',{ok:true,data:{verified:true}});
  evidence.record('computer_keyboard_text',{ok:true,data:{outcomeVerified:false}});
  assert.match(evidence.issue(false),/unverified: text entry/);
  assert.doesNotMatch(evidence.issue(false),/No successful call/);
});

test('launching a browser does not establish requested navigation',()=>{
  const evidence = new ActionEvidence(['navigate']);
  evidence.record('computer_launch_app',{ok:true,data:{application:'Edge'}});
  assert.match(evidence.issue(false),/No successful call for: page load/);
});

test('zero-tool answer stands only as a clarifying question',()=>{
  assert.equal(zeroToolAnswerStands('What would you like to buy?'),true);
  assert.equal(zeroToolAnswerStands('Which app should I open？'),true);
  assert.equal(zeroToolAnswerStands('I typed the requested text successfully.'),false);
  assert.equal(zeroToolAnswerStands('Yes, I can do that.'),true);
  assert.equal(zeroToolAnswerStands('OK',['type']),true);
  assert.equal(zeroToolAnswerStands('OK',['search']),false);
  assert.equal(zeroToolAnswerStands('I opened Walmart for you.',[]),false);
});

test('false completion claim guard is narrow: actions only, not chat or math',()=>{
  assert.equal(falseCompletionClaim('I typed the requested text successfully.'),true);
  assert.equal(falseCompletionClaim('I opened Walmart for you.'),true);
  assert.equal(falseCompletionClaim('Created a demo calendar event and a demo reminder.'),true);
  assert.equal(falseCompletionClaim('False in standard arithmetic. 1+1=2.'),false);
  assert.equal(falseCompletionClaim('The meeting moved to Friday.'),false);
  assert.equal(falseCompletionClaim('Moved the cursor to 123, 212.'),true);
  assert.equal(falseCompletionClaim('Which editor should I type into?'),false);
  assert.equal(falseCompletionClaim('I could not type into the editor; nothing was entered.'),false);
  assert.equal(falseCompletionClaim('I have not typed anything yet.'),false);
  assert.equal(falseCompletionClaim('Here is the chart:\n```chart\n{}\n```'),false);
  assert.equal(falseCompletionClaim('Rayleigh scattering.'),false);
});
