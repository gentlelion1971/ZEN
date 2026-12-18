// Unit tests for streaming speech (src/main/speech-stream.ts, v0.2.30):
// sentence splitting for streaming TTS, language detection + automatic
// Piper voice selection, and the live-dictation state machine for interim
// transcription while the microphone is still recording.
// Run: npm run build && npm run test:unit
// All code, comments, log messages and docs in this project are English only.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_TTS_VOICE,
  EN_TTS_VOICE,
  LiveDictation,
  ZH_TTS_VOICE,
  detectSpeechLanguage,
  resolveSpeechVoice,
  splitCompleteSentences,
  splitSpeechSentences,
  takeCompleteSentence,
} from '../../dist/main/speech-stream.js';
import { PIPER_VOICES } from '../../dist/main/setup.js';

test('speech-stream: voice ids match the two voices the Settings picker offers', () => {
  const ids = PIPER_VOICES.map((v) => v.id);
  assert.ok(ids.includes(ZH_TTS_VOICE), 'Chinese voice is a known Piper voice');
  assert.ok(ids.includes(EN_TTS_VOICE), 'English voice is a known Piper voice');
  assert.equal(DEFAULT_TTS_VOICE, ZH_TTS_VOICE);
});

test('detectSpeechLanguage: Chinese, English, mixed majority, and neither', () => {
  assert.equal(detectSpeechLanguage('\u4f60\u597d，\u6211\u662f\u5c0f\u660e。'), 'zh');
  assert.equal(detectSpeechLanguage('Hello, how are you today?'), 'en');
  assert.equal(detectSpeechLanguage('Hello \u4f60\u597d，\u4eca\u5929\u600e\u4e48\u6837？'), 'zh');
  assert.equal(detectSpeechLanguage('\u4f60\u597d hello world, this is a test'), 'en');
  assert.equal(detectSpeechLanguage(''), 'unknown');
  assert.equal(detectSpeechLanguage('12345'), 'unknown');
  assert.equal(detectSpeechLanguage('... !!! ???'), 'unknown');
  assert.equal(detectSpeechLanguage('OK'), 'en');
});

test('detectSpeechLanguage: CJK punctuation counts, and a brand name does not flip a Chinese sentence', () => {
  // The harness caught this one: a Chinese greeting sentence has
  // only 8 Han characters against 9 Latin letters — without the
  // full-width punctuation it was detected as English and read aloud
  // with the English voice.
  assert.equal(detectSpeechLanguage('\u6211\u662f ZEN，\u5f88\u9ad8\u5174\u89c1\u5230\u4f60。'), 'zh');
  assert.equal(detectSpeechLanguage('\u4f60\u597d！'), 'zh');
  assert.equal(detectSpeechLanguage('\u6709\u4ec0\u4e48\u6211\u53ef\u4ee5\u5e2e\u4f60\u7684\u5417？'), 'zh');
  // The reverse: an English sentence that merely quotes a Chinese word
  // stays English.
  assert.equal(detectSpeechLanguage('The word \u4f60\u597d means hello.'), 'en');
  assert.equal(detectSpeechLanguage('Use ZEN to write an email.'), 'en');
});

test('resolveSpeechVoice: the voice follows the reply language', () => {
  assert.equal(resolveSpeechVoice('\u4f60\u597d，\u4eca\u5929\u600e\u4e48\u6837？', 'en_US-lessac-medium'), ZH_TTS_VOICE);
  assert.equal(resolveSpeechVoice('Hello, how are you?', 'zh_CN-huayan-medium'), EN_TTS_VOICE);
  // Mixed replies go to the majority language, per sentence in practice.
  assert.equal(resolveSpeechVoice('Hello \u4f60\u597d，\u4eca\u5929\u600e\u4e48\u6837？', null), ZH_TTS_VOICE);
  assert.equal(resolveSpeechVoice('\u4f60\u597d hello world, this is a test', null), EN_TTS_VOICE);
});

test('resolveSpeechVoice: ambiguous text falls back to the saved Settings voice, then the default', () => {
  assert.equal(resolveSpeechVoice('12345', 'en_US-lessac-medium'), 'en_US-lessac-medium');
  assert.equal(resolveSpeechVoice('12345', 'zh_CN-huayan-medium'), 'zh_CN-huayan-medium');
  assert.equal(resolveSpeechVoice('12345', null), DEFAULT_TTS_VOICE);
  assert.equal(resolveSpeechVoice('12345', 'bogus-voice'), DEFAULT_TTS_VOICE);
  assert.equal(resolveSpeechVoice('', undefined), DEFAULT_TTS_VOICE);
});

test('takeCompleteSentence: English sentences, quotes, and the offset', () => {
  assert.deepEqual(takeCompleteSentence('Hello world. How are you?', 0), {
    sentence: 'Hello world.',
    end: 12,
  });
  assert.deepEqual(takeCompleteSentence('Hello world. How are you?', 12), {
    sentence: 'How are you?',
    end: 25,
  });
  assert.deepEqual(takeCompleteSentence('He said "hi." Then left.', 0), {
    sentence: 'He said "hi."',
    end: 13,
  });
  assert.deepEqual(takeCompleteSentence('What?! Really?', 0), {
    sentence: 'What?!',
    end: 6,
  });
  assert.equal(takeCompleteSentence('Hello world', 0), null);
  assert.equal(takeCompleteSentence('Hello world. No end', 13), null);
});

test('takeCompleteSentence: Chinese sentences and mixed text', () => {
  assert.deepEqual(takeCompleteSentence('\u4f60\u597d。\u6211\u662f\u5c0f\u660e。', 0), { sentence: '\u4f60\u597d。', end: 3 });
  assert.deepEqual(takeCompleteSentence('\u4f60\u597d。\u6211\u662f\u5c0f\u660e。', 3), { sentence: '\u6211\u662f\u5c0f\u660e。', end: 8 });
  assert.deepEqual(takeCompleteSentence('Hello \u4f60\u597d。\u4eca\u5929\u600e\u4e48\u6837？Fine.', 0), {
    sentence: 'Hello \u4f60\u597d。',
    end: 9,
  });
});

test('takeCompleteSentence: abbreviations and decimals do not end a sentence', () => {
  assert.deepEqual(takeCompleteSentence('See Dr. Smith tomorrow. He is fine.', 0), {
    sentence: 'See Dr. Smith tomorrow.',
    end: 23,
  });
  assert.deepEqual(takeCompleteSentence('The value is 1.5. That is all.', 0), {
    sentence: 'The value is 1.5.',
    end: 17,
  });
  assert.deepEqual(takeCompleteSentence('Wait... Really?', 0), { sentence: 'Wait...', end: 7 });
});

test('splitCompleteSentences: complete sentences plus the trailing fragment', () => {
  assert.deepEqual(splitCompleteSentences('One. Two. Three'), {
    complete: ['One.', 'Two.'],
    rest: 'Three',
  });
  assert.deepEqual(splitCompleteSentences('\u4f60\u597d。\u6211\u662f\u5c0f\u660e'), {
    complete: ['\u4f60\u597d。'],
    rest: '\u6211\u662f\u5c0f\u660e',
  });
  assert.deepEqual(splitCompleteSentences(''), { complete: [], rest: '' });
  assert.deepEqual(splitCompleteSentences('No punctuation here'), { complete: [], rest: 'No punctuation here' });
});

test('splitSpeechSentences: a finished text speaks every sentence, then the fragment', () => {
  assert.deepEqual(splitSpeechSentences('One. Two. Three'), ['One.', 'Two.', 'Three']);
  assert.deepEqual(splitSpeechSentences('Hello world.'), ['Hello world.']);
  assert.deepEqual(splitSpeechSentences('\u4f60\u597d。\u6211\u662f\u5c0f\u660e。\u5f88\u9ad8\u5174\u89c1\u5230\u4f60'), [
    '\u4f60\u597d。',
    '\u6211\u662f\u5c0f\u660e。',
    '\u5f88\u9ad8\u5174\u89c1\u5230\u4f60',
  ]);
  assert.deepEqual(splitSpeechSentences('  '), []);
});

test('LiveDictation: interim words replace each other, final replaces interim', () => {
  const d = new LiveDictation('');
  assert.equal(d.text, '');
  assert.equal(d.applyInterim('Hello', 1), true);
  assert.equal(d.text, 'Hello');
  assert.equal(d.applyInterim('Hello ZEN', 2), true);
  assert.equal(d.text, 'Hello ZEN');
  d.applyFinal('Hello ZEN, this is a voice test');
  assert.equal(d.text, 'Hello ZEN, this is a voice test');
  assert.equal(d.finished, true);
});

test('LiveDictation: a stale interim round never jumps the text backwards', () => {
  const d = new LiveDictation('');
  assert.equal(d.applyInterim('Hello ZEN', 2), true);
  assert.equal(d.applyInterim('Hello', 1), false);
  assert.equal(d.text, 'Hello ZEN');
  assert.equal(d.applyInterim('Hello ZEN', 2), false);
  assert.equal(d.text, 'Hello ZEN');
});

test('LiveDictation: base text is kept, empty rounds change nothing', () => {
  const d = new LiveDictation('Remind me to');
  assert.equal(d.text, 'Remind me to');
  assert.equal(d.applyInterim('', 1), false);
  assert.equal(d.text, 'Remind me to');
  assert.equal(d.applyInterim('call mom', 2), true);
  assert.equal(d.text, 'Remind me to call mom');
  // An empty final transcription keeps the interim words (better than
  // nothing); the caller still reports it when there was no interim.
  d.applyFinal('');
  assert.equal(d.text, 'Remind me to call mom');
  assert.equal(d.finished, true);
  assert.equal(d.applyInterim('call dad', 3), false);
});

test('LiveDictation: no interim text and an empty final leaves the base', () => {
  const d = new LiveDictation('typed already');
  d.applyFinal('');
  assert.equal(d.text, 'typed already');
  assert.equal(d.finished, true);
});
