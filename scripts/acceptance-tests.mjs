// One acceptance-test invocation for installer, CI and developer machines.
// Node's --import is an ESM specifier, NOT a native Windows absolute path.
// Keep the specifier relative to the explicit working directory so drive
// letters, backslashes, spaces and non-ASCII installation paths are safe.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

export const acceptanceTestFiles = Object.freeze([
  'test/maintenance/installer.test.mjs',
  'test/maintenance/preferences.test.mjs',
  'test/unit/context53.test.mjs',
  'test/unit/context54.test.mjs',
  'test/unit/desktop55.test.mjs',
  'test/unit/desktop56.test.mjs',
  'test/unit/open-target57.test.mjs',
  'test/unit/semantic-planner.test.mjs',
  'test/unit/recovery47.test.mjs',
  'test/unit/result-validator51.test.mjs',
]);
export function acceptanceTestArgs() {
  return ['--test', '--test-reporter=tap', '--import=./test/unit/register.mjs', ...acceptanceTestFiles];
}
export function acceptanceLoaderArgs() {
  return ['--import=./test/unit/register.mjs', '--input-type=module', '-e', "console.log('Acceptance test module loader OK')"];
}
export function runtimeAcceptanceArgs() {return ['--experimental-strip-types','--test','test/runtime/background-process.test.mjs','test/runtime/fast-response.test.mjs'];}
const filename = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === filename) {
  const cwd = path.resolve(path.dirname(filename), '..');
  for (const args of [acceptanceLoaderArgs(), acceptanceTestArgs(), runtimeAcceptanceArgs()]) {
    const result = spawnSync(process.execPath, args, {cwd, stdio:'inherit', windowsHide:true});
    if (result.error) { console.error(result.error); process.exitCode = 1; break; }
    if (result.status !== 0) { process.exitCode = result.status ?? 1; break; }
  }
}
