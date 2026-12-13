// Renders one USER message (v0.2.23).
//
// The user's own words stay plain text, so a price like $50 is never
// misread as math. The machine-generated context block OpenBuddy appends
// for an uploaded file ("[Uploaded file "name" (...): ...]") is rendered
// through MessageContent instead, so the math the vision model emits
// (\[...\], \(...\), $...$) typesets instead of showing raw — that was
// the exact defect in the user's 2026-11-29 screenshot.
//
// v0.2.41: the CAMERA-photo context block is hidden from the bubble
// entirely — the user wants his bubble to show only the photo, never
// the vision description or the OCR text (the garbled OCR dump on the
// 2026-12-01 MATHCOUNTS photo was the complaint). The block stays in
// the stored message as hidden model context and in the trace; only
// this bubble hides it (userBubbleParts in message-context.ts). The
// camera flow's auto question is hidden with it when the photo itself
// is shown.
// All code, comments, log messages and docs in this project are English only.

import MessageAttachments from './MessageAttachments';
import MessageContent from './MessageContent';
import { userBubbleParts } from './message-context';
import type { MessageAttachment } from '../../../preload/preload.js';

export default function UserMessageContent({
  content,
  attachments,
}: {
  content: string;
  attachments: MessageAttachment[];
}) {
  const hasPhotoAttachment = attachments.some((a) => a.kind === 'image');
  const { text, context } = userBubbleParts(content, hasPhotoAttachment);
  return (
    <>
      <MessageAttachments attachments={attachments} />
      {text}
      {context ? <MessageContent content={context} /> : null}
    </>
  );
}
