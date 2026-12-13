// Fetch the Ollama Windows installer at build time so it can be bundled
// inside the OpenBuddy package (resources/OllamaSetup.exe). The installer
// is ~2 GB and is never committed to git (see .gitignore) and never pushed
// to GitHub — it is downloaded fresh for each release build.
// Usage: npm run fetch:ollama
// Uses curl (reliable here); Node fetch to GitHub release assets times out
// in this environment.

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'build-resources');
const outFile = path.join(outDir, 'OllamaSetup.exe');
const url = 'https://ollama.com/download/OllamaSetup.exe';
const MIN_BYTES = 1_000_000_000; // the installer is ~2 GB; anything smaller is a failed/partial download

function runCurl(args) {
  return new Promise((resolve, reject) => {
    execFile('curl', args, { maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error(stderr || err.message));
      else resolve(stdout);
    });
  });
}

const existing = fs.existsSync(outFile) ? fs.statSync(outFile).size : 0;
if (existing >= MIN_BYTES) {
  console.log(`Ollama installer already present (${(existing / 1024 / 1024).toFixed(0)} MB): ${outFile}`);
  process.exit(0);
}

fs.mkdirSync(outDir, { recursive: true });
console.log(`Downloading ${url} ...`);
await runCurl(['-sL', '--max-time', '1800', '-o', outFile, url]);
const size = fs.statSync(outFile).size;
if (size < MIN_BYTES) {
  fs.unlinkSync(outFile);
  throw new Error(`Downloaded installer is only ${size} bytes (expected > 1 GB) — download failed.`);
}
console.log(`Saved ${(size / 1024 / 1024).toFixed(0)} MB to ${outFile}`);
