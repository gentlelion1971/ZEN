// Exercise the packaged Windows executable with a disposable profile and
// loopback provider. This measures wrapped child starts, not window visibility.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {once} from 'node:events';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {_electron as electron} from 'playwright';

assert.equal(process.platform,'win32');
// The installer changes per-user registry entries and shortcuts. Run it only
// on the disposable GitHub-hosted Windows VM, never a developer desktop.
assert.equal(process.env.GITHUB_ACTIONS,'true');
assert.equal(process.env.RUNNER_ENVIRONMENT,'github-hosted');
const {version}=JSON.parse(readFileSync('package.json','utf8'));
const installer=resolve('dist-packaged','ZEN-Setup-v'+version+'.exe');
const installation=mkdtempSync(join(tmpdir(),'zen-install-'));
execFileSync(installer,['/S','/currentuser','/D='+installation],{
  windowsVerbatimArguments:true,timeout:90000,stdio:'inherit',
});
const executablePath=join(installation,'ZEN.exe');
assert.ok(readFileSync(join(installation,'resources','app.asar')).equals(
  readFileSync(resolve('dist-packaged/win-unpacked/resources/app.asar'))),'Installed application differs from packaged archive');
const profile=mkdtempSync(join(tmpdir(),'zen-startup-'));
const requests=[];
const inferences=[];
const server=createServer(async(req,res)=>{
  requests.push(req.url);
  res.setHeader('Content-Type','application/json');
  if(req.url==='/api/show'){
    res.end(JSON.stringify({capabilities:['completion','vision']}));
    return;
  }
  if(req.url==='/api/chat'){
    let raw='';
    for await(const part of req) raw+=part;
    const input=JSON.parse(raw);
    inferences.push(input);
    if(input.messages.at(-1).images?.length){
      res.end(JSON.stringify({done:true,message:{content:'A worksheet showing hexagonal numbers.'}}));
      return;
    }
    const question=JSON.parse(input.messages.at(-1).content).request;
    const reply=question==='can you draw a cat'
      ? (input.format.properties.tool?.enum.includes('image_generate') ? {tool:'none',source:'current-message'} : {mode:'image_generate'})
      : question==='can you draw a picture of a cat?'
      ? (input.format.properties.tool?.enum.includes('image_generate') ? {tool:'image_generate',source:'current-message'} : {mode:'image_generate'})
      : question==='what is root of x^3=1' ? {mode:'unity_roots'}
      : question==='can you draw a diagram to explain this?' ? {mode:'unity_diagram'}
      : question==='Inspect recent direct child process events.'
      ? {mode:'delegate',tool:'computer_process_diagnostics',subject:'direct child process events'}
      : {mode:'respond',answer:'In ordinary arithmetic, 1+1=2.'};
    res.end(JSON.stringify({done:true,message:{content:JSON.stringify(reply)}}));
    return;
  }
  res.end(JSON.stringify({models:[{name:'qwen3:1.7b',size:1024**3,context_length:2048},...(req.url==='/api/tags'?[{name:'qwen2.5vl:3b',size:1024**3}]:[])]}));
});
async function checkWindowsChat(page,log){
  const before=readFileSync(log,'utf8');
  const editor=page.getByPlaceholder('Type a message or drop a file…');
  const submit=async(text,expected)=>{
    const count=inferences.length;
    await editor.fill(text);
    await editor.press('Enter');
    await page.getByText(expected).last().waitFor({state:'visible',timeout:15000});
    await page.getByRole('button',{name:'Send',exact:true}).waitFor({state:'visible'});
    assert.equal(inferences.length,count+1);
    const inference=inferences.at(-1);
    assert.equal(inference.tools,undefined);
    assert.equal(JSON.parse(inference.messages.at(-1).content).request,text);
    assert.equal(inference.options.num_ctx,2048);
  };
  for(const withHistory of [false,true]){
    const count=await page.evaluate(async()=> (await window.agent.chats.list()).length);
    await page.getByRole('button',{name:'+ New chat',exact:true}).click();
    await page.waitForFunction(async n=>(await window.agent.chats.list()).length===n+1,count);
    await page.getByText(/ordinary arithmetic/).last().waitFor({state:'hidden'});
    if(withHistory)await submit('Inspect recent direct child process events.',/cannot rule out/);
    await submit('proof 1+1=3',/ordinary arithmetic/);
  }
  await delay(500);
  const delta=readFileSync(log,'utf8').slice(before.length);
  assert.equal(delta.match(/Turn started \(/g)?.length,3);
  assert.equal(delta.match(/Turn completed \(/g)?.length,3);
  assert.doesNotMatch(delta,/\] Process \{/);
  console.log('PASS three installed Windows Enter submissions, one fixture inference each, zero wrapped child events');
  await submit('what is root of x^3=1',/The complex roots/);
  await page.locator('.message-content .katex .mfrac').first().waitFor({state:'visible'});
  assert.equal(await page.locator('.katex-error').count(),0);
  await editor.fill('can you draw a diagram to explain this?');
  await editor.press('Enter');
  await page.getByRole('img',{name:'The 3 roots of unity in the complex plane'}).waitFor();
  await page.getByRole('button',{name:'Send',exact:true}).waitFor();
  const count=inferences.length;
  await editor.fill('can you draw a picture of a cat?');
  await editor.press('Enter');
  await page.getByText(/Install missing local picture components/).waitFor();
  await page.getByRole('button',{name:'Deny',exact:true}).click();
  await page.getByText(/Picture setup cancelled/).last().waitFor();
  assert.equal(inferences.length,count+2);
  assert.equal(inferences.at(-1).format.properties.tool.enum.includes('image_generate'),true);
  assert.doesNotMatch(readFileSync(log,'utf8').slice(before.length),/\] Process \{/);
  console.log('PASS Windows KaTeX fractions, follow-up SVG and picture approval cancellation');
  const initial=inferences.length;
  const camera=await page.evaluate(async()=>{
    const {chats,vision,trace}=window.agent;
    const canvas=document.createElement('canvas');
    const file={filename:'photo.jpg',mimeType:'image/jpeg',base64:canvas.toDataURL('image/jpeg').split(',')[1]};
    const chat=await chats.create('Camera fixture',null);
    const result=await vision.describePhoto(file);
    await chats.send(chat.id,'What do you see in this photo?',[file],result.captureId);
    return {messages:await chats.messages(chat.id),traces:await trace.list(chat.id)};
  });
  assert.equal(inferences.length,initial+1);
  assert.equal(camera.messages[0].attachments.length,1);
  assert.equal(camera.messages[1].content,'A worksheet showing hexagonal numbers.');
  assert.equal(camera.traces[0].tools[0].name,'camera_vision');
  // Reproduce a resident model proposing a picture then rejecting it.
  await editor.fill('can you draw a cat');
  await editor.press('Enter');
  await page.getByText(/I could not verify an image request/).last().waitFor();
  await page.getByRole('button',{name:'Send',exact:true}).waitFor();
  assert.equal(await page.getByRole('button',{name:'Approve',exact:true}).count(),0);
  assert.equal(await page.getByText(/Install missing local picture components/).count(),0);
  assert.equal(inferences.length,initial+3);
  assert.doesNotMatch(readFileSync(log,'utf8').slice(before.length),/\] Process \{/);
  console.log('PASS Windows conflicting drawing decisions stopped before approval or setup');
  console.log('PASS attached camera photo reused vision result without history planning');
}

try {
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  for (const configured of [false,true]) {
    requests.length=0;
    const app=await electron.launch({
      executablePath,
      args:['--user-data-dir='+profile],
      env:{...process.env,OLLAMA_HOST:'http://127.0.0.1:'+server.address().port},
      timeout:45000,
    });
    try {
      const page=await app.firstWindow();
      await page.waitForFunction(()=>window.agent?.setup && document.body.innerText.trim().length>20);
      assert.equal(await page.evaluate(()=>window.agent.setup.isComplete()),configured);
      const log=await page.evaluate(()=>window.agent.setup.getLogPath());
      await delay(5000);
      const marker='Runtime started; version ';
      const contents=readFileSync(log,'utf8');
      assert.ok(contents.includes(marker));
      const events=contents.slice(contents.lastIndexOf(marker)).split(/\r?\n/)
        .filter(line=>line.includes('] Process {'))
        .map(line=>JSON.parse(line.slice(line.indexOf('{'))));
      const starts=events.filter(e=>e.event==='start');
      console.log({configured,starts:starts.map(e=>e.program),hidden:starts.map(e=>e.windowsHide)});
      assert.ok(starts.every(e=>e.windowsHide===true));
      if (configured) {
        assert.equal(starts.length,0);
        assert.ok(requests.includes('/api/ps'));
        assert.ok(!requests.includes('/api/chat'));
        await checkWindowsChat(page,log);
      } else {
        await page.evaluate(()=>window.agent.setup.completeSetup());
      }
    } finally {await app.close();}
  }
} finally {
  server.close();
  rmSync(profile,{recursive:true,force:true,maxRetries:5,retryDelay:300});
}
