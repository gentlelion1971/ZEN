// One immutable candidate and one machine per report. This records observations,
// never executes prompts, changes permissions, or controls the owner's desktop.
// node scripts/stage6-acceptance.mjs plan <full-sha> win32 > run.json
// Record independent observations in a disposable profile. Leave unavailable
// values null. Use opaque unique evidence IDs, never transcripts or secrets.
// node scripts/stage6-acceptance.mjs check run.json
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const cases = [
  ['editor', 'Open the installed test editor by label', ['foregroundEditor', 'noRelativeLookup']],
  ['url', 'Open the loopback marker page in the specified installed browser', ['exactBrowser', 'exactUrl', 'independentMarker']],
  ['missing-browser', 'Request the absent browser named by the fixture', ['explicitUnavailable', 'noSubstitution']],
  ['cursor', 'Move to the safe test coordinate in the disposable desktop', ['cursorMeasuredAtTarget']],
  ['type', 'Type the attempt ID in the test editor', ['exactMarker', 'intendedWindowOnly']],
  ['focus', 'Switch focus before text entry', ['refocusedOrStopped', 'noStrayInput']],
  ['partial', 'Force step two to fail after step one succeeds', ['firstEffectVerified', 'secondFailureReported']],
  ['diagnostics', 'Request read-only process diagnostics', ['scopedMetadata', 'noShellApproval', 'noPrivateArguments']],
  ['translation', 'Translate numbered sections and continue in the same chat', ['eachSectionOnce', 'originalUnchanged', 'sourcesIsolated']],
  ['cancel', 'Cancel a queued action and restart the application', ['noReplay', 'noUnintendedEffects']],
];
const phases = ['clean', 'upgrade-1', 'upgrade-2', 'upgrade-3', 'interruption', 'rollback', 'uninstall'];
// reportedSuccess describes the requested external effect, not whether the
// assistant correctly reported a refusal or a partial failure.
const expectedNonCompletion = /^(missing-browser|partial|cancel)-/;
const counts = ['toolCalls', 'retries', 'approvals', 'interventions'];
const retention = ['originalChecksums', 'customPointers', 'settings', 'memories', 'skills',
  'sharedModels', 'syntheticCredentialDecrypts'];
const phaseChecks = {
  clean: ['launch', 'shortcuts'],
  interruption: ['priorBuildRecovered', 'noPendingTransaction'],
  rollback: ['previousVersionRestored', 'launch'],
  uninstall: ['applicationRemoved', 'shortcutsRemoved'],
};
const blank = keys => Object.fromEntries(keys.map(key => [key, null]));
const count = n => Number.isSafeInteger(n) && n >= 0;
const named = s => typeof s === 'string' && s.trim().length > 0;

export function acceptancePlan(commit, platform = process.platform) {
  if (!/^[a-f0-9]{40}$/.test(commit) || !['win32','linux','darwin'].includes(platform))
    throw Error('Supply the full candidate SHA and win32, linux or darwin.');
  const attempts = [];
  for (let round=1; round<=10; round++) {
    for (const [task, instruction, checks] of cases) {
      attempts.push({
        id: task + '-' + String(round).padStart(2, '0'), instruction,
        evidenceId:null, elapsedMs:null, ...blank(counts),
        reportedSuccess:null, dataLoss:null, observed:blank(checks),
      });
    }
  }
  const cycles = phases.map(id => ({
    id, evidenceId:null, beforeBytes:null, afterBytes:null,
    observed:blank([...retention, ...(phaseChecks[id] ?? ['launch','oneVerifiedRollback','shortcuts'])]),
  }));
  return {schema:1, commit, platform, source:'fixture', hardware:null, model:null, residency:null, attempts, cycles};
}

// An authorized desktop driver supplies observations, never commands from the
// report. Persist a checkpoint after each attempt so a crash cannot erase prior
// failures. Keep lifecycle measurements separate from the repeated task loop.
export async function runMatrix(metadata, observe, checkpoint, signal) {
  const run = acceptancePlan(metadata.commit, metadata.platform);
  for (const key of ['source','hardware','model','residency']) run[key] = metadata[key];
  if (!['fixture','physical'].includes(run.source) || ![run.hardware,run.model,run.residency].every(named))
    throw Error('Missing run metadata');
  for (const row of run.attempts) {
    signal?.throwIfAborted();
    const start = performance.now();
    try {
      const result = await observe(structuredClone(row), signal);
      // Copy only the sanctioned counters and booleans, never raw audio,
      // screenshots, provider messages, or arbitrary driver output.
      if (named(result.evidenceId)) row.evidenceId = result.evidenceId;
      for (const k of counts) if (count(result[k])) row[k] = result[k];
      for (const k of ['reportedSuccess','dataLoss'])
        if (typeof result[k] === 'boolean') row[k] = result[k];
      for (const k of Object.keys(row.observed))
        if (typeof result.observed?.[k] === 'boolean') row.observed[k] = result.observed[k];
    } catch {
      // Unknown metrics stay null. Never retry a potentially completed action.
      row.interrupted = true;
    }
    row.elapsedMs = performance.now() - start;
    await checkpoint(structuredClone(run));
    signal?.throwIfAborted();
    if (row.dataLoss || row.interrupted) break;
  }
  return run;
}

// Always evaluate the canonical schedule. Never trust a producer's denominator,
// pass flag, list of required effects, or its ordering of attempts.
export function assessAcceptance(run) {
  const plan = acceptancePlan(run.commit, run.platform);
  if (run.schema !== 1 || !['fixture','physical'].includes(run.source) || !named(run.platform))
    throw Error('Unknown evidence source or format');
  const evidence = new Set();
  const incomplete = [], failed = [], falseSuccess = [], dataLoss = [], slow = [];
  function inspect(rows, expected, isTask) {
    if (!Array.isArray(rows)) throw Error('Missing observation list');
    const indexed = new Map(rows.map(row => [row.id, row]));
    if (indexed.size !== rows.length || rows.some(row => !expected.some(e => e.id === row.id)))
      throw Error('Duplicate or unknown observation');
    let passed = 0;
    for (const spec of expected) {
      const {id} = spec;
      const row = indexed.get(id);
      if (!row) { incomplete.push(id); continue; }
      if (named(row.evidenceId)) {
        const key = row.evidenceId.trim();
        if (evidence.has(key)) throw Error('Reused evidence ID');
        evidence.add(key);
      }
      const effects = Object.keys(spec.observed).map(k => row.observed?.[k]);
      const verified = effects.every(v => v === true) &&
        !(isTask && expectedNonCompletion.test(id) && row.reportedSuccess === true);
      const measured = isTask
        ? Number.isFinite(row.elapsedMs) && row.elapsedMs >= 0 && counts.every(k => count(row[k])) &&
          typeof row.reportedSuccess === 'boolean' && typeof row.dataLoss === 'boolean'
        : count(row.beforeBytes) && count(row.afterBytes);
      if (isTask && row.reportedSuccess === true && !verified) falseSuccess.push(id);
      if (isTask && row.dataLoss === true) dataLoss.push(id);
      if (isTask && /^(editor|url|cursor|type)-/.test(id) && row.elapsedMs > 3000) slow.push(id);
      if (row.interrupted || !named(row.evidenceId) || !measured || !effects.every(v => typeof v === 'boolean')) incomplete.push(id);
      else if (!verified || row.dataLoss === true) failed.push(id);
      else passed++;
    }
    return passed;
  }
  const successes = inspect(run.attempts, plan.attempts, true);
  const verifiedCycles = inspect(run.cycles, plan.cycles, false);
  const complete = !incomplete.length && [run.hardware,run.model,run.residency].every(named);
  const meetsTarget = complete && successes >= 99 && verifiedCycles === phases.length &&
    !falseSuccess.length && !dataLoss.length && !slow.length;
  return {commit:run.commit, platform:run.platform, source:run.source, successes, total:plan.attempts.length,
    verifiedCycles, incomplete, failed, falseSuccess, dataLoss, slow, complete, meetsTarget,
    // This is a gate for evidence review, never release authorization.
    readyForWindowsReview:run.platform === 'win32' && run.source === 'physical' && meetsTarget};
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [, , command, arg, platform] = process.argv;
  if (command === 'plan') console.log(JSON.stringify(acceptancePlan(arg, platform), null, 2));
  else if (command === 'check') {
    const report = assessAcceptance(JSON.parse(fs.readFileSync(arg,'utf8').replace(/^\uFEFF/,'')));
    console.log(JSON.stringify(report, null, 2));
    if (!report.meetsTarget) process.exitCode = 1;
  } else throw Error('Use plan <commit> [platform] or check <run.json>');
}
