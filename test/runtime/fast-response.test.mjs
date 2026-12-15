import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
// Runtime checks run directly against TypeScript under Node 22 without a build.
// Resolve missing relative .js imports to .ts only within the app source tree.
const sourceRoot = new URL('../../src/main/', import.meta.url).href;
const hooks = registerHooks({resolve(specifier, context, nextResolve) {
  try { return nextResolve(specifier, context); }
  catch (error) {
    if (error.code !== 'ERR_MODULE_NOT_FOUND' || !context.parentURL?.startsWith(sourceRoot) ||
        !/^\.\.?\//.test(specifier) || !specifier.endsWith('.js')) throw error;
    const target = new URL(specifier.slice(0,-3) + '.ts', context.parentURL);
    if (!target.href.startsWith(sourceRoot)) throw error;
    return nextResolve(target.href, context);
  }
}});
const {fastResponse,warmFastModel,tryWarmResponse} = await import('../../src/main/fast-response.ts').finally(() => hooks.deregister());
const signal=()=>new AbortController().signal;
const reply=(decision,extra={})=>new Response(JSON.stringify({done:true,message:{content:JSON.stringify(decision)},...extra}));
test('simple semantic reply uses one compact local model request and no tools',async()=>{
  let n=0;
  const result=await fastResponse('http://127.0.0.1:11434','qwen3:1.7b','Greetings!','English',signal(),async(url,opts)=>{
    n++; assert.equal(url,'http://127.0.0.1:11434/api/chat'); assert.equal(opts.redirect,'error');
    const body=JSON.parse(opts.body);assert.equal(body.think,false);assert.equal(body.tools,undefined);assert.equal(body.options.num_ctx,2048);assert.equal(body.messages.length,2);
    return reply({mode:'respond',answer:'Hello!'});
  });assert.equal(n,1);assert.equal(result.answer,'Hello!');assert.equal(result.model,'qwen3:1.7b');
});
test('delegates model-classified action, even without matching keywords',async()=>{
  assert.equal(await fastResponse('http://localhost:11434','mock','Could you take care of it?','',signal(),async()=>reply({mode:'delegate'})),null);
});
test('rejects malformed, truncated, empty and hidden reasoning outputs',async()=>{
  for(const response of [new Response('not-json'),reply({mode:'respond',answer:''}),reply({mode:'respond',answer:'<think>hidden</think>hi'}),reply({mode:'respond',answer:'hi'},{done_reason:'length'}),reply({mode:'respond',answer:'hi'},{done:false})]){
    assert.equal(await fastResponse('http://localhost','mock','Hi','',signal(),async()=>response),null);
  }
});
test('never sends to external servers, credentials or already cancelled requests',async()=>{
  const controller=new AbortController();controller.abort();
  const never=async()=>{assert.fail('unexpected network request');};
  for(const base of ['https://example.com','http://user@localhost','http://localhost?key=secret'])assert.equal(await fastResponse(base,'mock','Hi','',signal(),never),null);
  assert.equal(await fastResponse('http://localhost','mock','Hi','',controller.signal,never),null);
});
test('failure or long input delegates without claiming success',async()=>{
  assert.equal(await fastResponse('http://localhost','mock','Hi','',signal(),async()=>new Response('',{status:500})),null);
  assert.equal(await fastResponse('http://localhost','mock','a'.repeat(1201),'',signal(),async()=>{assert.fail('not admitted');}),null);
});

test('only choose a genuinely running model and reuse the existing context length',async()=>{
  const mock=async(url,opts)=>{assert.equal(url,'http://localhost/api/ps');assert.equal(opts.redirect,'error');return new Response(JSON.stringify({models:[{name:'qwen3:8b',context_length:8192}]}));};
  assert.deepEqual(await warmFastModel('http://localhost','qwen3:1.7b','qwen3:8b',signal(),mock),{model:'qwen3:8b',contextLength:8192});
  assert.equal(await warmFastModel('http://localhost','qwen3:1.7b','missing',signal(),mock),null);
});
test('identity is built from runtime metadata, never an invented model response',async()=>{
  const r=await fastResponse('http://localhost','qwen3:1.7b','What model are you?','English',signal(),async()=>reply({mode:'identity',answer:'invented v2.0'}),{appVersion:'0.3.0-alpha.1',selectedModel:'qwen3:8b'});
  assert.equal(r.identity,true);assert.match(r.answer,/0\.3\.0-alpha\.1/);assert.match(r.answer,/qwen3:1\.7b/);assert.match(r.answer,/qwen3:8b/);assert.ok(!r.answer.includes('invented'));
});
test('identity without verified metadata delegates',async()=>{
  assert.equal(await fastResponse('http://localhost','mock','What version?','',signal(),async()=>reply({mode:'identity'})),null);
});

const identity = {appVersion: 'test', selectedModel: 'selected'};
test('ineligible turns skip the residency probe entirely', async () => {
  let calls = 0;
  for (const request of [' ', 'x'.repeat(1201)]) {
    assert.equal(await tryWarmResponse('http://localhost', undefined, identity, request, '', signal(), async () => {
      calls++;
    }), null);
  }
  assert.equal(calls, 0);
});

test('unknown resident context falls through to a verified warm model', async () => {
  const calls = [];
  const answer = await tryWarmResponse('http://localhost', 'resident', identity, 'Hello', '', signal(), async (url, opts) => {
    calls.push(url);
    if (url.endsWith('/ps')) return Response.json({models: [
      {name: 'resident'}, {name: 'selected', context_length: 4096},
    ]});
    const body = JSON.parse(opts.body);
    assert.equal(body.model, 'selected');
    assert.equal(body.options.num_ctx, 4096);
    return reply({mode: 'respond', answer: 'Hi'});
  });
  assert.equal(answer?.answer, 'Hi');
  assert.deepEqual(calls, ['http://localhost/api/ps', 'http://localhost/api/chat']);
});

test('never starts a chat with an unverified context length', async () => {
  for (const context_length of [undefined, 0, -1, 2048.5, '4096', 999999]) {
    let calls = 0;
    const result = await tryWarmResponse('http://localhost', undefined, identity, 'Hi', '', signal(), async () => {
      calls++;
      return Response.json({models: [{name: 'selected', context_length}]});
    });
    assert.equal(result, null);
    assert.equal(calls, 1);
  }
});

test('cancellation while decoding a response suppresses even an identity reply', async () => {
  const controller = new AbortController();
  const result = await fastResponse('http://localhost', 'selected', 'Version?', '', controller.signal, async () => ({
    ok: true,
    async json() {
      controller.abort();
      return {done: true, message: {content: '{"mode":"identity"}'}};
    },
  }), identity);
  assert.equal(result, null);
});
