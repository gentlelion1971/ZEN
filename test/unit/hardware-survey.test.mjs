// Unit tests for the v0.2.25 first-run hardware survey
// (src/main/hardware-survey.ts): GPU probing (nvidia-smi + WMI fallback),
// disk listing, the model-choice table, the plain-language summary and
// log lines, the fit check, and the full run (folders + log + persist).
// Run: npm run build && npm run test:unit
// All code, comments, log messages and docs in this project are English only.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  VRAM_FOR_14B_BYTES,
  VRAM_FOR_8B_BYTES,
  chooseChatModel,
  collectHardwareSurvey,
  formatSurveyLogLines,
  formatSurveySummary,
  isValidSurvey,
  listDiskInfo,
  maxVramBytes,
  modelFitsHardware,
  osLabel,
  parseNvidiaSmi,
  parseWmicVideoControllers,
  probeGpus,
  runHardwareSurvey,
} from '../../dist/main/hardware-survey.js';

const GB = 1024 * 1024 * 1024;

test('osLabel: Windows 11 / 10 by build, raw fallback otherwise', () => {
  assert.equal(osLabel('win32', '10.0.26100', 'Windows_NT'), 'Windows 11');
  assert.equal(osLabel('win32', '10.0.22000', 'Windows_NT'), 'Windows 11');
  assert.equal(osLabel('win32', '10.0.19045', 'Windows_NT'), 'Windows 10');
  assert.equal(osLabel('win32', '6.1.7601', 'Windows_NT'), 'Windows (build 6.1.7601)');
  assert.equal(osLabel('linux', '6.8.0-31-generic', 'Linux'), 'Linux 6.8.0-31-generic');
});

test('parseNvidiaSmi: name + MiB per line, skips junk', () => {
  const gpus = parseNvidiaSmi('NVIDIA GeForce RTX 3060, 12288 MiB\nNVIDIA GeForce RTX 3060, 12288 MiB\n\nnot a gpu line\n');
  assert.equal(gpus.length, 2);
  assert.equal(gpus[0].name, 'NVIDIA GeForce RTX 3060');
  assert.equal(gpus[0].vramBytes, 12288 * 1024 * 1024);
});

test('parseWmicVideoControllers: name + RAM, 4 GB sentinel means unknown', () => {
  const csv = 'Node,Name,AdapterRAM\nPC,Intel(R) UHD Graphics 630,1073741824\nPC,NVIDIA GeForce RTX 3060,4294967295\nPC,Old Card,0\n';
  const gpus = parseWmicVideoControllers(csv);
  assert.equal(gpus.length, 3);
  assert.equal(gpus[0].name, 'Intel(R) UHD Graphics 630');
  assert.equal(gpus[0].vramBytes, 1073741824);
  assert.equal(gpus[1].name, 'NVIDIA GeForce RTX 3060');
  assert.equal(gpus[1].vramBytes, null);
  assert.equal(gpus[2].vramBytes, null);
});

test('probeGpus: nvidia-smi wins; WMI fallback when it is absent', () => {
  const execFile = (cmd) => {
    if (cmd === 'nvidia-smi') return 'NVIDIA GeForce RTX 3060, 12288 MiB\n';
    return null;
  };
  assert.deepEqual(probeGpus({ platform: 'win32', execFile }), [
    { name: 'NVIDIA GeForce RTX 3060', vramBytes: 12288 * 1024 * 1024 },
  ]);

  const wmicOnly = (cmd) => {
    if (cmd === 'wmic') return 'Node,Name,AdapterRAM\nPC,AMD Radeon RX 6700 XT,4294967295\n';
    return null;
  };
  assert.deepEqual(probeGpus({ platform: 'win32', execFile: wmicOnly }), [
    { name: 'AMD Radeon RX 6700 XT', vramBytes: null },
  ]);

  assert.deepEqual(probeGpus({ platform: 'win32', execFile: () => null }), []);
  assert.deepEqual(probeGpus({ platform: 'linux', execFile: () => null }), []);
});

test('listDiskInfo: total + free per drive, skips drives that error', () => {
  const statfs = (p) => {
    if (p === 'C:\\') return { blocks: 1000, bavail: 400, bsize: 4096 };
    if (p === 'D:\\') return { blocks: 2000, bavail: 1800, bsize: 4096 };
    throw new Error('no such drive');
  };
  const disks = listDiskInfo(statfs, 'win32');
  assert.deepEqual(disks, [
    { drive: 'C:', totalBytes: 1000 * 4096, freeBytes: 400 * 4096 },
    { drive: 'D:', totalBytes: 2000 * 4096, freeBytes: 1800 * 4096 },
  ]);
  assert.deepEqual(listDiskInfo(statfs, 'linux'), []);
});

test('chooseChatModel: the table — 12 GB → 14b, 8 GB → 8b, small/none → 4b', () => {
  const vram = (gb) => [{ name: 'GPU', vramBytes: gb * GB }];
  assert.equal(chooseChatModel(vram(12)).tag, 'qwen3:14b');
  assert.equal(chooseChatModel(vram(16)).tag, 'qwen3:14b');
  assert.equal(chooseChatModel(vram(11)).tag, 'qwen3:14b');
  assert.equal(chooseChatModel(vram(10)).tag, 'qwen3:8b');
  assert.equal(chooseChatModel(vram(8)).tag, 'qwen3:8b');
  assert.equal(chooseChatModel(vram(6)).tag, 'qwen3:8b');
  assert.equal(chooseChatModel(vram(4)).tag, 'qwen3:4b');
  assert.equal(chooseChatModel([]).tag, 'qwen3:4b');
  assert.equal(chooseChatModel([{ name: 'AMD Radeon', vramBytes: null }]).tag, 'qwen3:8b');
  // The reason names the deciding number.
  assert.match(chooseChatModel(vram(12)).reason, /12\.0 GB/);
  assert.match(chooseChatModel(vram(8)).reason, /qwen3:14b needs about 9 GB/);
  assert.match(chooseChatModel([]).reason, /No graphics card/);
  // Threshold constants match the documented table.
  assert.equal(VRAM_FOR_14B_BYTES, 11 * GB);
  assert.equal(VRAM_FOR_8B_BYTES, 6 * GB);
  // The largest VRAM wins when several GPUs are present.
  assert.equal(chooseChatModel([...vram(4), ...vram(12)]).tag, 'qwen3:14b');
  assert.equal(maxVramBytes([...vram(4), ...vram(12)]), 12 * GB);
  assert.equal(maxVramBytes([]), null);
  assert.equal(maxVramBytes([{ name: 'X', vramBytes: null }]), null);
});

test('collectHardwareSurvey: fake 3060 machine → 14b, best disk D:', () => {
  const survey = collectHardwareSurvey({
    platform: 'win32',
    release: '10.0.26100',
    osType: 'Windows_NT',
    cpuModel: '13th Gen Intel(R) Core(TM) i7-13700K',
    cpuCount: 16,
    totalMemBytes: 32 * GB,
    execFile: (cmd) => (cmd === 'nvidia-smi' ? 'NVIDIA GeForce RTX 3060, 12288 MiB\n' : null),
    statfs: (p) => {
      if (p === 'C:\\') return { blocks: 100000, bavail: 20000, bsize: 4096 };
      if (p === 'D:\\') return { blocks: 200000, bavail: 150000, bsize: 4096 };
      throw new Error('no such drive');
    },
  });
  assert.equal(survey.os.label, 'Windows 11');
  assert.equal(survey.cpu.model, '13th Gen Intel(R) Core(TM) i7-13700K');
  assert.equal(survey.cpu.cores, 16);
  assert.equal(survey.ramBytes, 32 * GB);
  assert.equal(survey.gpus.length, 1);
  assert.equal(survey.bestDisk, 'D:');
  assert.equal(survey.recommendedModel, 'qwen3:14b');
  assert.ok(survey.surveyedAt.length > 0);
});

test('collectHardwareSurvey: no GPU → 4b and a plain record of it', () => {
  const survey = collectHardwareSurvey({
    platform: 'win32',
    release: '10.0.19045',
    osType: 'Windows_NT',
    cpuModel: 'Intel(R) Core(TM) i5-8400',
    cpuCount: 6,
    totalMemBytes: 16 * GB,
    execFile: () => null,
    statfs: () => {
      throw new Error('no drive');
    },
  });
  assert.equal(survey.os.label, 'Windows 10');
  assert.deepEqual(survey.gpus, []);
  assert.deepEqual(survey.disks, []);
  assert.equal(survey.bestDisk, null);
  assert.equal(survey.recommendedModel, 'qwen3:4b');
});

test('formatSurveySummary + log lines contain the surveyed values', () => {
  const survey = collectHardwareSurvey({
    platform: 'win32',
    release: '10.0.26100',
    osType: 'Windows_NT',
    cpuModel: '13th Gen Intel(R) Core(TM) i7-13700K',
    cpuCount: 16,
    totalMemBytes: 32 * GB,
    execFile: (cmd) => (cmd === 'nvidia-smi' ? 'NVIDIA GeForce RTX 3060, 12288 MiB\n' : null),
    statfs: (p) => {
      if (p === 'C:\\') return { blocks: 100000, bavail: 20000, bsize: 4096 };
      if (p === 'D:\\') return { blocks: 200000, bavail: 150000, bsize: 4096 };
      throw new Error('no such drive');
    },
  });
  const summary = formatSurveySummary(survey);
  assert.match(summary, /Windows 11/);
  assert.match(summary, /NVIDIA GeForce RTX 3060 \(12\.0 GB video memory\)/);
  assert.match(summary, /32\.0 GB RAM/);
  assert.match(summary, /using qwen3:14b/);
  const lines = formatSurveyLogLines(survey);
  assert.ok(lines.some((l) => l.includes('OS: Windows 11')));
  assert.ok(lines.some((l) => l.includes('CPU: 13th Gen Intel(R) Core(TM) i7-13700K (16 cores)')));
  assert.ok(lines.some((l) => l.includes('RAM: 32.0 GB')));
  assert.ok(lines.some((l) => l.includes('GPU: NVIDIA GeForce RTX 3060 — 12.0 GB video memory')));
  assert.ok(lines.some((l) => l.includes('Disk D:')));
  assert.ok(lines.some((l) => l.includes('Most free space: D:')));
  assert.ok(lines.some((l) => l.includes('Recommended chat model: qwen3:14b')));
});

test('modelFitsHardware: fits / too-big / unknown', () => {
  assert.equal(modelFitsHardware(9, 12 * GB), 'fits');
  assert.equal(modelFitsHardware(9, 8 * GB), 'too-big');
  assert.equal(modelFitsHardware(5, 8 * GB), 'fits');
  assert.equal(modelFitsHardware(null, 12 * GB), 'unknown');
  assert.equal(modelFitsHardware(9, null), 'unknown');
});

test('runHardwareSurvey: creates the output folder, logs, persists', () => {
  const logged = [];
  let saved = null;
  let folderResolved = false;
  const survey = runHardwareSurvey({
    platform: 'win32',
    release: '10.0.26100',
    osType: 'Windows_NT',
    cpuModel: 'CPU',
    cpuCount: 8,
    totalMemBytes: 32 * GB,
    execFile: (cmd) => (cmd === 'nvidia-smi' ? 'NVIDIA GeForce RTX 3060, 12288 MiB\n' : null),
    statfs: (p) => {
      if (p === 'C:\\') return { blocks: 100000, bavail: 20000, bsize: 4096 };
      throw new Error('no such drive');
    },
    log: (msg) => logged.push(msg),
    resolveOutputFolder: () => {
      folderResolved = true;
      return { folder: 'D:\\OpenBuddy Files', drive: 'D:' };
    },
    saveSurvey: (s) => {
      saved = s;
    },
  });
  assert.equal(folderResolved, true);
  assert.equal(survey.recommendedModel, 'qwen3:14b');
  assert.equal(saved, survey);
  assert.ok(logged.some((l) => l.includes('Hardware survey')));
  assert.ok(logged.some((l) => l.includes('Recommended chat model: qwen3:14b')));
  assert.ok(logged.some((l) => l.includes('Output folder: D:\\OpenBuddy Files')));
});

// ---------------------------------------------------------------------------
// v0.2.32 — validate a stored survey before it reaches Settings.
// Settings renders survey.os.label / survey.cpu.model / survey.gpus.map
// with only a `survey` truthiness guard, so a stored partial survey
// throws during render — and with no error boundary that unmounts the
// whole app into a black window. An invalid survey is "not checked yet".
// ---------------------------------------------------------------------------

const VALID_SURVEY = {
  os: { label: 'Windows 11', platform: 'win32', release: '10.0.26100' },
  cpu: { model: 'Intel Core i7-9750H', cores: 12 },
  ramBytes: 32 * GB,
  gpus: [{ name: 'NVIDIA GeForce RTX 3060', vramBytes: 12 * GB }],
  disks: [{ drive: 'C:', freeBytes: 100 * GB, totalBytes: 500 * GB }],
  bestDisk: 'D:',
  recommendedModel: 'qwen3:14b',
  recommendedReason: '12 GB of video memory',
  surveyedAt: '2026-11-29T22:00:00.000Z',
};

test('isValidSurvey: a full survey passes; a real collected survey passes', () => {
  assert.equal(isValidSurvey(VALID_SURVEY), true);
  assert.equal(
    isValidSurvey(
      collectHardwareSurvey({
        platform: 'win32',
        release: '10.0.26100',
        osType: 'Windows_NT',
        cpuModel: 'Intel Core i7',
        cpuCount: 12,
        totalMemBytes: 32 * GB,
        nvidiaSmi: () => 'NVIDIA GeForce RTX 3060, 12288 MiB',
        statfs: () => ({ bsize: 4096, blocks: 1000, bfree: 500, bavail: 500 }),
      }),
    ),
    true,
  );
});

test('isValidSurvey: a partial stored survey is invalid — every field that Settings renders is required', () => {
  // Missing gpus (the render maps over it).
  assert.equal(isValidSurvey({ ...VALID_SURVEY, gpus: undefined }), false);
  // A gpu without a name.
  assert.equal(isValidSurvey({ ...VALID_SURVEY, gpus: [{ vramBytes: 12 * GB }] }), false);
  // Missing os.label / cpu.model / cpu.cores.
  assert.equal(isValidSurvey({ ...VALID_SURVEY, os: {} }), false);
  assert.equal(isValidSurvey({ ...VALID_SURVEY, cpu: { model: 'Intel' } }), false);
  // Missing disks / recommended model / timestamp.
  assert.equal(isValidSurvey({ ...VALID_SURVEY, disks: 'C:' }), false);
  assert.equal(isValidSurvey({ ...VALID_SURVEY, recommendedModel: '' }), false);
  assert.equal(isValidSurvey({ ...VALID_SURVEY, surveyedAt: '' }), false);
  // Null, an array, a string, a bare {} — none of them is a survey.
  assert.equal(isValidSurvey(null), false);
  assert.equal(isValidSurvey(undefined), false);
  assert.equal(isValidSurvey([]), false);
  assert.equal(isValidSurvey('Windows 11'), false);
  assert.equal(isValidSurvey({}), false);
});
