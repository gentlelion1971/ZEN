// Orchestrator v1: pick the right tool/model for each task, and combine
// the results. Pure routing logic — no I/O, no network, no model calls — so
// it is unit-tested directly. The actual work still runs in the existing
// paths (chat model, vision model, file extraction, Whisper, email tools);
// this file only decides which of them a turn needs and records the choice.
//
// Rules:
// - An image (camera photo or uploaded image) goes to the vision model
//   first, plus OCR for any printed text; the chat model then answers
//   from the vision description + OCR text. The vision model is small
//   enough to be pulled on demand and runs sequentially — Ollama swaps
//   models in and out of VRAM as needed, so the chat model works again
//   afterwards.
// - Uploaded file text goes through the file-extraction tools, then the
//   chat model answers from the extracted text.
// - Audio goes to Whisper (existing voice path).
// - Thinking is decided per turn by the question itself (v0.2.23): a
//   hard/complex question turns thinking ON for that turn, so the local
//   Qwen3 model reasons step by step; a short simple question keeps
//   thinking off for speed. There is no Thinking switch any more — the
//   user asked for thinking, tool choice, downloads and model choice to
//   be orchestrated automatically instead of shown in a top bar.
// - A chart/graph request fetches the data FIRST (v0.2.23): one data
//   point cannot draw a line chart, and the v0.2.22 chart feature failed
//   in practice because the model answered from a single price. The plan
//   says web_search first, then build the table, then emit the chart.
// - NEVER route to a remote model here. Remote models are opt-in only:
//   the user must have selected a remote model in Settings → Models.
//   This router only ever picks local models and local tools.
// All code, comments, log messages and docs in this project are English only.

/** Local vision model for camera photos and uploaded images. Qwen2.5-VL
 *  3B (ollama.com/library/qwen2.5vl:3b, needs Ollama 0.7.0+) — the
 *  smallest usable Qwen vision model (~2 GB download). It describes
 *  scenes, reads charts/layouts and handles documents; the 7B version
 *  (~5 GB) does NOT fit alongside the chat model qwen3:14b (~9 GB)
 *  on the 12 GB RTX 3060, and moondream (~1.7 GB) is too limited
 *  (2K context, weak at documents) for anything but a bare caption. */
export const VISION_MODEL = 'qwen2.5vl:3b';
import type { EmailContentRequest } from './email-turn.js';
import { parseEmailContentRequest } from './email-turn.js';
import { detectMathFunctionRequest, type MathFunctionRequest } from './math-function.js';
import { detectTranslationRequest, type TranslationRequest } from './translation.js';
// NOTE: VISION_MODEL is the preferred model and the background-download
// target. The model actually used for a photo is resolved at call time
// from the models already installed in Ollama (vision-models.ts), by its
// exact installed tag — a model pulled from the alternate registry is
// installed as registry.ollama.com/library/qwen2.5vl:3b, not as the short
// name, and only the exact tag matches it.

export type TaskKind = 'chat' | 'vision' | 'file' | 'audio' | 'email' | 'web' | 'chart' | 'image' | 'translate' | 'computer';

export interface TaskPlan {
  kind: TaskKind;
  /** Thinking on for this turn (local Qwen3 only). */
  thinking: boolean;
  /** Vision model to use for this turn, or null when no image is involved. */
  visionModel: string | null;
  /** Human-readable steps, in order, for the log and for debugging. */
  steps: string[];
  /** One-line reason for the choice, logged to agent-log.jsonl. */
  reason: string;
  /** Never true: this router never selects a remote model. */
  remote: false;
  /** Stock chart requests (v0.2.24): the main process fetches this
   *  ticker's price history itself before the model answers, so the
   *  chart never depends on the model searching the web. */
  priceHistory?: PriceHistoryRequest | null;
  /** Math-function graph requests (v0.2.34): the main process computes
   *  the points itself before the model answers, so the chart never
   *  depends on the model searching the web for a math graph. */
  mathFunction?: MathFunctionRequest | null;
  /** Email-content requests (v0.2.31): the main process resolves this
   *  reference against the inbox list and fetches the content itself
   *  before the model answers, so the turn never depends on the model
   *  calling the email tool. */
  emailContentRequest?: EmailContentRequest | null;
  /** Repeat picture request (v0.2.35): "draw again" repeats the last
   *  picture prompt (carried here, never re-parsed from "draw again"
   *  — that would draw a picture of "again"). Null for a fresh
   *  picture request. */
  repeatImagePrompt?: string | null;
  /** Translation request (v0.2.37): the main process serves a LONG
   *  translation deterministically (split → translate each part →
   *  join); a short one keeps the normal chat path. */
  translationRequest?: TranslationRequest | null;
  /** Photo reference (v0.2.41): the user refers to a photo from an
   *  earlier turn ("solve the math question on the paper") — the main
   *  process resolves it against the stored history and injects the
   *  previous vision description + the real attachment path before
   *  the model runs, so the model answers from what was already read
   *  instead of inventing a path for file_read_image. */
  photoReference?: boolean;
}

/** A stock chart request: ticker, company name, and how many trading
 *  days of history the chart needs. */
export interface PriceHistoryRequest {
  ticker: string;
  company: string;
  days: number;
}

/** A reference to a photo from an earlier turn (v0.2.41): "solve the
 *  math question on the paper", "what is in the photo", "the problem
 *  in the picture". The photo was already read — the turn must answer
 *  from the previous vision text, never call file_read_image with an
 *  invented path. "solve it" alone is NOT a reference (it could mean
 *  anything); the noun must name the paper/photo/image/page. Pure,
 *  unit-tested. */
export function isPhotoReference(text: string): boolean {
  const lower = text.toLowerCase();
  if (/\b(on|in|from|of)\s+the\s+(paper|photo|picture|image|page|worksheet|handwriting)\b/.test(lower)) return true;
  if (/\b(the|that|this)\s+(paper|photo|picture|image|page|worksheet)\b/.test(lower)) return true;
  if (/\b(handwritten|hand-writing)\b/.test(lower)) return true;
  if (/\b(the\s+)?(math\s+)?(question|problem)\s+(on|in)\s+the\s+(paper|photo|picture|image|page)\b/.test(lower)) return true;
  return false;
}

/** What the vision model already read in one stored camera-photo
 *  message, parsed out of its context block. Handles both the current
 *  format (vision description only) and the pre-v0.2.41 format (vision
 *  description + OCR dump). Null when the message carries no photo
 *  context block. Pure, unit-tested. */
export interface PhotoContext {
  /** The vision description, or '' when vision refused the photo. */
  visionText: string;
  /** The OCR text — only populated when vision refused (the fallback). */
  ocrText: string;
  /** True when the vision model refused the photo on both attempts. */
  visionRefused: boolean;
}

const PHOTO_MARKER = '[Photo taken with the camera.';

export function extractPhotoContext(content: string): PhotoContext | null {
  const text = String(content ?? '');
  const markerAt = text.indexOf(PHOTO_MARKER);
  if (markerAt < 0) return null;
  const block = text.slice(markerAt);
  const visionRefused = block.includes('could not read this photo');
  const ocrLabel = 'Text visible in the photo (OCR):';
  const ocrAt = block.indexOf(ocrLabel);
  if (visionRefused) {
    const ocrText =
      ocrAt >= 0 ? block.slice(ocrAt + ocrLabel.length).replace(/\n\]?\s*$/, '').trim() : '';
    return { visionText: '', ocrText: ocrText === '(none)' ? '' : ocrText, visionRefused: true };
  }
  const sawAt = block.indexOf('saw:');
  if (sawAt < 0) return { visionText: '', ocrText: '', visionRefused: false };
  const visionStart = sawAt + 'saw:'.length;
  const visionEnd = ocrAt >= 0 ? ocrAt : block.length;
  const visionText = block
    .slice(visionStart, visionEnd)
    .replace(/\n\]?\s*$/, '')
    .trim();
  const ocrText =
    ocrAt >= 0 ? block.slice(ocrAt + ocrLabel.length).replace(/\n\]?\s*$/, '').trim() : '';
  return {
    visionText: visionText === '(no description)' ? '' : visionText,
    ocrText: ocrText === '(none)' ? '' : ocrText,
    visionRefused: false,
  };
}

/** A stored message as the photo lookup sees it: content plus the
 *  attachments the main process saved with it. */
export interface PhotoTurnMessage {
  content: string;
  attachments?: Array<{ kind?: string; storedPath?: string }>;
}

/** The most recent camera-photo turn in `messages` (stored order,
 *  oldest first), with the vision text the model already read and the
 *  real saved path of the photo. Null when no earlier turn took a
 *  photo. Pure, unit-tested. */
export function findRecentPhotoTurn(
  messages: PhotoTurnMessage[],
): (PhotoContext & { storedPath: string | null }) | null {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    const parsed = extractPhotoContext(message.content);
    if (!parsed) continue;
    const image = (message.attachments ?? []).find((a) => a.kind === 'image');
    return { ...parsed, storedPath: image?.storedPath ?? null };
  }
  return null;
}

/** Companies the price-history fetch knows by name (and by symbol). */
const COMPANY_TICKERS: Array<{ pattern: RegExp; ticker: string; company: string }> = [
  { pattern: /\bnvidia\b/i, ticker: 'NVDA', company: 'NVIDIA' },
  { pattern: /\bapple\b/i, ticker: 'AAPL', company: 'Apple' },
  { pattern: /\bmicrosoft\b/i, ticker: 'MSFT', company: 'Microsoft' },
  { pattern: /\bgoogle\b|\balphabet\b/i, ticker: 'GOOGL', company: 'Alphabet (Google)' },
  { pattern: /\bamazon\b/i, ticker: 'AMZN', company: 'Amazon' },
  { pattern: /\btesla\b/i, ticker: 'TSLA', company: 'Tesla' },
  { pattern: /\bmeta\b|\bfacebook\b/i, ticker: 'META', company: 'Meta (Facebook)' },
  { pattern: /\bamd\b/i, ticker: 'AMD', company: 'AMD' },
  { pattern: /\bintel\b/i, ticker: 'INTC', company: 'Intel' },
  { pattern: /\bnetflix\b/i, ticker: 'NFLX', company: 'Netflix' },
];

const KNOWN_SYMBOLS = ['NVDA', 'AAPL', 'MSFT', 'GOOGL', 'GOOG', 'AMZN', 'TSLA', 'META', 'AMD', 'INTC', 'NFLX'];

/** Detect a stock-price chart request the main process can fetch data
 *  for: a chart request that names a stock price and a company or
 *  ticker the fetch knows. Returns null when the chart is not about a
 *  stock (bar chart of sales, flowchart, …) — those still go through
 *  web_search as before. */
export function detectPriceHistoryRequest(text: string): PriceHistoryRequest | null {
  if (!isChartRequest(text)) return null;
  if (!/\b(stock|share|price)\b/i.test(text)) return null;
  let ticker: string | null = null;
  let company = '';
  for (const entry of COMPANY_TICKERS) {
    if (entry.pattern.test(text)) {
      ticker = entry.ticker;
      company = entry.company;
      break;
    }
  }
  if (!ticker) {
    const symbolMatch = text.match(new RegExp(`\\b(${KNOWN_SYMBOLS.join('|')})\\b`));
    if (symbolMatch) {
      ticker = symbolMatch[1];
      company = ticker;
    }
  }
  if (!ticker) {
    // Any explicit ticker: $NVDA, or an uppercase symbol next to a
    // stock/share/price word ("BRK.B stock chart", "stock price of XYZ").
    const explicit = text.match(/\$([A-Z][A-Z0-9.\-]{0,9})\b/)
      ?? text.match(/\b([A-Z][A-Z0-9.\-]{0,9})\s+(?:stock|share|shares)\b/)
      ?? text.match(/\b(?:stock|share)\s+price\s+(?:of|for)\s+([A-Z][A-Z0-9.\-]{0,9})\b/);
    if (explicit && !['I', 'A'].includes(explicit[1])) {
      ticker = explicit[1];
      company = ticker;
    }
  }
  if (!ticker) return null;
  const lower = text.toLowerCase();
  let days = 30;
  const daysMatch = lower.match(/last\s+(\d+)\s+days?/);
  const monthsMatch = lower.match(/last\s+(\d+)\s+months?/);
  if (daysMatch) days = Math.min(365, Math.max(2, parseInt(daysMatch[1], 10)));
  else if (monthsMatch) days = Math.min(365, parseInt(monthsMatch[1], 10) * 30);
  else if (/last\s+week\b/.test(lower)) days = 7;
  else if (/last\s+month\b/.test(lower)) days = 30;
  else if (/last\s+year\b/.test(lower)) days = 365;
  return { ticker, company, days };
}

/** Words that mark a question as hard enough to be worth thinking about. */
const HARD_QUESTION_WORDS =
  /\b(why|how|compare|comparison|analyse|analyze|design|debug|explain|plan|decide|decision|trade-?off|step by step|pros and cons|evaluate|review|architect)\b/i;

/** A question is hard when it is long, asks a hard-question word, or is a
 *  long question — any of those WARRANTS step-by-step thinking, but
 *  thinking only actually turns on when the user enabled it in Settings
 *  (v0.2.24: thinking is off by default — it is too slow on the local
 *  GPU — and the user chooses). isHardQuestion answers "does this turn
 *  warrant thinking", never "is thinking on". */
export function isHardQuestion(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length >= 300) return true;
  if (HARD_QUESTION_WORDS.test(trimmed)) return true;
  return trimmed.length >= 120 && trimmed.includes('?');
}

/** A multi-step search-and-retry task: the user asks to find mail (or
 *  something) and the first search may come back empty. Thinking helps
 *  here, but it is NOT sufficient on its own — the model cannot reason
 *  about mail a tool never returned, which is why the search tool itself
 *  splits words and falls back to Gmail raw search. Thinking earns its
 *  keep by making the model actually plan the retries (single words,
 *  sender domain) instead of stopping after the first empty result. */
export function isSearchAndRetryTask(text: string): boolean {
  const lower = text.toLowerCase();
  if (!/\b(email|mail|emails|inbox)\b/.test(lower)) return false;
  return /\b(find|search|look for|any|from|about|regarding)\b/.test(lower);
}

/** Visual nouns that name a chart or diagram outright. "plot" is NOT in
 *  this list on purpose: "what is the plot of the movie" is not a chart
 *  request, and a real plotting request says "plot" with a chart noun or
 *  a draw verb (see isChartRequest). */
const CHART_NOUNS = /\b(chart|graph|diagram|flowchart|histogram|scatter|visualiz\w*)\b/i;
/** Verbs that ask for a visual to be produced. */
const DRAW_VERBS = /\b(draw|show|make|create|plot|build|give me)\b/i;

/** A chart/graph request: the user wants a visual, not just a number.
 *  A bare visual noun ("flowchart", "diagram") is enough on its own;
 *  "chart"/"graph" need a draw verb, so "the graph of a function" in a
 *  math question does not become a chart request. A stock price trend
 *  or history over a period is a line chart even without a chart noun
 *  ("show me the Nvidia stock price trend for the last 30 days") —
 *  v0.2.23 missed this because "trend" was not a chart noun, so the
 *  turn was routed as plain chat and no data was ever fetched. */
export function isChartRequest(text: string): boolean {
  const lower = text.toLowerCase();
  if (/\b(flowchart|diagram|histogram|scatter)\b/i.test(lower)) return true;
  if (CHART_NOUNS.test(lower) && DRAW_VERBS.test(lower)) return true;
  if (/\b(trend|history|performance)\b/.test(lower) && /\b(stock|share|price)\b/.test(lower)) return true;
  return false;
}

/** Verbs that ask for a picture to be generated (not a chart — charts
 *  are handled above). "draw a cat", "generate an image of a house",
 *  "create a picture of a sunset", "make me a logo". The word "draw"
 *  alone is NOT enough: "draw a conclusion" or "draw a line chart" are
 *  not picture requests. A bare "draw"/"paint"/"sketch" + a concrete
 *  subject (a cat, a house, a mountain) is. */
const IMAGE_VERBS = /\b(draw|paint|sketch|generate|create|make|want)\b/i;
const IMAGE_NOUNS = /\b(image|picture|photo|painting|illustration|artwork|logo|poster)\b/i;

/** A repeat picture request (v0.2.35): "draw again" (or the Chinese equivalent) —
 *  the user just drew a picture and wants another one like it, with
 *  no new subject named. "draw again" has no picture noun and no
 *  concrete object, so the plain image check misses it — on
 *  2026-12-01 a mixed Chinese/English "draw again" fell to Chat instead of
 *  drawing. Only a repeat of the LAST picture prompt counts, so the
 *  caller must pass it; without one there is nothing to repeat. A
 *  bare "again" is NOT enough (it could mean "say that again"). */
export function isRepeatImageRequest(text: string): boolean {
  const lower = text.toLowerCase();
  if (/\b(draw|paint|sketch)\s+(it\s+)?again\b/i.test(lower)) return true;
  if (/\b(draw|paint|sketch)\s+(another|one more)\b/i.test(lower)) return true;
  if (/\u518d[\u753b\u756b]|\u518d\u6765\u4e00\u5f20|\u518d\u4f86\u4e00\u5f35/.test(text)) return true;
  return false;
}

/** A picture-generation request: the user wants ZEN to DRAW
 *  something, not describe it. Checked AFTER charts (a "line chart"
 *  must never become an image request) and after vision/file turns. */
export function isImageRequest(text: string, lastImagePrompt?: string | null): boolean {
  const lower = text.toLowerCase();
  if (isChartRequest(text)) return false;
  if (/\b(chart|graph|diagram|flowchart)\b/i.test(lower)) return false;
  // "draw a conclusion / a line / a comparison" is not a picture.
  if (/\b(draw|paint|sketch)\s+(a|an|the)\s+(conclusion|line|comparison|attention|inference|distinction|parallels?)\b/i.test(lower)) return false;
  // "draw again" repeats the last picture (v0.2.35) — only when a
  // previous picture prompt exists to repeat.
  if (lastImagePrompt && isRepeatImageRequest(text)) return true;
  if (IMAGE_NOUNS.test(lower) && IMAGE_VERBS.test(lower)) return true;
  if (/\b(draw|paint|sketch)\b/i.test(lower) && /\b(a|an|the)\s+\w+/.test(lower)) return true;
  return false;
}

/** Turn a picture request into the prompt for the image model: strip
 *  the leading "draw a picture of / generate an image of / create"
 *  wrapper, keep the subject. "draw a cat catching a mouse" →
 *  "a cat catching a mouse"; "Draw a picture of a red boat" →
 *  "a red boat". The article is kept when there is no picture noun:
 *  the old single regex ate it ("draw a cat" → "cat"). A request
 *  that is ONLY a wrapper ("draw a picture of", nothing after it)
 *  returns '' so the tool can refuse it instead of drawing a
 *  nonsense prompt. When nothing strips at all, the trimmed text
 *  itself is the prompt. Pure, unit-tested. */
export function imagePromptFromRequest(text: string): string {
  const trimmed = text.trim().replace(/[?!.]+$/, '').trim();
  let withoutVerb = trimmed.replace(
    /^((please|can you|could you)\s+)?(draw|paint|sketch|generate|create|make)(\s+me)?\s+/i,
    '',
  );
  if (withoutVerb === trimmed) {
    // Noun-only request ("I want a picture of a dog", v0.2.27): no
    // drawing verb, but the noun + 'want' routed it here — strip the
    // "I want / I'd like / I need" wrapper the same way, then the
    // picture noun below. Anything else is returned as-is.
    withoutVerb = trimmed.replace(/^(i want|i'd like|i would like|i need)\s+/i, '');
    if (withoutVerb === trimmed) return trimmed;
  }
  const withoutNoun = withoutVerb.replace(/^(a|an|the)\s+(picture|image|photo|painting|illustration|artwork|logo|poster)(\s+of)?\s*/i, '');
  return withoutNoun.trim();
}

export function routeChatTurn(input: {
  text: string;
  /** True when the turn carries a camera photo or an uploaded image. */
  hasImage?: boolean;
  /** True when the turn carries extracted text from an uploaded file. */
  hasFileText?: boolean;
  /** True when the user enabled Thinking in Settings. Thinking is OFF
   *  by default (v0.2.24, superseding v0.2.23's "orchestrator decides,
   *  no setting anywhere"): it turns on only when this is true AND the
   *  turn warrants it (hard/math/proof/chart/email-retry). */
  thinkingEnabled?: boolean;
  /** The last picture prompt drawn (v0.2.35): "draw again" repeats
   *  it. Null/undefined when no picture has been drawn yet. */
  lastImagePrompt?: string | null;
}): TaskPlan {
  const text = input.text ?? '';
  // The user chose whether thinking may run at all. A hard question
  // with thinking disabled still routes the same way — it just answers
  // without a thinking pass.
  const thinkingEnabled = input.thinkingEnabled === true;
  // A reference to a photo from an earlier turn (v0.2.41): only for a
  // turn that carries no image of its own — a current photo is read
  // fresh, and a file turn answers from its own upload.
  const photoReference = !input.hasImage && !input.hasFileText && isPhotoReference(text);
  if (input.hasImage) {
    return {
      kind: 'vision',
      thinking: thinkingEnabled && isHardQuestion(text),
      visionModel: VISION_MODEL,
      steps: ['vision model describes the photo', 'OCR reads printed text in the photo', 'chat model answers from the description + OCR text'],
      reason: 'Turn has an image: vision model + OCR first, chat model second.',
      remote: false,
    };
  }
  if (input.hasFileText) {
    return {
      kind: 'file',
      thinking: thinkingEnabled && isHardQuestion(text),
      visionModel: null,
      steps: ['extract text from the uploaded file', 'chat model answers from the extracted text'],
      reason: 'Turn has uploaded file text: extraction tools first, chat model second.',
      remote: false,
    };
  }
  if (isChartRequest(text)) {
    // A math-function graph computes its own data (v0.2.34): the main
    // process parses y=f(x) and samples the points itself, so the
    // chart never depends on the model searching the web for a math
    // graph (the 2026-11-30 "draw the graph of y=x^x" failure:
    // DuckDuckGo blocked both searches and the answer had no chart,
    // only prose + raw "Tool error:" text). Checked BEFORE the stock
    // path — a function graph is not a stock chart, and a stock
    // request never matches y=f(x).
    const mathFunction = detectMathFunctionRequest(text);
    // A stock chart fetches its own data (v0.2.24, deterministic in
    // v0.2.26): the main process pulls the real price history through
    // the source chain (Yahoo Finance, then Nasdaq) and builds the
    // chart + table itself, so the chart never depends on the model
    // searching the web or emitting a chart spec.
    const priceHistory = mathFunction ? null : detectPriceHistoryRequest(text);
    return {
      kind: 'chart',
      thinking: thinkingEnabled,
      visionModel: null,
      steps: mathFunction
        ? [
            `compute the ${mathFunction.label} points in the main process (about 24 samples over x from ${mathFunction.domain.min} to ${mathFunction.domain.max}) — no web search, no network`,
            'the app builds the scatter chart + table from the computed points itself and attaches it to the turn',
            'chat model writes a short commentary only — no web_search for a math graph, no ```chart block of its own',
          ]
        : priceHistory
          ? [
              `fetch the ${priceHistory.ticker} price history (${priceHistory.days} days) in the main process — Yahoo Finance first, Nasdaq if Yahoo fails`,
              'the app builds the line chart + table from the fetched series itself and attaches it to the turn',
              'chat model writes a short commentary only — no web_search for prices, no ```chart block of its own',
            ]
          : [
              'web_search for the data series first (unless the data is already in the conversation)',
              'build a dates+values table from the search results',
              'emit the ```chart JSON spec with those points plus the same table as text',
            ],
      reason: mathFunction
        ? `Function-graph request for ${mathFunction.label}: compute the points locally — the model must not search the web for a math graph, and the app draws the chart itself.`
        : priceHistory
          ? `Stock chart request for ${priceHistory.ticker}: fetch the real series first — the model must not search the web for prices, and the app draws the chart itself.`
          : 'Chart/graph request: fetch the data first — one data point cannot draw a line chart.',
      priceHistory,
      mathFunction,
      remote: false,
    };
  }
  if (isImageRequest(text, input.lastImagePrompt ?? null)) {
    // Picture generation (v0.2.26, deterministic in v0.2.27): the
    // local image model draws the picture. The main process draws it
    // FIRST — the chat model may still call the image_generate tool
    // (it stays offered: the orchestrator plugs and plays tools and
    // models), but the picture never depends on the model calling it,
    // and a second call in the same turn returns the picture already
    // drawn instead of drawing twice. Thinking stays off: drawing
    // does not need a thinking pass, and thinking is slow on the
    // local GPU. A repeat request ("draw again", v0.2.35) carries the
    // last picture prompt — the main process draws THAT, never a
    // picture of the word "again".
    const repeatImagePrompt = isRepeatImageRequest(text) ? (input.lastImagePrompt ?? null) : null;
    return {
      kind: 'image',
      thinking: false,
      visionModel: null,
      steps: [
        'the app draws the picture with the local image model first (image_generate, deterministic — never depends on the chat model calling the tool)',
        'the chat model may also call image_generate — a second call in the same turn returns the picture already drawn, never draws twice',
        'show the generated picture in the chat and save it to ZEN Files',
        'chat model writes a one-line caption',
      ],
      reason: repeatImagePrompt
        ? 'Repeat picture request: draw the last picture again with the same prompt.'
        : 'Picture request: generate it with the local image model — never just describe the scene.',
      remote: false,
      repeatImagePrompt,
    };
  }
  const emailContentRequest = parseEmailContentRequest(text);
  // Translation request (v0.2.37): a long text + "translate into
  // Chinese" used to go to the chat model whole and come back as
  // English analysis — the context window silently cut the
  // instruction off. Checked AFTER charts/images (a picture or chart
  // request is not a translation) and BEFORE the email routes: a
  // pasted text to translate is not a mailbox search. Thinking stays
  // off: a translation needs no reasoning pass, and a thinking pass
  // is exactly the drift the fix removes.
  const translationRequest = detectTranslationRequest(text);
  if (translationRequest) {
    return {
      kind: 'translate',
      thinking: false,
      visionModel: null,
      steps: translationRequest.needsChunking
        ? [
            'split the text into parts that fit the model (paragraphs first, then sentences — never mid-sentence)',
            'translate each part on its own, with the translate-only instruction attached to every part',
            'join the translated parts back together in order and show one answer',
          ]
        : ['translate the text with the chat model (it fits in one call)'],
      reason: translationRequest.needsChunking
        ? 'Long translation request: the text is too long for one model call — split it, translate each part, join the parts.'
        : 'Translation request: the text fits in one call.',
      remote: false,
      translationRequest,
    };
  }
  if (emailContentRequest) {
    // Email-content request (v0.2.31): "show me the content of 2nd
    // email" was answered from the chat model alone with TOOLS USED
    // (0) — the mailbox was readable, the chat just never fetched it.
    // The main process resolves the reference against the inbox list
    // and fetches the content FIRST, like the picture draw: the model
    // shows what was fetched, it never has to call the email tool.
    // Checked BEFORE the search-and-retry route below: a content
    // request names one specific email, it is not a search.
    return {
      kind: 'email',
      thinking: thinkingEnabled && isHardQuestion(text),
      visionModel: null,
      steps: [
        'the app resolves the email reference against the inbox list and fetches the content itself (deterministic — never depends on the chat model calling the email tool)',
        'chat model shows the fetched content — no email_read call for the same message',
      ],
      reason: 'Email-content request: fetch the content in the main process first, then show it.',
      remote: false,
      emailContentRequest,
    };
  }
  if (isSearchAndRetryTask(text)) {
    return {
      kind: 'email',
      thinking: thinkingEnabled,
      visionModel: null,
      steps: [
        'search email with the word-split AND search',
        'Gmail raw-search fallback when the word search is empty',
        'retry with single words / sender domain before answering "not found"',
      ],
      reason: thinkingEnabled
        ? 'Multi-step search-and-retry task: thinking on so the model plans the retries.'
        : 'Multi-step search-and-retry task — thinking is off in Settings, so the model retries without a thinking pass.',
      remote: false,
    };
  }
  if (isHardQuestion(text)) {
    return {
      kind: 'chat',
      thinking: thinkingEnabled,
      visionModel: null,
      steps: [thinkingEnabled ? 'chat model with thinking on' : 'chat model (thinking off in Settings)'],
      reason: thinkingEnabled
        ? 'Hard/complex question: thinking on for this turn.'
        : 'Hard/complex question — thinking is off in Settings, so the model answers without a thinking pass.',
      remote: false,
      photoReference,
    };
  }
  return {
    kind: 'chat',
    thinking: false,
    visionModel: null,
    steps: ['chat model'],
    reason: 'Simple question: thinking off for speed.',
    remote: false,
    photoReference,
  };
}
