import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

test('windows acceptance checklist writes physical plan and human steps', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zen-checklist-'));
  const sha = 'a'.repeat(40);
  execFileSync(process.execPath,
    ['scripts/windows-acceptance-checklist.mjs', sha, dir],
    {cwd: fileURLToPath(new URL('../..', import.meta.url))});
  const run = JSON.parse(fs.readFileSync(path.join(dir, 'run.json'), 'utf8'));
  assert.equal(run.source, 'physical');
  assert.equal(run.platform, 'win32');
  assert.equal(run.attempts.length, 100);
  assert.deepEqual(run.cycles.map(c => c.id),
    ['clean', 'upgrade-1', 'upgrade-2', 'upgrade-3', 'interruption', 'rollback', 'uninstall']);
  const checklist = fs.readFileSync(path.join(dir, 'CHECKLIST.md'), 'utf8');
  assert.match(checklist, /upgrade-1\/2\/3/);
  assert.match(checklist, /stage6-acceptance\.mjs check/);
  fs.rmSync(dir, {recursive: true, force: true});
});
