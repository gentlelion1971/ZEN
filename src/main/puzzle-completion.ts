// Puzzle completion inspection (owner 2026-12-18).
//
// The orchestrator works like solving a puzzle: decompose the
// request into pieces, collect each piece from tools/agents, inspect
// the feedback against the original request, and ping-pong for more
// rounds until every piece is aligned. A piece is done only with a
// receipt (translated chunks, a created image file), never because
// the model narrated it or handed the user a prompt to run
// themselves. This module is the deterministic inspection half: it
// names the pieces a request carries and which ones are still
// missing, so the turn handler can continue instead of reporting
// Done. See AGENTS.md "PM orchestrator puzzle loop".
// All code, comments, log messages and docs in this project are
// English only.

export interface PuzzlePieces {
  translation: boolean;
  picture: boolean;
}

export interface PuzzleInspection {
  pieces: PuzzlePieces;
  /** Pieces with receipts. */
  aligned: string[];
  /** Pieces still missing; non-empty means the puzzle is not solved
   *  and the orchestrator must ping-pong, not finish. */
  missing: string[];
  /** The answer handed the user a drawing prompt instead of drawing. */
  promptOnly: boolean;
}

const PICTURE_WANTED =
  /\b(draw|paint|illustrate|generate|create|make)\b[^.\n]{0,60}\b(pictures?|images?|illustrations?|drawings?)\b|\b(pictures?|images?|illustrations?)\b[^.\n]{0,60}\b(describe|depict|show)\b|\u753b[\u4e00\u5e45\u5f20\u4e2a]?\u56fe|\u7ed8\u56fe|\u63d2\u56fe/i;

const TRANSLATION_WANTED = /\btranslate\b|\u7ffb\u8bd1/i;

/** Pieces named by a short instruction (edge instruction or stub),
 *  never by scanning long source material or chat history. */
export function puzzlePieces(instruction: string): PuzzlePieces {
  return {
    translation: TRANSLATION_WANTED.test(instruction),
    picture: PICTURE_WANTED.test(instruction),
  };
}

/** The answer tells the user to copy a prompt into an image tool:
 *  the picture piece was narrated, not executed. */
export function isPromptOnlyAnswer(answer: string): boolean {
  return /copy (the )?(above |following )?(english )?prompt|send (it|the prompt) to (an?|the) (ai )?(image|drawing)|\u590d\u5236\u4e0a\u9762\u7684.*[Pp]rompt|\u53d1\u9001\u7ed9\u652f\u6301\u56fe\u50cf\u751f\u6210/i
    .test(answer);
}

/** First explicit image prompt in an answer ("Prompt: ..." block),
 *  so a ping-pong draw can use the scene the model already composed
 *  instead of starting over. */
export function extractImagePrompt(answer: string): string | undefined {
  const match = /(?:Prompt|\u63d0\u793a\u8bcd)[)*\s]*[:\uff1a]\s*([^\n]+(?:\n(?![-*#\n])[^\n]+)*)/i.exec(answer);
  const prompt = match?.[1]?.replace(/\s+/g, ' ').trim();
  if (prompt && prompt.length >= 20) return prompt.slice(0, 500);
  // Numbered scene list ("1. Scene one: ...") under a prompts
  // heading is the same prompt-only ending in list form.
  const scene = /^\s*1[.\u3001)]\s*[^:\uff1a\n]{0,30}[:\uff1a]\s*([^\n]{20,})/m.exec(answer);
  const scenePrompt = scene?.[1]?.replace(/\s+/g, ' ').trim();
  return scenePrompt ? scenePrompt.slice(0, 500) : undefined;
}

export function inspectPuzzle(input: {
  instruction: string;
  translationDone: boolean;
  pictureDone: boolean;
  answerText?: string;
}): PuzzleInspection {
  const pieces = puzzlePieces(input.instruction);
  const aligned: string[] = [];
  const missing: string[] = [];
  if (pieces.translation) {
    (input.translationDone ? aligned : missing).push('translation');
  }
  if (pieces.picture) {
    (input.pictureDone ? aligned : missing).push('picture');
  }
  return {
    pieces,
    aligned,
    missing,
    promptOnly: !!input.answerText && pieces.picture && !input.pictureDone &&
      isPromptOnlyAnswer(input.answerText),
  };
}
