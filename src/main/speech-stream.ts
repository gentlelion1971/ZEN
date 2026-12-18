// Streaming speech helpers (v0.2.30): sentence splitting for streaming
// TTS, language detection for automatic Piper voice selection, and the
// live-dictation state machine for interim transcription while the
// microphone is still recording.
//
// Framework-free and dependency-free (no Electron, no store) so the
// renderer can import it directly and the unit tests can drive it.
// All code, comments, log messages and docs in this project are English only.

/** Piper voice for Chinese replies. Keep in sync with PIPER_VOICES in setup.ts. */
export const ZH_TTS_VOICE = 'zh_CN-huayan-medium';
/** Piper voice for English replies. Keep in sync with PIPER_VOICES in setup.ts. */
export const EN_TTS_VOICE = 'en_US-lessac-medium';
/** Fallback voice when the reply language cannot be told (numbers and
 *  punctuation only): the Chinese default, as in setup.ts. */
export const DEFAULT_TTS_VOICE = ZH_TTS_VOICE;

export type SpeechLanguage = 'zh' | 'en' | 'unknown';

/** Detect the language of a text by counting scripts: CJK characters
 *  (Chinese) vs Latin letters (English). Mixed text goes to the majority;
 *  text with neither (numbers, punctuation, emoji) is 'unknown'. CJK
 *  punctuation and full-width forms (，。！？：；、) count as Chinese too
 *  — without them a Chinese greeting sentence counts only 8 Han
 *  characters against 9 Latin letters and flips to English. A Han
 *  character also counts double: one character carries about a word of
 *  meaning, while a Latin letter is a fraction of one, so an English
 *  brand name inside a Chinese sentence must not outweigh the Chinese. */
export function detectSpeechLanguage(text: string): SpeechLanguage {
  let cjk = 0;
  let latin = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (
      (code >= 0x4e00 && code <= 0x9fff) || // CJK Unified Ideographs
      (code >= 0x3400 && code <= 0x4dbf) || // CJK Extension A
      (code >= 0xf900 && code <= 0xfaff) || // CJK Compatibility Ideographs
      (code >= 0x3000 && code <= 0x303f) || // CJK symbols and punctuation (、。！？)
      (code >= 0xff00 && code <= 0xffef) // Full-width forms (，。！？：；）
    ) {
      cjk++;
    } else if ((code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a)) {
      latin++;
    }
  }
  if (cjk === 0 && latin === 0) return 'unknown';
  return cjk * 2 >= latin ? 'zh' : 'en';
}

/** Pick the Piper voice for a reply: the voice that matches the reply's
 *  language, so English is never read aloud with Chinese pronunciation
 *  (or the reverse). When the language cannot be told, the saved Settings
 *  voice wins (or the Chinese default when that is unknown too). The
 *  Settings choice is therefore the voice for ambiguous text, not an
 *  override for a clearly Chinese or English reply — a voice reading the
 *  wrong language is unintelligible either way. Pure function,
 *  unit-tested. */
export function resolveSpeechVoice(text: string, storedVoice: string | null | undefined): string {
  const lang = detectSpeechLanguage(text);
  if (lang === 'zh') return ZH_TTS_VOICE;
  if (lang === 'en') return EN_TTS_VOICE;
  if (storedVoice === ZH_TTS_VOICE || storedVoice === EN_TTS_VOICE) return storedVoice;
  return DEFAULT_TTS_VOICE;
}

/** Words that end in a period but do not end a sentence, so "Dr. Smith"
 *  and "about 3.30 p.m." are not split mid-phrase. Only the everyday
 *  ones — anything else falls back to splitting, which is the safer
 *  error for speech (a short pause beats a swallowed sentence). */
const SENTENCE_ABBREVIATIONS = new Set([
  'mr',
  'mrs',
  'ms',
  'dr',
  'st',
  'vs',
  'etc',
  'e.g',
  'i.e',
  'jr',
  'sr',
  'no',
  'fig',
  'approx',
  'u.s',
  'u.k',
  'a.m',
  'p.m',
]);

/** Find the first complete sentence in `buffer` at or after `from`.
 *  A sentence ends at a sentence-ending mark (. ! ? 。 ！ ？, runs of
 *  them count as one end) plus any closing quotes/brackets. A CJK end
 *  (。 ！ ？) ends the sentence at once — Chinese has no spaces between
 *  sentences; a Latin end (. ! ?) needs whitespace (or the end of the
 *  text) after it, so "1.5" and "word.Word" are not sentence ends.
 *  Returns the sentence (punctuation attached, trimmed) and the offset
 *  just past it, or null when no complete sentence exists yet — the
 *  caller keeps the fragment for the next round. Pure function,
 *  unit-tested. */
export function takeCompleteSentence(
  buffer: string,
  from: number,
): { sentence: string; end: number } | null {
  const text = buffer.slice(from);
  const re = /([.!?。！？]+)(["'”’）\]}]*)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const punct = m[1];
    const punctStart = m.index;
    const isCjkEnd = ![...punct].some((ch) => ch === '.' || ch === '!' || ch === '?');
    if (punct.includes('.')) {
      // Abbreviation: the word right before the period is a known
      // abbreviation ("Dr. Smith") — not a sentence end.
      const before = text.slice(0, punctStart);
      const wordMatch = before.match(/([A-Za-z.]+)$/);
      if (wordMatch && SENTENCE_ABBREVIATIONS.has(wordMatch[1].toLowerCase())) continue;
      // Decimal: a digit on both sides of the period ("1.5") — not an end.
      const afterIdx = punctStart + punct.length;
      if (/\d/.test(before.slice(-1)) && /\d/.test(text[afterIdx] ?? '')) continue;
    }
    const end = punctStart + punct.length + m[2].length;
    if (!isCjkEnd) {
      const next = text[end];
      if (next !== undefined && !/\s/.test(next)) continue;
    }
    const sentence = text.slice(0, end).trim();
    if (!sentence) continue;
    return { sentence, end: from + end };
  }
  return null;
}

/** Split text into its complete sentences plus the trailing fragment
 *  (text after the last sentence end, if any). The fragment is returned
 *  separately so a streaming caller can hold it back until it grows into
 *  a sentence, while a finished-answer caller can speak it as the last
 *  chunk. Pure function, unit-tested. */
export function splitCompleteSentences(text: string): { complete: string[]; rest: string } {
  const complete: string[] = [];
  let from = 0;
  for (;;) {
    const next = takeCompleteSentence(text, from);
    if (!next) break;
    complete.push(next.sentence);
    from = next.end;
  }
  return { complete, rest: text.slice(from).trim() };
}

/** Split a finished text into speakable chunks: every complete sentence,
 *  then the trailing fragment as the last chunk when there is one. Pure
 *  function, unit-tested. */
export function splitSpeechSentences(text: string): string[] {
  const { complete, rest } = splitCompleteSentences(text);
  if (rest) complete.push(rest);
  return complete;
}

/** Live mic dictation (v0.2.30): words stream into the composer WHILE
 *  recording, from interim transcriptions of the audio so far. The final
 *  transcription on stop replaces the interim text. Stale interim
 *  results (an earlier round landing after a newer one) are ignored by
 *  sequence number, so the composer never jumps backwards; an empty
 *  interim round changes nothing; an empty final transcription keeps the
 *  interim text (better than nothing — the caller still reports it
 *  when there was no interim text at all). Pure state machine,
 *  unit-tested. */
export class LiveDictation {
  private base: string;
  private interim = '';
  private seq = 0;
  private done = false;

  constructor(baseText: string) {
    this.base = baseText;
  }

  /** Current composer text: the base text plus the interim (or final) text. */
  get text(): string {
    if (!this.interim) return this.base;
    return this.base ? `${this.base} ${this.interim}` : this.interim;
  }

  /** True once the final transcription has been applied. */
  get finished(): boolean {
    return this.done;
  }

  /** Apply one interim transcription. Returns true when it changed the
   *  composer text. */
  applyInterim(text: string, seq: number): boolean {
    if (this.done || seq < this.seq) return false;
    this.seq = seq;
    const clean = text.trim();
    if (!clean || clean === this.interim) return false;
    this.interim = clean;
    return true;
  }

  /** Apply the final transcription from the stopped recording. */
  applyFinal(text: string): void {
    this.done = true;
    const clean = text.trim();
    if (clean) this.interim = clean;
  }
}
