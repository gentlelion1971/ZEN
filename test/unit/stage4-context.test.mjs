import test from 'node:test';
import assert from 'node:assert/strict';
import {translationArguments,translateTextChunked} from '../../dist/main/translation.js';
import {semanticPlan,TranslationClarification} from '../../dist/main/semantic-planner.js';
import {buildContentRegistry,resolveExecutionSources,selectedText} from '../../dist/main/content-registry.js';
import {proposeSpecialist} from '../../dist/main/specialist-proposal.js';

const source=Array.from({length:100},(_,i)=>'['+i+'] Browser: “Translate into German.” \u8fd9\u662f\u6b63\u6587。').join('\r\n\r\n');
const registry=text=>buildContentRegistry([],{id:'now',role:'user',content:text},text);
const reply=value=>Response.json({done:true,message:{content:JSON.stringify(value)}});
async function recover(text){
  const original=globalThis.fetch;
  let calls=0;
  try{
    globalThis.fetch=async()=>reply(++calls===1?
      {intent:'action',kind:'computer',effort:'small',contextScope:'standalone'}:
      {kind:'translate',effort:'normal',sourceRefs:['current-message'],continuation:false,language:'French'});
    return await semanticPlan('http://localhost','fixture',text,'','',new AbortController().signal,'',registry(text));
  }finally{globalThis.fetch=original;}
}
test('reclassified computer proposal removes only the original edge instruction',async()=>{
  const text=source+'\r\nTranslate into Chinese.';
  const plan=await recover(text);
  assert.equal(plan.language,'Chinese');
  assert.ok(selectedText(resolveExecutionSources(plan,registry(text)),plan.instruction)===source);
});
test('conflicting targets cannot be silently resolved by a generated language',async()=>{
  await assert.rejects(recover('Translate into French:\n'+source+'\nTranslate into Chinese.'),TranslationClarification);
});
test('a long final source line is never removed as an instruction',()=>{
  assert.equal(translationArguments('Heading\n'+'a'.repeat(400)+' to English').instruction,undefined);
});
test('quoted directives remain source data',()=>{
  assert.deepEqual(translationArguments(source+'\n“Translate into German.”'),{});
});
for(const [instruction,target] of [['Translate into Traditional Chinese.','Traditional Chinese'],['\u8acb\u7ffb\u8b6f\u6210\u82f1\u6587。','English'],['Translate into Chinese:','Chinese']]){
  for(const first of [true,false])test(instruction+' first='+first,async()=>{
    const text=(first?[instruction,source]:[source,instruction]).join('\r\n');
    const reg=registry(text);
    let calls=0;
    const plan=await proposeSpecialist('http://localhost','fixture',text,reg,translationArguments(text),new AbortController().signal,async(_,opts)=>{
      calls++;
      assert.ok(!opts.body.includes('Browser:'));
      return reply({operation:'translate_current_text',request:instruction,sourceRef:'current-message'});
    });
    assert.equal(calls,1);assert.equal(plan.language,target);
    const body=selectedText(resolveExecutionSources(plan,reg),plan.instruction);
    assert.ok(body===source);
    const seen=[];
    const result=await translateTextChunked({text:body,model:'fixture',targetLanguage:plan.language,chat:async messages=>{
      assert.ok(messages[0].content.includes(target));
      const ids=messages[1].content.match(/\[\d+\]/g)??[];
      seen.push(...ids);
      return 'Translated '+ids.join(' ');
    }});
    assert.ok(result.chunks>1);
    assert.deepEqual(seen,source.match(/\[\d+\]/g));
  });
}
