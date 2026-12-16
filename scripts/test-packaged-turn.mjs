// Exercise the packaged preload, main, routing, SQLite and trace path on a
// disposable profile. Only the loopback Ollama service is simulated.
import { _electron as electron } from 'playwright';
import {execFileSync} from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';

if (!process.env.XAUTHORITY?.includes('xvfb-run.')) throw Error('Run under xvfb-run on an isolated virtual display');
const {version} = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)));
const root = mkdtempSync(join(tmpdir(), 'zen-preview-ipc-'));
const model = 'qwen3:1.7b';
const requests = [];
const server = createServer(async (req, res) => {
  res.setHeader('content-type','application/json');
  if (req.url === '/api/ps' || req.url === '/api/tags') {
    res.end(JSON.stringify({models:[{name:model, context_length:2048, size:1024}]}));
  } else if (req.url === '/api/chat') {
    let body = '';
    for await (const chunk of req) body += chunk;
    requests.push(JSON.parse(body));
    await delay(120);
    if (requests.length === 7 || requests.length === 8) {
      // Executor claims completion without a tool; the one bounded
      // zero-tool correction (request 8) repeats the false claim.
      res.end(JSON.stringify({done:true,message:{content:'I typed the requested text successfully.'}}) + '\n');
      return;
    }
    if (requests.length >= 9) {
      const response = [
        {mode:'delegate',tool:'computer_process_diagnostics',subject:'direct child process events'},
        {mode:'respond',answer:'False in standard arithmetic. 1+1=2.'},
        {mode:'respond',answer:'False in standard arithmetic. 1+1=2.'},
      ][requests.length-9];
      res.end(JSON.stringify({done:true,message:{content:JSON.stringify(response)}}));
      return;
    }
    const reply = [
      {mode:'identity',answer:'invented version'}, {mode:'respond',answer:'42'},
      ...[123,99999].map(x=>({mode:'call',call:{name:'computer_mouse_move',x,y:212,request:'Move the cursor to '+x+', 212.'}})),
      {mode:'delegate'}, {intent:'action',kind:'computer',contextScope:'standalone',effort:'normal',
        requiredEffects:['type']},
    ][requests.length-1];
    res.end(JSON.stringify({done:true, message:{content:JSON.stringify(reply)}}));
  } else res.writeHead(404).end();
});
let app;
try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const host = 'http://127.0.0.1:' + server.address().port;
  app = await electron.launch({
    executablePath:resolve('dist-packaged/linux-unpacked/zen-desktop'),
    args:['--no-sandbox','--user-data-dir='+join(root,'profile')],
    env:{...process.env,HOME:root,XDG_CONFIG_HOME:root,XDG_CACHE_HOME:root,OLLAMA_HOST:host},
    timeout:30000,
  });
  const page = await app.firstWindow();
  await page.waitForFunction(()=>Boolean(window.agent?.chats));
  const {messages,traces} = await page.evaluate(async()=>{
    const {chats, trace} = window.agent;
    const chat = await chats.create('Synthetic runtime check', null);
    await chats.send(chat.id, 'What version and model are you?');
    await chats.send(chat.id, 'What is 6 times 7?');
    return {messages:await chats.messages(chat.id), traces:await trace.list(chat.id)};
  });
  assert.equal(requests.length, 2);
  assert.equal(messages.length, 4);
  assert.ok(messages[1].content.includes(version));
  assert.ok(messages[1].content.includes(model));
  assert.ok(!messages[1].content.includes('invented'));
  assert.equal(messages[3].content,'42');
  assert.equal(traces.length,2);
  for (const request of requests) {
    assert.equal(request.model,model);
    assert.equal(request.tools,undefined);
    assert.equal(request.options.num_ctx,2048);
  }
  for (const trace of traces) {
    assert.equal(trace.plan.model,model);
    assert.equal(trace.outcome,'done');
    assert.equal(trace.appVersion,version);
    assert.equal(trace.tools.length,0);
    assert.ok(trace.endedAt - trace.startedAt >= 110, 'trace omitted the 120 ms fixture delay');
  }
  console.log('PASS packaged identity, persisted messages, one tool-free call per turn and timing');
  for (const x of [123,99999]) {
    const turn = await page.evaluate(async x => {
      const {chats,trace} = window.agent;
      const chat = await chats.create('Synthetic cursor check',null);
      await chats.send(chat.id, 'Move the cursor to ' + x + ', 212.');
      return {messages:await chats.messages(chat.id), traces:await trace.list(chat.id)};
    }, x);
    assert.equal(turn.traces.length,1);
    const [trace] = turn.traces;
    assert.equal(trace.outcome,x === 123 ? 'done' : 'error');
    assert.equal(trace.tools.length,1);
    assert.equal(trace.tools[0].name,'computer_mouse_move');
    assert.equal(trace.tools[0].ok,x === 123);
    assert.equal(trace.answerSource,'deterministic');
    assert.ok(trace.endedAt - trace.startedAt >= 110);
    assert.match(turn.messages[1].content,x === 123 ? /Verified the cursor/ : /could not be completed/);
    const actual = execFileSync('xdotool',['getmouselocation','--shell'],{encoding:'utf8'});
    assert.match(actual,/^X=123$/m);
    assert.match(actual,/^Y=212$/m);
  }
  assert.equal(requests.length,4);
  console.log('PASS packaged cursor effect, independent readback and failed-action reporting');
  const unsupported = await page.evaluate(async () => {
    const {chats,trace} = window.agent;
    const chat = await chats.create('Synthetic unsupported action',null);
    await chats.send(chat.id,'Type the text sample into the test editor.');
    return {messages:await chats.messages(chat.id), traces:await trace.list(chat.id)};
  });
  assert.equal(requests.length,8);
  assert.ok(requests[6].tools.length);
  assert.ok(requests[7].tools.length);
  assert.ok(JSON.stringify(requests[7].messages).includes('No tool ran yet'));
  assert.match(unsupported.messages[1].content,/No tool succeeded/);
  assert.doesNotMatch(unsupported.messages[1].content,/successfully/);
  assert.equal(unsupported.traces[0].outcome,'error');
  console.log('PASS false completion from a tool-free executor was suppressed');
  const math = await page.evaluate(async()=>{
    const {chats, trace} = window.agent;
    const results=[];
    for (const prior of [true,false]) {
      const chat=await chats.create('Synthetic regression',null);
      if(prior) await chats.send(chat.id,'Inspect recent direct child process events.');
      await chats.send(chat.id,'proof 1+1=3');
      results.push({messages:await chats.messages(chat.id), traces:await trace.list(chat.id)});
    }
    return results;
  });
  assert.match(math[0].messages[1].content,/cannot rule out/);
  for (const result of math) {
    assert.match(result.messages.at(-1).content,/1\+1=2/);
    assert.ok(result.traces.every(t=>t.tools.every(tool=>tool.name==='computer_process_diagnostics')));
  }
  assert.equal(requests.length,11);
  console.log('PASS fresh and post-diagnostics math stays tool-free with fixture replies');
} finally {
  if (app) await app.close();
  server.close();
  rmSync(root,{recursive:true,force:true});
}
