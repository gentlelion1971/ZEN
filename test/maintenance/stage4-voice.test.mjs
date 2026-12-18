import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const sidecar = fileURLToPath(new URL('../../python/sidecar/', import.meta.url));
const python = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');

test('fresh voice process responds after unavailable, empty and corrupt captures offline', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ZEN \u8bed\u97f3 '));
  t.after(() => fs.rmSync(root, {recursive:true, force:true}));
  const files = ['missing.wav','empty.webm','broken.webm'].map(name => path.join(root,name));
  fs.writeFileSync(files[1], '');
  fs.writeFileSync(files[2], 'truncated webm');
  const requests = [{type:'ping'}, ...files.map(audioPath => ({type:'transcribe', audioPath})),
    {type:'ping'}, {type:'shutdown'}];
  const run = spawnSync(python, ['-B', 'voice.py'], {
    cwd:sidecar, encoding:'utf8', windowsHide:true, timeout:15000,
    env:{...process.env, HF_HUB_OFFLINE:'1', VOICE_DATA_DIR:root},
    input:requests.map(req => JSON.stringify(req)).join('\n') + '\n',
  });
  assert.equal(run.status, 0, run.error?.message || run.stderr);
  const replies = run.stdout.trim().split(/\r?\n/).map(line => JSON.parse(line));
  assert.deepEqual(replies.map(r => r.type), ['pong','error','error','error','pong']);
  assert.match(replies[1].message, /unavailable/i);
  assert.match(replies[2].message, /empty/i);
  assert.match(replies[3].message, /decod/i);
  assert.doesNotMatch(run.stdout + run.stderr, /broken\.webm|empty\.webm|missing\.wav|Traceback/);
  assert.deepEqual(fs.readdirSync(root).sort(), ['broken.webm','empty.webm']);
});
