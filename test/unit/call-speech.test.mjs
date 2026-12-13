// Unit tests for Call-mode speech text (src/main/call-speech.ts): an
// assistant answer must turn into something natural to hear read aloud —
// Markdown, LaTeX, URLs and code go, the words stay — and long answers
// are cut at a sentence boundary.
// Run: npm run build && npm run test:unit
// All code, comments, log messages and docs in this project are English only.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CALL_SPEECH_MAX_CHARS,
  cleanSpeechText,
  prepareSpeechText,
  speakMath,
  truncateSpeechText,
} from '../../dist/main/call-speech.js';

test('call-speech: Markdown emphasis, headings and lists become plain words', () => {
  assert.equal(cleanSpeechText('# Title\n\nSome **bold** and *italic* text.'), 'Title Some bold and italic text.');
  assert.equal(cleanSpeechText('- one\n- two\n1. three'), 'one two three');
  assert.equal(cleanSpeechText('> quoted words'), 'quoted words');
});

test('call-speech: links keep their text, bare URLs go', () => {
  assert.equal(
    cleanSpeechText('See [the docs](https://example.com/a) or https://example.com/b for details.'),
    'See the docs or for details.',
  );
  assert.equal(cleanSpeechText('![a cat](https://example.com/cat.png) sat there.'), 'a cat sat there.');
});

test('call-speech: fenced code is replaced, inline code keeps its words', () => {
  assert.equal(
    cleanSpeechText('Run `npm test` first:\n```js\nconst x = 1;\n```\nThen check the result.'),
    'Run npm test first: Code shown on screen. Then check the result.',
  );
});

test('call-speech: tables flatten to comma lists, separator rows go', () => {
  assert.equal(
    cleanSpeechText('| Name | Price |\n| --- | --- |\n| Apple | $2 |\n| 2026-11-29 | $3 |'),
    'Name, Price Apple, $2 2026-11-29, $3',
  );
});

test('call-speech: math becomes speakable words', () => {
  assert.equal(speakMath('\\frac{-1 + i\\sqrt{3}}{2}'), '-1 plus i square root of 3 over 2');
  assert.equal(cleanSpeechText('The roots are $\\omega = \\frac{-1 + i\\sqrt{3}}{2}$.'), 'The roots are omega equals -1 plus i square root of 3 over 2.');
  assert.equal(cleanSpeechText('$$x^2 = 1$$ and $\\pi \\approx 3.14$.'), 'x to the power 2 equals 1 and pi approximately 3.14.');
});

test('call-speech: HTML tags and entities are stripped', () => {
  assert.equal(cleanSpeechText('Fish &amp; chips <b>today</b>.'), 'Fish & chips today.');
});

test('call-speech: truncate cuts at a sentence boundary, not mid-sentence', () => {
  const text = 'First sentence here. Second sentence here. Third sentence here.';
  const cut = truncateSpeechText(text, 30);
  assert.equal(cut.truncated, true);
  assert.equal(cut.text, 'First sentence here.');
  assert.equal(truncateSpeechText('Short text.', 500).truncated, false);
  assert.equal(truncateSpeechText('Short text.', 500).text, 'Short text.');
});

test('call-speech: truncate falls back to a word boundary when no sentence fits', () => {
  const cut = truncateSpeechText('one two three four five six seven eight', 20);
  assert.equal(cut.truncated, true);
  assert.ok(cut.text.length <= 20);
  assert.ok(!cut.text.endsWith(' '));
});

test('call-speech: prepareSpeechText cleans and caps, and reports an empty answer', () => {
  const prepared = prepareSpeechText('The **cube roots** of $x^3 = 1$ are $1$, $\\omega$ and $\\omega^2$.');
  assert.equal(prepared.empty, false);
  assert.equal(prepared.truncated, false);
  assert.equal(prepared.text, 'The cube roots of x to the power 3 equals 1 are 1, omega and omega to the power 2.');
  const long = prepareSpeechText(`${'Word '.repeat(200)}end.`);
  assert.equal(long.truncated, true);
  assert.ok(long.text.length <= CALL_SPEECH_MAX_CHARS);
  assert.equal(prepareSpeechText('```js\nconst x = 1;\n```').empty, false);
  assert.equal(prepareSpeechText('```js\nconst x = 1;\n```').text, 'Code shown on screen.');
  assert.equal(prepareSpeechText('   \n\n  ').empty, true);
});
