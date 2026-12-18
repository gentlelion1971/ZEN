import test from 'node:test';
import assert from 'node:assert/strict';
import {partitionText} from '../../dist/main/document-coverage.js';
import {parseSemanticPlan,semanticPlan} from '../../dist/main/semantic-planner.js';
import {wrapBareMath} from '../../dist/main/bare-math.js';
test('all long text preserved exactly including whitespace and Unicode',()=>{const text=('page text\n\u4e2d\u6587😀\r\n'+ 'a'.repeat(9000)).repeat(30);const blocks=partitionText(text,1800);assert.equal(blocks.join(''),text);assert.ok(blocks.every(b=>b.length<=1800));});
test('surrogate pairs not split',()=>{const blocks=partitionText('a😀b😀c😀',2);assert.equal(blocks.join(''),'a😀b😀c😀');assert.ok(blocks.every(b=>!/[\uD800-\uDBFF]$/.test(b)));});
test('empty and invalid block size',()=>{assert.deepEqual(partitionText(''),[]);assert.throws(()=>partitionText('a',0));});
test('computer plan schema accepted',()=>assert.equal(parseSemanticPlan('{"kind":"computer","effort":"normal"}').kind,'computer'));
test('attachment plan does not require numeric positions',()=>assert.equal(parseSemanticPlan('{"kind":"translate","effort":"normal","sourceRef":"attachment","attachmentName":"att-test","language":"Chinese"}').sourceRef,'attachment'));
test('ordinary admission prose and multiline Markdown do not become math',()=>{const s='## Education\n\n- English - Biology\n- Advanced Placement - History\n\n**GPA**: 4.75 / 5\n';assert.equal(wrapBareMath(s),s);});
test('actual algebra still wraps',()=>assert.equal(wrapBareMath('Compute x^2 + x.'),'Compute $x^2 + x$.'));
test('computer question gets an action plan rather than ordinary chat',async()=>{const old=fetch;let calls=0;try{globalThis.fetch=async()=>new Response(JSON.stringify({message:{content:JSON.stringify(++calls===1?{intent:'question',kind:'computer',effort:'normal',contextScope:'standalone'}:{kind:'computer',effort:'normal'})}}));assert.equal((await semanticPlan('http://localhost','mock','what are my disks?','','',new AbortController().signal)).kind,'computer');assert.equal(calls,1);}finally{globalThis.fetch=old;}});

import {cleanAnswerText} from '../../dist/main/supervisor.js';
test('supervisor preserves complete Markdown headings, paragraphs and bullets',()=>{const s='## Education\n\n- English - Biology\n- Advanced Placement - History\n\n**GPA**: 4.75 / 5';assert.equal(cleanAnswerText(s),s);});
