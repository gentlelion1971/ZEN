// Deterministic long-text translation (v0.2.37): the main process
// translates a long text in parts instead of trusting one model call
// with the whole text.
//
// Why: the user sent a long English text with "translate into
// Chinese" and got English analysis instead of a translation, while
// short texts translated fine (2026-12-01). The cause was the context
// window: ollamaChatStream sent NO `options` at all, so Ollama used
// its 2048-token default, and the system prompt + the full chat
// history + the long text overflowed it — the model silently lost the
// instruction (and part of the text) and drifted into analysis. The
// user's own proposal — split the text into chunks the model can
// handle, translate each, join the translations — is built here, and
// the window + history fixes in ollama.ts / agent.ts make the same
// overflow impossible for ordinary long turns too.
//
// Design:
// - detectTranslationRequest: a translate request names a target
//   language ("translate ... into Chinese", or the same instruction in Chinese) and
//   carries the text to translate. Short texts are detected too but
//   marked needsChunking=false — they keep the normal chat path,
//   which worked before; only a text too long for one call takes the
//   deterministic path. A question ABOUT translating ("How do I
//   translate this into Chinese?") is not a request.
// - splitTextIntoChunks: split on paragraph boundaries first, then
//   sentences, then words as a last resort — never mid-sentence, never
//   mid-word. Each chunk fits MAX_TRANSLATION_CHUNK_TOKENS, so the
//   per-chunk call (tiny prompt + one chunk + the reply) always fits
//   the context window with room to spare.
// - translateTextChunked: one tight model call per chunk — the
//   translate-only instruction rides on EVERY chunk, so no chunk can
//   drift into analysis — then join the translations deterministically
//   in the main process and show ONE answer. No tools, no history, no
//   thinking pass: a translation turn needs none of those.
// - The output is a faithful translation, so NO sanitizer runs on it:
//   a sentence filter would delete translated sentences that merely
//   mention a tool word (e.g. a text about cron jobs).
// All code, comments, log messages and docs in this project are English only.

import { estimateTokens, ollamaChatStream, type OllamaMessage } from './ollama.js';

/** A source-text chunk fits comfortably in one model call with the
 *  tiny translate-only prompt: ~60 prompt tokens + at most this many
 *  source tokens + a reply of similar size stays far below the 8192
 *  context window, even for Chinese source text (about 1 token/char). */
export const MAX_TRANSLATION_CHUNK_TOKENS = 600;

/** A translation request the main process can serve. */
export interface TranslationRequest {
  /** Canonical target language, e.g. "Chinese". */
  targetLanguage: string;
  /** The text to translate, with the instruction removed. */
  sourceText: string;
  /** True when the source text is too long for one model call — the
   *  deterministic chunked path runs. False for short texts, which
   *  keep the normal chat path (they translated fine before). */
  needsChunking: boolean;
}

/** One source-text chunk. `breakAfter` says how the chunk was cut
 *  from the text, so the translations join back the same way: a
 *  paragraph break rejoins with a blank line, a sentence break with
 *  a single space. */
export interface TextChunk {
  text: string;
  breakAfter: 'paragraph' | 'sentence';
}

/** Target languages the detector names (English + Chinese names). */
const TARGET_LANGUAGES: Array<{ label: string; pattern: RegExp }> = [
  { label: 'Chinese', pattern: /chinese|mandarin|\u4e2d\u6587|\u6c49\u8bed|\u6f22\u8a9e|\u7b80\u4f53\u4e2d\u6587|\u7e41\u4f53\u4e2d\u6587|\u7e41\u9ad4\u4e2d\u6587|\u7c21\u9ad4\u4e2d\u6587/i },
  { label: 'English', pattern: /english|\u82f1\u6587|\u82f1\u8bed|\u82f1\u8a9e/i },
  { label: 'French', pattern: /french|\u6cd5\u8bed/i },
  { label: 'German', pattern: /german|\u5fb7\u8bed/i },
  { label: 'Japanese', pattern: /japanese|\u65e5\u8bed|\u65e5\u6587/i },
  { label: 'Spanish', pattern: /spanish|\u897f\u73ed\u7259\u8bed/i },
  { label: 'Korean', pattern: /korean|\u97e9\u8bed/i },
  { label: 'Russian', pattern: /russian|\u4fc4\u8bed/i },
  { label: 'Portuguese', pattern: /portuguese|\u8461\u8404\u7259\u8bed/i },
  { label: 'Italian', pattern: /italian|\u610f\u5927\u5229\u8bed/i },
  { label: 'Dutch', pattern: /dutch|\u8377\u5170\u8bed/i },
  { label: 'Arabic', pattern: /arabic|\u963f\u62c9\u4f2f\u8bed/i },
];

// A reply to an outstanding language question must contain only the value.
export function targetLanguageValue(value:string):string|undefined{
  return TARGET_LANGUAGES.find(({pattern})=>new RegExp('^(?:'+pattern.source+')$','iu').test(value.trim()))?.label;
}

// Parameter extraction only after the model selects translation. Never
// scan the article or chat history for language names. Both message edges
// are checked independently: an instruction after a long article binds the
// same target as one before it, and a colon inside the article's first
// line must not suppress the trailing instruction (2026-12-16 regression).
export function translationArguments(request:string):{language?:string;instruction?:string}{
  const binding=translationEdges(request);
  return binding.conflict?{}:binding;
}

export function translationEdges(request:string):{language?:string;instruction?:string;conflict?:boolean}{
  const text=request.trim();
  if(!text)return {};
  const header=/^[^:：\n]{1,160}[:：]/u.exec(text)?.[0];
  const firstLine=text.split('\n',1)[0].trim();
  const lastLine=text.slice(text.lastIndexOf('\n')+1).trim();
  const edgeTarget=(edge:string)=>{
    // Compound edge instruction (owner 2026-12-18): "translate the
    // above text into chinese and draw pictures to describe the
    // story" names the target mid-line, followed by a second
    // deliverable. The old end-anchored match missed it entirely, so
    // no language/source was bound and the turn was misrouted. A
    // trailing clause only binds when the edge itself says translate,
    // so article prose mentioning a language cannot bind a target.
    const match=/(?:\b(?:into|to)\s+|\u6210|\u70ba|\u4e3a|\u81f3)((?:traditional|simplified)\s+chinese|[a-z]+|[\u3400-\u9fff]{2,6})([.?!。？！:：]*|\s+(?:and|then)\b.*|[,;].*)$/iu.exec(edge.trim());
    const target=match?.[1];
    const trailing=(match?.[2]??'').replace(/^[.?!。？！:：\s]+$/u,'');
    if(trailing&&!/\btranslate\b|\u7ffb\u8bd1/iu.test(edge))return undefined;
    if(target && /^(?:traditional\s+chinese|\u7e41[\u9ad4\u4f53]\u4e2d\u6587)$/iu.test(target))return 'Traditional Chinese';
    if(target && /^(?:simplified\s+chinese|\u7b80\u4f53\u4e2d\u6587|\u7c21\u9ad4\u4e2d\u6587)$/iu.test(target))return 'Simplified Chinese';
    return target?targetLanguageValue(target):undefined;
  };
  const head=header?edgeTarget(header.slice(0,-1)):firstLine.length<=200?edgeTarget(firstLine):undefined;
  const tail=lastLine.length<=200?edgeTarget(lastLine):undefined;
  // Conflicting edge targets are ambiguous; let the model decide instead
  // of silently binding one of them.
  if(head&&tail&&head!==tail)return {conflict:true};
  const language=head??tail;
  if(!language)return {};
  if(header&&head&&text.slice(header.length).trim())return {language,instruction:header};
  if(head&&firstLine.length<text.length&&text.slice(firstLine.length).trim())
    return {language,instruction:firstLine};
  if(tail&&lastLine.length<text.length&&text.slice(0,text.length-lastLine.length).trim())
    return {language,instruction:lastLine};
  return {language};
}

/** A compound edge request: supplied source text plus an edge
 *  instruction asking for BOTH a translation and a picture of the
 *  story (owner 2026-12-18). The semantic planner's single kind
 *  cannot represent two deliverables, so the host binds both pieces
 *  deterministically at the execution boundary: translation first
 *  with the resident chat model, then the picture (which offloads
 *  that model). Returns undefined unless the source is substantial
 *  supplied material and the edge instruction names both pieces, so
 *  ordinary chat that merely mentions translating/drawing is never
 *  captured. Pure, unit-tested. */
export interface CompoundTranslateDraw {
  language: string;
  instruction: string;
  sourceText: string;
}
export function compoundTranslateDrawRequest(request:string):CompoundTranslateDraw|undefined{
  const text=request.trim();
  if(text.length<400)return undefined;
  const edges=translationEdges(text);
  if(!edges.language||!edges.instruction)return undefined;
  const instruction=edges.instruction.trim();
  if(!/\btranslate\b|\u7ffb\u8bd1/iu.test(instruction))return undefined;
  const wantsPicture=/\b(?:draw|paint|illustrate|generate|create|make)\b[^.\n]{0,40}\b(?:picture|pictures|image|images|illustration|illustrations|drawing|drawings)\b|\b(?:picture|image|illustration)s?\b[^.\n]{0,20}\b(?:describe|depict|show)\b|\u753b[^。\n]{0,12}(?:\u56fe|\u5716)/iu.test(instruction);
  if(!wantsPicture)return undefined;
  const sourceText=(text.startsWith(instruction)
    ? text.slice(instruction.length)
    : text.endsWith(instruction)
      ? text.slice(0,-instruction.length)
      : '').trim();
  if(sourceText.length<200)return undefined;
  return {language:edges.language,instruction,sourceText};
}

/** The instruction part of a translate request, in English or
 *  Chinese. Matches the instruction wherever it sits — first line
 *  ("Translate the following text into Chinese:"), last line
 *  ("... Please translate into Chinese"), or inline ("Translate into
 *  Chinese: <text>"). The target language is captured separately, so
 *  this pattern only has to find the instruction itself. */
const INSTRUCTION_PATTERNS: RegExp[] = [
  /(?:please\s+)?(?:could you\s+|can you\s+)?translate\s+(?:(?:the\s+)?(?:(?:following|above|below|previous)\s+)?(?:text|passage|article|document|above|below)?|this|that|it|these|those|the\s+above|the\s+below)?\s*(?:into|to)\s+[a-z\u4e00-\u9fff]+/i,
  /\u628a[^，。\n]{0,12}?\u7ffb\u8bd1\u6210?[a-z\u4e00-\u9fff]+/,
  /\u7ffb\u8bd1\u6210?[a-z\u4e00-\u9fff]+/,
  /\u8bf7[^，。\n]{0,12}?\u7ffb\u8bd1\u6210?[a-z\u4e00-\u9fff]+/,
];

/** Detect a translation request in the user's message. Returns null
 *  when there is no translate instruction, no target language, no
 *  text left to translate, or the message is a question ABOUT
 *  translating rather than a request to translate. The target
 *  language is read from the INSTRUCTION itself, never from the
 *  whole message — the text to translate may name a language of its
 *  own ("a long Chinese passage, translate it into English"). Pure,
 *  unit-tested. */
export function detectTranslationRequest(text: string, previousSource = ""): TranslationRequest | null {
  const message = String(text ?? '').trim();
  if (!message) return null;
  if (!/\btranslate\b/i.test(message) && !/\u7ffb\u8bd1/.test(message)) return null;
  // Find the instruction, wherever it sits. No instruction match at
  // all means the message only MENTIONS translating ("How do I
  // translate this document into Chinese?") — that is a question,
  // not a request.
  let instruction: string | null = null;
  let source = message;
  for (const pattern of INSTRUCTION_PATTERNS) {
    const match = pattern.exec(source);
    if (match) {
      instruction = match[0];
      source = source.slice(0, match.index) + source.slice(match.index + match[0].length);
      break;
    }
  }
  if (!instruction) return null;
  const target = TARGET_LANGUAGES.find((entry) => entry.pattern.test(instruction));
  if (!target) return null;
  source = source.replace(/^[:：\s]+/, '').replace(/[:：\s]+$/, '').trim();
  // Collapse the blank lines the instruction left behind, and drop
  // a dangling "the following text" wrapper with no text after it.
  source = source.replace(/\n{3,}/g, '\n\n').trim();
  source = source.replace(/^[.。!,:：\s]+|[.。!,:：\s]+$/g, '').trim();
  source = source.replace(/(?:^|[.!。]\s*)(?:please\s+)?always\s+(?:use|reply|respond)[\s\S]*$/i, '').trim();
  if (/^(?:i mean|no|please|its content)?[\s,.!]*$/i.test(source)) source = previousSource;
  if (!source) return null;
  // A one-line question ("How do I translate this document into
  // Chinese?") leaves only a few words after the instruction is
  // stripped — that is a question, not a text to translate. A real
  // request always carries real text.
  if (/^how (?:do|can|should) i\b/i.test(message)) return null;
  return {
    targetLanguage: target.label,
    sourceText: source,
    needsChunking: estimateTokens(source) > MAX_TRANSLATION_CHUNK_TOKENS,
  };
}

/** Split after sentence-ending punctuation, but not after a list
 *  number ("1. First item" stays together) and not inside a decimal
 *  ("3.5 kg"). Chinese sentence punctuation counts too. */
const SENTENCE_SPLIT = /(?<=[.!?。！？])(?<!\d\.)\s+/;

/** Split a long text into chunks that each fit maxTokens, cutting on
 *  paragraph boundaries first, then sentences, then words as a last
 *  resort — never mid-sentence, never mid-word. A paragraph that
 *  fits stays whole; a long paragraph is packed sentence by
 *  sentence; a single over-long sentence is cut at word boundaries.
 *  Pure, unit-tested. */
export function splitTextIntoChunks(text: string, maxTokens: number = MAX_TRANSLATION_CHUNK_TOKENS): TextChunk[] {
  const trimmed = String(text ?? '').trim();
  if (!trimmed) return [];
  // Sentences keep their paragraph-break marker: the last sentence
  // of a paragraph rejoins with a blank line, the others with a
  // space.
  interface Piece {
    text: string;
    breakAfter: 'paragraph' | 'sentence';
  }
  const pieces: Piece[] = [];
  const paragraphs = trimmed.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  for (let p = 0; p < paragraphs.length; p++) {
    const paragraph = paragraphs[p].replace(/\s*\n\s*/g, ' ');
    const sentences = paragraph.split(SENTENCE_SPLIT).map((s) => s.trim()).filter(Boolean);
    for (let s = 0; s < sentences.length; s++) {
      pieces.push({
        text: sentences[s],
        breakAfter: s === sentences.length - 1 && p < paragraphs.length - 1 ? 'paragraph' : 'sentence',
      });
    }
  }
  const chunks: TextChunk[] = [];
  let current = '';
  let currentBreak: 'paragraph' | 'sentence' = 'sentence';
  const flush = (breakAfter: 'paragraph' | 'sentence'): void => {
    if (current.trim()) chunks.push({ text: current.trim(), breakAfter });
    current = '';
  };
  const addPiece = (piece: string, breakAfter: 'paragraph' | 'sentence'): void => {
    // A single piece longer than the budget is cut at word
    // boundaries — the last resort, after paragraphs and sentences.
    if (estimateTokens(piece) > maxTokens) {
      const words = piece.split(/\s+/).filter(Boolean).flatMap(word => estimateTokens(word)>maxTokens ? Array.from(word).reduce<string[]>((parts,ch)=>{const last=parts.length-1;if(last<0 || estimateTokens(parts[last]+ch)>maxTokens)parts.push(ch);else parts[last]+=ch;return parts;},[]) : [word]);
      for (const word of words) {
        if (!current) {
          current = word;
          currentBreak = 'sentence';
        } else if (estimateTokens(`${current} ${word}`) > maxTokens) {
          flush('sentence');
          current = word;
          currentBreak = 'sentence';
        } else {
          current += ` ${word}`;
        }
      }
      currentBreak = breakAfter;
      return;
    }
    if (!current) {
      current = piece;
      currentBreak = breakAfter;
      return;
    }
    const joined = currentBreak === 'paragraph' ? `${current}\n\n${piece}` : `${current} ${piece}`;
    if (estimateTokens(joined) > maxTokens) {
      flush(currentBreak);
      current = piece;
      currentBreak = breakAfter;
    } else {
      current = joined;
      currentBreak = breakAfter;
    }
  };
  for (const piece of pieces) addPiece(piece.text, piece.breakAfter);
  flush(currentBreak);
  return chunks;
}

/** Join translated chunks back into one answer, in order, with the
 *  original breaks: a paragraph break rejoins with a blank line, a
 *  sentence break with a single space. Pure, unit-tested. */
export function joinTranslatedChunks(pieces: Array<{ text: string; breakAfter: 'paragraph' | 'sentence' }>): string {
  let out = '';
  for (let i = 0; i < pieces.length; i++) {
    if (i > 0) out += pieces[i - 1].breakAfter === 'paragraph' ? '\n\n' : ' ';
    out += pieces[i].text;
  }
  return out;
}

/** The tight per-chunk prompt (v0.2.37): translate ONLY, in the
 *  target language ONLY — no introduction, no explanation, no
 *  analysis. The instruction rides on EVERY chunk, so a chunk can
 *  never drift the way the whole long text did. */
export function translationChunkPrompt(targetLanguage: string): string {
  return (
    `Translate the following text into ${targetLanguage}. Output ONLY the translation in ${targetLanguage} — ` +
    `no introduction, no explanation, no analysis, no notes, and no text in any other language. ` +
    `Preserve the paragraph breaks and numbering of the original. Do not translate this instruction itself.`
  );
}

export interface TranslateChunkedOptions {
  model: string;
  text: string;
  targetLanguage: string;
  maxChunkTokens?: number;
  preserveLines?:boolean;
  /** Progress after each finished chunk (done, total). */
  onProgress?: (done: number, total: number) => void;
  /** One translated chunk, in order, as soon as it is ready —
   *  `separatorBefore` is the joiner before this chunk ('' for the
   *  first chunk), so the caller can stream the answer live and the
   *  streamed text concatenates to exactly the returned translation. */
  onChunk?: (translation: string, index: number, total: number, separatorBefore: string) => void;
  signal?: AbortSignal;
  /** Injectable chat call for unit tests; defaults to the real
   *  Ollama stream (no tools, no thinking, no history — a
   *  translation chunk needs none of those). */
  chat?: (messages: OllamaMessage[], signal?: AbortSignal) => Promise<string>;
}

/** Translate a long text in chunks (v0.2.37). Throws when a chunk
 *  call comes back empty — the caller falls back to the normal chat
 *  turn instead of showing a partial translation as if it were
 *  complete. An abort propagates as an abort, never as an error. */
// Structural corruption check, not semantic verification. Reject pathological
// repeated suffixes and leaked reasoning tags, retry the block without rewriting it.
export function checkTranslationOutput(output:string,source:string):string {
 const clean=output.replace(/(?:^|\s)\/no_think\s*$/, '').trim();
 if(!clean)throw Error('Empty translation');
 if(/<\/?think>/i.test(clean)&&!/<\/?think>/i.test(source))throw Error('Internal reasoning marker in translation output');
 for(let n=16;n<=Math.min(200,Math.floor(clean.length/5));n++){const unit=clean.slice(-n);if(clean.endsWith(unit.repeat(5))&&!source.includes(unit.repeat(5)))throw Error('Repeated output loop in translation');}
 return clean;
}
export async function translateTextChunked(opts: TranslateChunkedOptions): Promise<{ translation: string; chunks: number }> {
  const budget=opts.maxChunkTokens??MAX_TRANSLATION_CHUNK_TOKENS;
  const chunks:TextChunk[]=opts.preserveLines&&estimateTokens(opts.text)<=budget
    ? [{text:opts.text,breakAfter:'paragraph'}]
    : splitTextIntoChunks(opts.preserveLines?opts.text.replace(/\n/g,'\n\n'):opts.text,budget);
  const chat =
    opts.chat ??
    (async (messages: OllamaMessage[], signal?: AbortSignal): Promise<string> => {
      const result = await ollamaChatStream({ model: opts.model, messages, think: false, numCtx: 4096, requireDone: true, signal });
      return result.content;
    });
  const translated: Array<{ text: string; breakAfter: 'paragraph' | 'sentence' }> = [];
  for (let i = 0; i < chunks.length; i++) {
    const run = () => chat(
      [
        { role: 'system', content: translationChunkPrompt(opts.targetLanguage) },
        { role: 'user', content: chunks[i].text },
      ],
      opts.signal,
    );
    let cleaned: string;
    for (let attempt = 0; ; attempt++) {
      opts.signal?.throwIfAborted();
      try {
        cleaned = checkTranslationOutput(await run(), chunks[i].text);
        opts.signal?.throwIfAborted();
        break;
      } catch (cause) {
        opts.signal?.throwIfAborted();
        if (attempt === 0) continue;
        const detail = cause instanceof Error ? cause.message : String(cause);
        throw new Error(`Translation of part ${i + 1} of ${chunks.length} failed: ${detail}`, { cause });
      }
    }
    translated.push({ text: cleaned, breakAfter: chunks[i].breakAfter });
    const separatorBefore = i === 0 ? '' : chunks[i - 1].breakAfter === 'paragraph' ? '\n\n' : ' ';
    opts.onChunk?.(cleaned, i, chunks.length, separatorBefore);
    opts.onProgress?.(i + 1, chunks.length);
  }
  return { translation: joinTranslatedChunks(translated), chunks: chunks.length };
}
