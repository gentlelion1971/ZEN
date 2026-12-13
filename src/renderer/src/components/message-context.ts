// Splitting a saved user message into the user's own words and the
// machine-generated context block OpenBuddy appends (v0.2.23).
//
// When a photo is taken or a file is uploaded, ChatView appends a context
// block to the user message: "[Photo taken with the camera. Vision model
// (qwen2.5vl:3b) saw: ...]" or "[Uploaded file "name" (...): ...]". The
// user's own words stay plain text, but the context block is rendered
// through MessageContent so the math the vision model emits (\[...\],
// \(...\), $...$) typesets instead of showing raw — that was the exact
// defect in the user's 2026-11-29 screenshot.
//
// v0.2.41: the photo context block is HIDDEN from the user bubble — the
// user wants his bubble to show only the photo, never the vision
// description or the OCR text. The block stays in the stored message
// (hidden model context) and in the trace; only the bubble hides it
// (userBubbleParts). The uploaded-file context block still renders in
// the bubble, as before.
// All code, comments, log messages and docs in this project are English only.

const CONTEXT_MARKERS = ['[Photo taken with the camera.', '[Uploaded file '];

/** The question the camera flow sends with every photo (v0.2.41): it is
 *  OpenBuddy's own wording, not the user's, so the bubble hides it too
 *  when the photo itself is shown. */
export const CAMERA_AUTO_QUESTION = 'What do you see in this photo?';

/** Split `content` into { text, context }; `context` is '' when there is no appended block. */
export function splitMessageContext(content: string): { text: string; context: string } {
  for (const marker of CONTEXT_MARKERS) {
    const i = content.indexOf(`\n\n${marker}`);
    if (i >= 0) {
      return { text: content.slice(0, i), context: content.slice(i + 2) };
    }
  }
  return { text: content, context: '' };
}

/** True when `context` (from splitMessageContext) is a camera-photo
 *  block rather than an uploaded-file block. */
export function isPhotoContext(context: string): boolean {
  return context.startsWith(CONTEXT_MARKERS[0]);
}

/** What the user bubble shows for a stored message: the photo context
 *  block is hidden model context, never bubble text — and the camera
 *  flow's auto question is hidden too when the photo itself is shown,
 *  so a camera-photo bubble shows only the photo. The stored message
 *  is untouched: the model still gets the full text as context, and
 *  the trace still records it. An uploaded-file context block still
 *  renders in the bubble, as before. */
export function userBubbleParts(
  content: string,
  hasPhotoAttachment: boolean,
): { text: string; context: string } {
  const { text, context } = splitMessageContext(content);
  if (!isPhotoContext(context)) return { text, context };
  return {
    text: hasPhotoAttachment && text === CAMERA_AUTO_QUESTION ? '' : text,
    context: '',
  };
}

/** Result of one camera-photo read, as the renderer receives it from
 *  the main process (vision.describePhoto). */
export interface PhotoVisionResult {
  model: string;
  description: string;
  ocrText: string;
  visionRefused: boolean;
}

/** Build the context block appended to a camera-photo message
 *  (v0.2.41). When the vision model read the photo, the block carries
 *  ONLY its description — the garbled tesseract handwriting output
 *  ("Ss ey is fi 1 AN aN...") was pasted into the model context on the
 *  2026-12-01 MATHCOUNTS photo and poisoned it. OCR stays only as the
 *  vision-failure fallback: when the vision model refused the photo on
 *  both attempts, the block carries the OCR text instead, and says so. */
export function buildPhotoContext(result: PhotoVisionResult): string {
  if (result.visionRefused) {
    return `\n\n[Photo taken with the camera. Vision model (${result.model}) could not read this photo. Text visible in the photo (OCR):\n${result.ocrText || '(none)'}\n]`;
  }
  return `\n\n[Photo taken with the camera. Vision model (${result.model}) saw:\n${result.description || '(no description)'}\n]`;
}
