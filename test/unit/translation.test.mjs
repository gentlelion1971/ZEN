// Unit tests for the long-text translation fix (v0.2.37):
// detect + split + join + chunked runner (src/main/translation.ts),
// the 8192 context window + history trimming (src/main/ollama.ts),
// the most-recent-first message list (src/main/store.ts), and the
// translate routing (src/main/orchestrator.ts).
// Run: npm run build && npm run test:unit
// All code, comments, log messages and docs in this project are English only.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  detectTranslationRequest,
  joinTranslatedChunks,
  splitTextIntoChunks,
  translateTextChunked,
  translationChunkPrompt,
  MAX_TRANSLATION_CHUNK_TOKENS,
} from '../../dist/main/translation.js';
import {
  DEFAULT_NUM_CTX,
  estimateTokens,
  ollamaChatStream,
  trimHistoryForContext,
} from '../../dist/main/ollama.js';
import { addMessage, createChat, initDb, listMessages } from '../../dist/main/store.js';
import { routeChatTurn } from '../../dist/main/orchestrator.js';
import { superviseTurn } from '../../dist/main/supervisor.js';

/** A ~3,200-word English text: the exact reported case shape — long
 *  prose plus "translate into Chinese". Built from one paragraph
 *  repeated with a part number, so the test stays readable. */
function longEnglishText(words = 3200) {
  const paragraph =
    'The history of the steam engine stretches back to the first century, when Hero of Alexandria described a simple turbine. ' +
    'It took almost seventeen hundred years before Thomas Newcomen built a practical engine to pump water out of mines, and another ' +
    'fifty before James Watt made it efficient enough to power factories, mills, and locomotives. The engine changed where people ' +
    'lived and how they worked: goods that once took weeks to move by horse and cart could now cross a country in a day, and towns ' +
    'grew up around coalfields and railway junctions. The social cost was real too — long hours, smoke, and crowded housing — and the ' +
    'debate about that cost is still with us whenever a new technology arrives. What the steam age teaches is not that machines are ' +
    'good or bad, but that every powerful tool remakes the world around it, and the remaking is something people have to choose, not merely accept.';
  const wordsPerParagraph = paragraph.split(/\s+/).length;
  const parts = [];
  let count = 0;
  let n = 1;
  while (count < words) {
    parts.push(`Part ${n}. ${paragraph}`);
    count += wordsPerParagraph;
    n += 1;
  }
  return parts.join('\n\n');
}

const MAIN_PERMS = {
  allowedFolders: [],
  canSendEmail: true,
  allowedEmailAccounts: ['*'],
  canBrowseWeb: true,
  canRunBrowser: true,
  canWriteFiles: true,
  canRunCommands: false,
};

test('detectTranslationRequest: the exact reported case — long text + "translate into Chinese"', () => {
  const text = `Translate the following text into Chinese:\n\n${longEnglishText()}`;
  const req = detectTranslationRequest(text);
  assert.ok(req);
  assert.equal(req.targetLanguage, 'Chinese');
  assert.ok(req.sourceText.startsWith('Part 1.'));
  assert.ok(!/translate into chinese/i.test(req.sourceText));
  assert.equal(req.needsChunking, true);
});

test('detectTranslationRequest: instruction last, and "translate the above"', () => {
  const body = longEnglishText(1500);
  const last = detectTranslationRequest(`${body}\n\nPlease translate into Chinese`);
  assert.ok(last);
  assert.equal(last.targetLanguage, 'Chinese');
  assert.ok(last.sourceText.startsWith('Part 1.'));
  assert.equal(last.needsChunking, true);
  const above = detectTranslationRequest(`${body}\n\nPlease translate the above into Chinese`);
  assert.ok(above);
  assert.equal(above.targetLanguage, 'Chinese');
  assert.equal(above.needsChunking, true);
});

test('detectTranslationRequest: inline "Translate into Chinese: <short text>" stays on the normal path', () => {
  const req = detectTranslationRequest('Translate into Chinese: Good morning, how are you today?');
  assert.ok(req);
  assert.equal(req.targetLanguage, 'Chinese');
  assert.equal(req.sourceText, 'Good morning, how are you today?');
  assert.equal(req.needsChunking, false);
});

test('detectTranslationRequest: Chinese instruction (translate into English)', () => {
  const req = detectTranslationRequest(`\u628a\u4e0b\u9762\u8fd9\u6bb5\u6587\u5b57\u7ffb\u8bd1\u6210\u82f1\u6587：\n\n\u8fd9\u662f\u4e00\u4e2a\u5f88\u957f\u7684\u4e2d\u6587\u6bb5\u843d，\u9700\u8981\u7ffb\u8bd1\u6210\u82f1\u6587。`);
  assert.ok(req);
  assert.equal(req.targetLanguage, 'English');
  assert.ok(req.sourceText.includes('\u8fd9\u662f\u4e00\u4e2a\u5f88\u957f\u7684\u4e2d\u6587\u6bb5\u843d'));
});

test('detectTranslationRequest: not a request — a question about translating, code, or plain chat', () => {
  assert.equal(detectTranslationRequest('How do I translate this document into Chinese?'), null);
  assert.equal(detectTranslationRequest('translate this code into Python'), null);
  assert.equal(detectTranslationRequest('What is the capital of France?'), null);
  assert.equal(detectTranslationRequest('Translate into Chinese'), null);
  assert.equal(detectTranslationRequest('draw a conclusion from this data'), null);
});

test('splitTextIntoChunks: a 3,000+ word text splits into fitting chunks, never mid-sentence', () => {
  const text = longEnglishText(3200);
  const chunks = splitTextIntoChunks(text);
  assert.ok(chunks.length >= 4, `expected several chunks, got ${chunks.length}`);
  for (const chunk of chunks) {
    assert.ok(estimateTokens(chunk.text) <= MAX_TRANSLATION_CHUNK_TOKENS, `chunk over budget: ${estimateTokens(chunk.text)} tokens`);
    // Never cut mid-sentence: every chunk ends with sentence punctuation.
    assert.match(chunk.text, /[.!?。！？]["')\]]?$/);
  }
  // Nothing lost: joining the chunk texts reproduces the source.
  const rejoined = joinTranslatedChunks(chunks);
  assert.equal(rejoined.replace(/\s+/g, ' '), text.replace(/\s+/g, ' '));
});

test('splitTextIntoChunks: paragraph breaks survive, short text is one chunk, empty is none', () => {
  const two = 'First paragraph, one sentence here.\n\nSecond paragraph, another sentence here.';
  const chunks = splitTextIntoChunks(two);
  assert.equal(chunks.length, 1);
  assert.equal(chunks[0].breakAfter, 'sentence');
  const long = 'A fairly long sentence with several words in it.\n\nA second paragraph, also fairly long, with its own words here.';
  const split = splitTextIntoChunks(long, 20);
  assert.equal(split.length, 2);
  assert.equal(split[0].breakAfter, 'paragraph');
  assert.equal(split[1].breakAfter, 'sentence');
  assert.deepEqual(splitTextIntoChunks(''), []);
  assert.deepEqual(splitTextIntoChunks('   '), []);
  const joined = joinTranslatedChunks([
    { text: '\u7b2c\u4e00\u6bb5。', breakAfter: 'paragraph' },
    { text: '\u7b2c\u4e8c\u6bb5。', breakAfter: 'sentence' },
  ]);
  assert.equal(joined, '\u7b2c\u4e00\u6bb5。\n\n\u7b2c\u4e8c\u6bb5。');
});

test('splitTextIntoChunks: a single over-long sentence cuts at word boundaries, never mid-word', () => {
  const sentence = `The word ${'supercalifragilisticexpialidocious '.repeat(60)}ends here.`;
  const chunks = splitTextIntoChunks(sentence, 100);
  assert.ok(chunks.length >= 2);
  for (const chunk of chunks) {
    assert.ok(estimateTokens(chunk.text) <= 100);
  }
  assert.equal(chunks.map((c) => c.text).join(' ').replace(/\s+/g, ' '), sentence.replace(/\s+/g, ' '));
});

test('estimateTokens: English ~1 token per 4 chars, Chinese ~1 per char', () => {
  assert.equal(estimateTokens('a'.repeat(400)), 100);
  assert.equal(estimateTokens('\u4f60'.repeat(100)), 100);
  assert.ok(estimateTokens('Hello world, this is a test.') <= 10);
  assert.equal(estimateTokens(''), 0);
});

test('translationChunkPrompt: translate ONLY, target language only, no analysis', () => {
  const prompt = translationChunkPrompt('Chinese');
  assert.match(prompt, /Translate the following text into Chinese/);
  assert.match(prompt, /Output ONLY the translation/);
  assert.match(prompt, /no introduction, no explanation, no analysis/);
});

test('translateTextChunked: per-chunk calls with the tight prompt, joined in order, streamed live', async () => {
  const calls = [];
  const streamed = [];
  const fakeChat = async (messages) => {
    calls.push({ system: messages[0].content, user: messages[1].content });
    // Fake translation: wrap the chunk so the test can tell chunks apart.
    return `[ZH] ${messages[1].content.slice(0, 12)}…`;
  };
  const text = longEnglishText(3200);
  const progress = [];
  const result = await translateTextChunked({
    model: 'qwen3:14b',
    text,
    targetLanguage: 'Chinese',
    chat: fakeChat,
    onProgress: (done, total) => progress.push([done, total]),
    onChunk: (piece, index, total, separatorBefore) => streamed.push(separatorBefore + piece),
  });
  assert.ok(calls.length >= 4, `expected several chunk calls, got ${calls.length}`);
  for (const call of calls) {
    assert.match(call.system, /Output ONLY the translation in Chinese/);
    assert.match(call.system, /no introduction, no explanation, no analysis/);
    assert.equal(call.tools, undefined);
  }
  assert.equal(result.chunks, calls.length);
  assert.equal(progress.length, calls.length);
  assert.deepEqual(progress[progress.length - 1], [calls.length, calls.length]);
  // The streamed pieces concatenate to exactly the returned translation.
  assert.equal(streamed.join(''), result.translation);
  // Every chunk appears in order in the final answer.
  assert.ok(result.translation.startsWith('[ZH] Part 1. The'));
});

test('translateTextChunked retries the same empty part once and emits it only once', async () => {
  const requests = [];
  const emitted = [];
  const result = await translateTextChunked({
    model: 'mock', text: longEnglishText(2500), targetLanguage: 'Chinese',
    chat: async messages => {
      requests.push(messages[1].content);
      return requests.length === 2 ? '   ' : '\u7ffb\u8bd1\u597d\u7684\u90e8\u5206。';
    },
    onChunk: (_, index) => emitted.push(index),
  });
  assert.ok(result.chunks > 1);
  assert.equal(requests.length, result.chunks + 1);
  assert.equal(requests[1], requests[2]);
  assert.deepEqual(emitted, Array.from({ length: result.chunks }, (_, i) => i));
});

test('translateTextChunked reports the failed part after two empty replies', async () => {
  let calls = 0;
  await assert.rejects(
    translateTextChunked({
      model: 'mock', text: longEnglishText(2500), targetLanguage: 'Chinese',
      chat: async () => ++calls === 1 ? '\u7ffb\u8bd1\u597d\u7684\u90e8\u5206。' : '   ',
    }),
    /part 2 of .*Empty translation/,
  );
  assert.equal(calls, 3);
});

test('translateTextChunked discards a reply received after cancellation', async () => {
  const controller = new AbortController();
  const reason = new Error('Stopped');
  await assert.rejects(translateTextChunked({
    model: 'mock', text: 'Hello', targetLanguage: 'Chinese', signal: controller.signal,
    chat: async () => { controller.abort(reason); return '\u4f60\u597d'; },
    onChunk: () => assert.fail('published a cancelled reply'),
  }), error => error === reason);
});

test('ollamaChatStream sends num_ctx 8192 (v0.2.37) — the old code sent no options at all', async () => {
  assert.equal(DEFAULT_NUM_CTX, 8192);
  const seen = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    seen.push(JSON.parse(String(init?.body ?? '{}')));
    let sent = false;
    return {
      ok: true,
      body: {
        getReader: () => ({
          read: async () => {
            if (sent) return { done: true, value: undefined };
            sent = true;
            return { done: false, value: new TextEncoder().encode('{"message":{"content":"hi"}}\n') };
          },
        }),
      },
    };
  };
  try {
    const out = await ollamaChatStream({ model: 'qwen3:14b', messages: [{ role: 'user', content: 'hi' }] });
    assert.equal(out.content, 'hi');
    assert.equal(seen.length, 1);
    assert.deepEqual(seen[0].options, { num_ctx: 8192 });
    assert.equal(seen[0].stream, true);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('trimHistoryForContext: keeps the system prompt + the current message, drops the oldest first', () => {
  const system = { role: 'system', content: 'You are ZEN.' };
  const mk = (n) => ({ role: n % 2 === 0 ? 'user' : 'assistant', content: `message ${n} `.repeat(200) });
  const messages = [system, ...Array.from({ length: 20 }, (_, i) => mk(i))];
  const trimmed = trimHistoryForContext(messages, { numCtx: 8192, replyReserveTokens: 1500 });
  assert.equal(trimmed[0], system);
  // The last message (the current user message) is always kept.
  assert.equal(trimmed[trimmed.length - 1], messages[messages.length - 1]);
  // The total fits the budget.
  const total = trimmed.reduce((n, m) => n + estimateTokens(m.content), 0);
  assert.ok(total <= 8192 - 1500, `trimmed total ${total} exceeds the budget`);
  // The oldest history is gone, the newest kept.
  assert.ok(!trimmed.includes(messages[1]));
  assert.ok(trimmed.includes(messages[messages.length - 2]));
  // A tiny history passes through untouched.
  const small = [system, { role: 'user', content: 'hi' }];
  assert.deepEqual(trimHistoryForContext(small), small);
});

test('store.listMessages returns the MOST RECENT messages, in order (v0.2.37)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zen-translation-test-'));
  const db = initDb(dir);
  const chat = createChat('long chat', null);
  for (let i = 0; i < 65; i++) addMessage(chat.id, i % 2 === 0 ? 'user' : 'assistant', `msg-${i}`);
  // Distinct timestamps, so the order is deterministic.
  db.prepare('UPDATE messages SET created_at = ? WHERE content = ?').run('2026-01-01T00:00:00.000Z', 'msg-0');
  for (let i = 1; i < 65; i++) {
    db.prepare('UPDATE messages SET created_at = ? WHERE content = ?').run(`2026-01-01T00:00:${String(i).padStart(2, '0')}.000Z`, `msg-${i}`);
  }
  const listed = listMessages(chat.id, 60);
  assert.equal(listed.length, 60);
  assert.equal(listed[0].content, 'msg-5');
  assert.equal(listed[59].content, 'msg-64');
  for (let i = 1; i < listed.length; i++) {
    assert.ok(Number(listed[i].content.slice(4)) > Number(listed[i - 1].content.slice(4)));
  }
  db.close();
});

test('routeChatTurn: long translation routes to translate + chunked; short stays on the normal path', () => {
  const long = routeChatTurn({ text: `Translate the following text into Chinese:\n\n${longEnglishText()}` });
  assert.equal(long.kind, 'translate');
  assert.equal(long.thinking, false);
  assert.equal(long.remote, false);
  assert.ok(long.translationRequest);
  assert.equal(long.translationRequest.targetLanguage, 'Chinese');
  assert.equal(long.translationRequest.needsChunking, true);
  assert.match(long.steps.join(' '), /split the text into parts/);
  const short = routeChatTurn({ text: 'Translate into Chinese: Good morning, how are you today?' });
  assert.equal(short.kind, 'translate');
  assert.ok(short.translationRequest);
  assert.equal(short.translationRequest.needsChunking, false);
  const question = routeChatTurn({ text: 'How do I translate this document into Chinese?' });
  assert.equal(question.kind, 'chat');
  const plain = routeChatTurn({ text: 'What is the capital of France?' });
  assert.equal(plain.kind, 'chat');
});

test('supervisor: a translate turn needs no tool — rule 4 never fires on a translation', () => {
  const decision = superviseTurn({
    planKind: 'translate',
    requestText: 'Translate the following text into Chinese:\n\nSome long English text here.',
    toolsUsed: ['translate_chunk (1/4)', 'translate_chunk (2/4)'],
    createdFiles: [],
    answerText: '\u4e00\u4e9b\u5f88\u957f\u7684\u4e2d\u6587\u7ffb\u8bd1\u6587\u672c。',
  });
  assert.deepEqual(decision.violations, []);
});

test('translation suffix and previous source correction', () => {
  const source = 'A long English article about an unusual event.';
  assert.match(detectTranslationRequest(source + ' please translate the above text into Chinese. Please always use Chinese to reply me in this channel.').sourceText, /unusual event/);
  assert.equal(detectTranslationRequest('I mean translate the previous text into Chinese', source).sourceText, source);
});
