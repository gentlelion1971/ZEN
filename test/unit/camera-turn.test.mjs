import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {CameraTurn} from '../../dist/main/camera-turn.js';
const bytes=Buffer.from('camera');
const file={kind:'image',sha256:createHash('sha256').update(bytes).digest('hex')};
const result={model:'vision',description:'A page of hexagonal numbers',visionRefused:false,ocrText:'incorrect'};
test('one matching camera attachment returns the original vision answer once',()=>{
  const cache=new CameraTurn();
  const id=cache.remember(bytes.toString('base64'),result,42);
  assert.equal(cache.take('other',[file]),undefined);
  assert.equal(cache.take(id,[file]).answer,result.description);
  assert.equal(cache.take(id,[file]),undefined);
});
test('stale, changed, missing and multiple attachments cannot reuse camera results',()=>{
  const cache=new CameraTurn();
  for(const files of [[],[file,file],[{...file,kind:'file'}],[{...file,sha256:'changed'}]]){
    const id=cache.remember(bytes.toString('base64'),result,1);
    assert.equal(cache.take(id,files),undefined);
  }
  const id=cache.remember(bytes.toString('base64'),result,1,0);
  assert.equal(cache.take(id,[file],60000),undefined);
});
test('vision refusal uses labeled OCR only',()=>{
  const cache=new CameraTurn();
  const id=cache.remember(bytes.toString('base64'),{...result,visionRefused:true,ocrText:'1, 6, 15'},1);
  const answer=cache.take(id,[file]).answer;
  assert.match(answer,/OCR.*\n\n1, 6, 15/);
  assert.ok(!answer.includes(result.description));
});

test('empty camera description yields an explicit unreadable capture, not a missing receipt',()=>{
  const cache=new CameraTurn();
  const id=cache.remember(bytes.toString('base64'),{...result,description:'  ',ocrText:''},1);
  const capture=cache.take(id,[file]);
  assert.equal(capture.readable,false);
  assert.equal(capture.ocr,true);
  assert.match(capture.answer,/could not read this photo/);
  assert.equal(cache.take(id,[file]),undefined);
});
