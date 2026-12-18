import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, rm, symlink, rename, link, realpath} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {pinRoot, allowedRoot, projectText, projectEntries, safeRelative} from '../../dist/main/tools/mcp-project-files.js';

test('bounded project files reject escape, aliases, binary and replaced roots', async t => {
  const dir = await realpath(await mkdtemp(join(tmpdir(),'ZEN \u9879\u76ee ')));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const path = join(dir,'project');
  await mkdir(join(path,'docs'),{recursive:true});
  const root = await pinRoot(path);
  assert.equal(allowedRoot(path, []), false);
  assert.equal(allowedRoot(path, [dir]), false);
  for (const bad of ['../secret','a/../b','/etc/foo','C:/foo','a\\b','//host/share','a:b','.env','aux.txt','a.','x//y','a\0b']) {
    assert.equal(safeRelative(bad),false,bad);
    await assert.rejects(projectText(root,bad));
  }
  await writeFile(join(path,'docs','\u6d4b\u8bd5.txt'),'hello');
  assert.equal(await projectText(root,'docs/\u6d4b\u8bd5.txt'),'hello');
  assert.deepEqual(JSON.parse(await projectEntries(root,'docs')).entries,['docs/\u6d4b\u8bd5.txt']);
  await writeFile(join(dir,'secret'),'outside');
  await symlink(dir,join(path,'out'),'junction');
  await assert.rejects(projectText(root,'out/secret'));
  await assert.rejects(projectEntries(root,'out'));
  await link(join(dir,'secret'), join(path,'alias'));
  await assert.rejects(projectText(root,'alias'));
  for (const data of ['x'.repeat(7001),'a\0b',Buffer.from([255])]) {
    await writeFile(join(path,'bad'),data);
    await assert.rejects(projectText(root,'bad'));
  }
  await rename(path,join(dir,'old'));
  await mkdir(path);
  await writeFile(join(path,'replacement'),'outside');
  await assert.rejects(projectText(root,'replacement'));
  await assert.rejects(projectEntries(root,''));
});
