# ZEN — Zero Effort Nexus

ZEN is a local-first personal AI assistant for Windows, Linux and macOS. This branch builds **0.3.0-preview.1**. The preview includes an optional verified import from the 0.2.57 profile. Keep the original profile until all accounts and data have been checked. See [known issues](docs/KNOWN-ISSUES.md) before using a preview.

## Build and check the application

Use Node.js 22.16.0 and Python 3.12 to match CI. From the repository root, run

```sh
npm ci
npm run build
node scripts/acceptance-tests.mjs
python -m compileall -q python
```

The build checks TypeScript and compiles the main process, preload and renderer. Acceptance checks cover selected application behavior, installer maintenance and the runtime. Run `npm run test:unit` after building for the broader suite. Its OCR tests download Tesseract language data and use Python 3, Pillow, DejaVu Sans and Noto Serif CJK at Linux font paths.

## Local model behavior

For eligible local turns, ZEN checks Ollama for a running model with a reported context size. A tool-free model may answer a self-contained question or identify the runtime. Other requests continue through the planner. If no suitable model is running, ZEN skips the extra chat request. The planner may still load a model.

Keep development on `develop`. See the [migration notes](docs/MIGRATION.md) for compatibility details and the [release gates](docs/RELEASE-GATES.md) for outstanding checks before distribution.
