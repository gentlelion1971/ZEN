// Physical Windows acceptance checklist generator (Stage 7 Lane E).
// Usage:
//   node scripts/windows-acceptance-checklist.mjs <full-candidate-sha> [out-dir]
// Writes run.json (acceptance matrix plan) and CHECKLIST.md (human steps)
// into out-dir (default: ./windows-acceptance). Records observations only;
// never executes prompts, installs, or controls the desktop.
import fs from 'node:fs';
import path from 'node:path';
import {acceptancePlan} from './stage6-acceptance.mjs';

const [, , sha, outDir = 'windows-acceptance'] = process.argv;
if (!sha) throw Error('Use windows-acceptance-checklist.mjs <full-candidate-sha> [out-dir]');

const plan = acceptancePlan(sha, 'win32');
plan.source = 'physical';
fs.mkdirSync(outDir, {recursive: true});
fs.writeFileSync(path.join(outDir, 'run.json'), JSON.stringify(plan, null, 2) + '\n');

const checklist = `# ZEN Physical Windows Acceptance Checklist

Candidate: \`${sha}\`
Machine: Windows 11, RTX 3060 12GB, local Ollama (qwen3.5:9b)
Evidence rules: opaque evidence IDs only; never paste transcripts, secrets,
or personal data into run.json. Fixture/CI results are not physical evidence.

## Before starting
- [ ] Disposable Windows profile; note GPU/RAM/Ollama version in run.json
      (\`hardware\`, \`model\`, \`residency\` fields).
- [ ] \`git rev-parse HEAD\` in the checkout equals the candidate SHA.
- [ ] Benchmark: \`node scripts/benchmark-turns.mjs --ollama qwen3.5:9b --rounds 10\`

## Installer lifecycle (record each cycle in run.json \`cycles\`)
- [ ] clean: fresh install, launch, shortcuts present, self-check all green
      (Settings > Installation self-check).
- [ ] upgrade-1/2/3: three consecutive upgrades; settings, memories, skills,
      shared models and synthetic credential survive each time.
- [ ] interruption: kill installer mid-staging; prior build recovered, no
      pending transaction, app launches.
- [ ] rollback: previous version restored and launches.
- [ ] uninstall: app and shortcuts removed; user data and credentials retained.

## Devices and voice
- [ ] Microphone dictation (Chinese and English), Call mode round trip.
- [ ] Consecutive camera captures keep separate attachments; OCR + translate.
- [ ] Voice repair: corrupt a Piper model copy in a disposable profile,
      self-check names it, Repair Voice restores it.

## Browser regression (owner scenario)
- [ ] "can you shop a pair of boy shoes of size 7, black sneeker, less than
      $50 on walmart.com, please search the product for me" — same-turn search,
      candidate-by-candidate verification, evidence recorded, browser stays open.
- [ ] Follow-ups: cheaper ones / compare first three / same on Amazon /
      best value. Manual takeover > 5 minutes; screenshot correction continues
      the task (no OCR detour). One non-shopping research task.

## Task matrix
- [ ] Complete the 100 attempts in run.json (10 tasks x 10 rounds), filling
      evidenceId, counters, reportedSuccess, dataLoss and observed checks.
- [ ] Validate: \`node scripts/stage6-acceptance.mjs check ${outDir}/run.json\`
      Target: >= 99/100, zero false success, zero data loss, all 7 cycles verified.
`;
fs.writeFileSync(path.join(outDir, 'CHECKLIST.md'), checklist);
console.log(`Wrote ${path.join(outDir, 'run.json')} and ${path.join(outDir, 'CHECKLIST.md')}`);
