import test from 'node:test';
import assert from 'node:assert/strict';
import {benchmark} from '../../scripts/benchmark-local.mjs';

test('live benchmark separates cold, streaming and real front desk paths with a synthetic transport', async () => {
  let resident = false;
  const rows = [];
  const model = {name: 'mock', size: 100, size_vram: 80, context_length: 4096};
  const request = async (url, opts) => {
    assert.equal(opts.redirect, 'error');
    assert.equal(new URL(url).hostname, '127.0.0.1');
    if (url.endsWith('/tags')) return Response.json({models: [model]});
    if (url.endsWith('/show')) return Response.json({details: {}});
    if (url.endsWith('/ps')) return Response.json({models: resident ? [model] : []});
    const body = JSON.parse(opts.body);
    resident = true;
    if (body.stream) return new Response('{"message":{"content":"42"}}\n{"done":true,"load_duration":123000000}');
    assert.equal(body.options.num_ctx, 4096);
    return Response.json({done:true, prompt_eval_count: 123, message:{content: JSON.stringify({mode:'respond', answer:'42'})}});
  };
  assert.equal(await benchmark('mock', 1, row => rows.push(row), request), 0);
  assert.deepEqual(rows.map(x=>x.kind), ['cold-probe','direct','front-desk','direct']);
  assert.equal(rows[0].chatCalls, 0);
  assert.equal(rows[1].loadMs, 123);
  assert.ok(Number.isFinite(rows[1].firstTokenMs));
  assert.equal(rows[2].firstTokenMs, null);
  assert.equal(rows[2].promptTokens, 123);
  assert.equal(rows[2].after.vramBytes, 80);
  assert.equal(rows[2].chatCalls, 1);
  assert.equal(rows[2].probes, 1);
  assert.ok(!JSON.stringify(rows).includes('6 times 7'));
});

test('benchmark never initiates inference with a remote alias', async () => {
  let calls = 0;
  await assert.rejects(benchmark('mock', 1, () => {}, async () => {
    calls++;
    return Response.json({models:[{name:'mock',size:12,remote_host:'example.org'}]});
  }), /installed local/);
  assert.equal(calls, 1);
});

test('benchmark rejects an alias when only the show endpoint reports its remote model', async () => {
  const calls = [];
  await assert.rejects(benchmark('mock', 1, () => {}, async url => {
    calls.push(new URL(url).pathname);
    return Response.json(url.endsWith('/show') ? {remote_model:'mock:cloud'} : {models:[{name:'mock',size:12}]});
  }), /installed local/);
  assert.deepEqual(calls, ['/api/tags', '/api/show']);
});

test('benchmark counts failures including unsuccessful routing and missing streaming completion', async () => {
  const rows = [];
  const model = {name:'mock',size:123,context_length:2048};
  const failures = await benchmark('mock', 1, row => rows.push(row), async (url, opts) => {
    if (!url.endsWith('/chat')) return Response.json({models:[model]});
    if (JSON.parse(opts.body).stream) return new Response('{"message":{"content":"42"}}');
    return new Response('sensitive server failure', {status:500});
  });
  assert.equal(failures, 3);
  assert.equal(rows[1].httpStatus, 500);
  assert.equal(rows[1].delegated, true);
  assert.ok(rows.every(row => row.ok === false));
  assert.ok(!JSON.stringify(rows).includes('sensitive server failure'));
});
