// Regression tests for the owner 2026-12-18 compound request:
// a pasted long article ending "translate the above text into
// chinese and draw pictures to describe the story" was misrouted to
// web/site-search (shopping history hijack), drew a tree from an
// older request, never translated, and still reported Done.
// All code, comments, log messages and docs in this project are
// English only.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compoundTranslateDrawRequest,
  translationArguments,
  translationEdges,
} from '../../dist/main/translation.js';
import { siteSearchRequest } from '../../dist/main/shopping-constraints.js';
import {
  browserControl,
  browserSessionOpen,
  browserState,
  rememberSavedBrowserContext,
  setSavedBrowserTtlMsForTest,
} from '../../dist/main/browser-session.js';
import {
  bindSourceArtifact,
  chunkCoverage,
  recordChunkReceipt,
  sourceStub,
  splitSourceAndInstruction,
} from '../../dist/main/source-artifact.js';
import { createSourceTools } from '../../dist/main/tools/source.js';
import {
  newTurnTrace,
  questionSnippet,
  traceAddModel,
  traceFinish,
  traceModelCount,
  traceSetProgress,
} from '../../dist/main/chat-trace.js';

const ARTICLE = [
  'Jean Bertrand reported a spherical object with a transparent upper',
  'section and two human-like occupants inside, hovering at low altitude',
  'near Carcassonne before rising and rapidly departing. Contemporary',
  'newspaper accounts describe the craft and the witnesses in detail,',
  'while later retellings added details that the original reports do',
  'not establish. Researchers still debate the prank explanation, the',
  'helicopter explanation, and the reliability of the statement that',
  'was attributed to the witness decades after the alleged event.',
].join('\n');
const COMPOUND = ARTICLE + '\ntranslate the above text into chinese and draw pictures to describe the story';
const SHOPPING_HISTORY = ['can you shop a pair of boy shoes size 7 black under $50 on walmart.com'];

test('compound: edge instruction binds language despite the draw clause', () => {
  assert.equal(translationEdges(COMPOUND).language, 'Chinese');
  assert.equal(translationArguments(COMPOUND).language, 'Chinese');
});

test('compound: translate+draw request binds both pieces and the source', () => {
  const compound = compoundTranslateDrawRequest(COMPOUND);
  assert.ok(compound);
  assert.equal(compound.language, 'Chinese');
  assert.equal(compound.sourceText, ARTICLE);
  assert.match(compound.instruction, /draw pictures/);
});

test('compound: plain translation and plain drawing are not captured', () => {
  assert.equal(compoundTranslateDrawRequest(ARTICLE + '\ntranslate the above text into chinese'), undefined);
  assert.equal(compoundTranslateDrawRequest(ARTICLE + '\ndraw pictures to describe the story'), undefined);
  assert.equal(compoundTranslateDrawRequest('translate this into chinese and draw a picture'), undefined);
});

test('compound: article prose naming a language does not bind a target', () => {
  const prose = ARTICLE + '\nThe report was later rendered into chinese and discussed at length by researchers.';
  assert.equal(translationEdges(prose).language, undefined);
});

test('site search: long supplied source is never hijacked by shopping history', () => {
  assert.equal(siteSearchRequest(COMPOUND, SHOPPING_HISTORY), undefined);
  // The genuine short follow-up still resolves as a site search.
  assert.ok(siteSearchRequest('please search the product for me', SHOPPING_HISTORY));
});

test('trace: duplicate model events collapse and count is distinct models', () => {
  const plan = { kind: 'translate', thinking: false, model: 'qwen3.5:9b', reason: 'test' };
  let trace = newTurnTrace('u1', 'c1', COMPOUND, plan, 1000);
  trace = traceAddModel(trace, { kind: 'loaded', name: 'qwen3.5:9b', detail: 'already resident', ts: 1100 });
  trace = traceAddModel(trace, { kind: 'loaded', name: 'qwen3.5:9b', detail: 'GPU memory share 88%', ts: 1100 });
  trace = traceAddModel(trace, { kind: 'offloaded', name: 'qwen3.5:9b', detail: 'freed VRAM', ts: 1200 });
  trace = traceAddModel(trace, { kind: 'loaded', name: 'Stable Diffusion 1.5', detail: 'drawing', ts: 1200 });
  assert.equal(trace.models.length, 3);
  assert.equal(traceModelCount(trace), 2);
});

test('trace: finished turn carries no live progress line', () => {
  const plan = { kind: 'web', thinking: false, model: 'qwen3.5:9b', reason: 'test' };
  let trace = newTurnTrace('u1', 'c1', 'search', plan, 1000);
  trace = traceSetProgress(trace, 'Checking remaining steps against verified tool results.');
  trace = traceFinish(trace, 'done', undefined, 2000);
  assert.equal(trace.progress, undefined);
});

test('trace: snippet for source+instruction shows the instruction', () => {
  assert.match(questionSnippet(COMPOUND), /^translate the above text into chinese/);
});

test('browser: saved reopen context expires and is not an open session', () => {
  setSavedBrowserTtlMsForTest(60_000);
  rememberSavedBrowserContext('chat-expire', {
    origin: 'https://www.walmart.com', url: 'https://www.walmart.com/',
    channel: 'chrome', savedAt: 1_000,
  });
  assert.equal(browserState('chat-expire', 30_000).mode, 'closed');
  assert.equal(browserSessionOpen('chat-expire'), false);
  // Past the TTL the banner state is gone entirely, not forever.
  assert.equal(browserState('chat-expire', 1_000 + 60_001), null);
});

test('browser: dismiss clears the saved reopen context', () => {
  rememberSavedBrowserContext('chat-dismiss', {
    origin: 'https://www.walmart.com', url: 'https://www.walmart.com/',
    channel: 'chrome',
  });
  assert.equal(browserState('chat-dismiss').mode, 'closed');
  browserControl('chat-dismiss', 'reopen', 'stop');
  assert.equal(browserState('chat-dismiss'), null);
});

const LONG_ARTICLE = (ARTICLE + '\n').repeat(10);
const LONG_COMPOUND = LONG_ARTICLE + 'translate the above text into chinese and draw pictures to describe the story';

test('source artifact: edge instruction separates from long source', () => {
  const split = splitSourceAndInstruction(LONG_COMPOUND);
  assert.match(split.instruction, /^translate the above text/);
  assert.ok(split.sourceText.length >= 1200);
  assert.equal(splitSourceAndInstruction('short text').instruction, '');
});

test('source artifact: stub carries instruction and metadata, not the full text', () => {
  const artifact = bindSourceArtifact('chat-source', LONG_COMPOUND);
  assert.ok(artifact);
  assert.match(artifact.id, /^src-[0-9a-f]{12}$/);
  assert.ok(artifact.chunks.length > 1);
  const stub = sourceStub(artifact);
  assert.match(stub, /translate the above text into chinese/);
  assert.match(stub, /zen_translate_source/);
  assert.ok(stub.length < artifact.sourceText.length);
  assert.equal(bindSourceArtifact('chat-source', 'too short'), undefined);
});

test('source artifact: coverage receipts prove which chunks are done', async () => {
  const artifact = bindSourceArtifact('chat-coverage', LONG_COMPOUND);
  assert.ok(artifact);
  recordChunkReceipt(artifact, 0, true, 'read');
  const coverage = chunkCoverage(artifact, 'read');
  assert.equal(coverage.done, 1);
  assert.equal(coverage.missing.length, artifact.chunks.length - 1);

  const tools = createSourceTools({ model: () => undefined });
  const read = tools.find((t) => t.name === 'zen_source_read');
  const ctx = { projectId: null, permissions: {}, createdFiles: [], browserChat: 'chat-coverage' };
  const result = await read.handler({ chunk_index: 1 }, ctx);
  assert.equal(result.ok, true);
  assert.equal(result.data.coverage.done, 2);
  const bad = await read.handler({ chunk_index: 999 }, ctx);
  assert.equal(bad.ok, false);
});

import {
  extractImagePrompt,
  inspectPuzzle,
  isPromptOnlyAnswer,
  puzzlePieces,
} from '../../dist/main/puzzle-completion.js';

test('puzzle: compound instruction names translation and picture pieces', () => {
  assert.deepEqual(
    puzzlePieces('translate the above text into chinese and draw pictures to describe the story'),
    { translation: true, picture: true },
  );
  assert.deepEqual(puzzlePieces('summarize this article'), { translation: false, picture: false });
});

test('puzzle: prompt-only answer leaves the picture piece missing', () => {
  const answer = [
    'Scene: a reporter interviews the witness.',
    'AI prompt (Prompt): Artistic representation of a UFO event, floating sphere, French 1950s aesthetic.',
    'Suggestion: copy the above English prompt and send it to an AI image tool.',
  ].join('\n');
  assert.equal(isPromptOnlyAnswer(answer), true);
  const inspection = inspectPuzzle({
    instruction: 'translate the above text into chinese and draw pictures to describe the story',
    translationDone: true,
    pictureDone: false,
    answerText: answer,
  });
  assert.deepEqual(inspection.aligned, ['translation']);
  assert.deepEqual(inspection.missing, ['picture']);
  assert.equal(inspection.promptOnly, true);
  assert.match(extractImagePrompt(answer), /^Artistic representation of a UFO event/);
});

test('puzzle: both receipts align every piece', () => {
  const inspection = inspectPuzzle({
    instruction: 'translate the above text into chinese and draw pictures to describe the story',
    translationDone: true,
    pictureDone: true,
    answerText: 'Translation done. Picture attached below.',
  });
  assert.deepEqual(inspection.missing, []);
  assert.equal(inspection.promptOnly, false);
});

test('compound: instruction at the beginning binds the same pieces', () => {
  const compound = compoundTranslateDrawRequest(
    'translate the above text into chinese and draw pictures to describe the story\n' + ARTICLE,
  );
  // Edge instruction first: language still binds from the edge line.
  assert.equal(translationEdges('translate this into chinese and draw pictures\n' + ARTICLE).language, 'Chinese');
  assert.ok(compound);
  assert.equal(compound.language, 'Chinese');
  assert.equal(compound.sourceText, ARTICLE);
});
