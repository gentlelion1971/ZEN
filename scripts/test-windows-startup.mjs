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
const server=createServer((req,res)=>{
  requests.push(req.url);
  res.setHeader('Content-Type','application/json');
  res.end(JSON.stringify({models:[{name:'qwen3:1.7b',size:1024**3}]}));
});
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
      } else {
        await page.evaluate(()=>window.agent.setup.completeSetup());
      }
    } finally {await app.close();}
  }
} finally {
  server.close();
  rmSync(profile,{recursive:true,force:true,maxRetries:5,retryDelay:300});
}
