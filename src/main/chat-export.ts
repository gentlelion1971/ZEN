// Deterministic chat-history export. Exporting the local chat store to
// PDF/DOCX is a file operation over data the app already owns: it must
// never go through the document pipeline or the model, which previously
// processed each message as a document unit and then claimed it had no
// access to chat history and could not create a PDF (owner report,
// 2026-12-16). Text is copied verbatim; nothing is rewritten or
// summarized. All code and comments in this project are English only.

export type ChatExportScope = 'all' | 'current';
export type ChatExportFormat = 'pdf' | 'docx';

export interface ChatExportRequest {
  scope: ChatExportScope;
  formats: ChatExportFormat[];
}

export interface ChatExportMessage {
  role: string;
  content: string;
  createdAt: string;
  attachments?: { filename: string }[];
}

export interface ChatExportChat {
  title: string;
  createdAt: string;
  updatedAt: string;
  messages: ChatExportMessage[];
}

/**
 * Parse a short request to export chat history into a document.
 * Returns null for anything else (summaries, questions about history,
 * long supplied material), so normal routing keeps those turns.
 */
export function parseChatExportRequest(text: string): ChatExportRequest | null {
  const t = String(text ?? '').trim();
  if (!t || t.length > 300) return null;
  const lower = t.toLowerCase();
  const mentionsHistory =
    /\bchat(s)?\s+(history|log|logs|record|records)\b/.test(lower) ||
    /\b(all|every|my|the)\s+(chats?|conversations?)\b/.test(lower) ||
    /\b(this|current)\s+(chat|conversation|channel)\b/.test(lower) ||
    /\b(all\s+)?chat\s+in\s+(the|this)\s+channel\b/.test(lower) ||
    /\bchat\s+history\s+we\s+have\s+so\s+far\b/.test(lower) ||
    /聊天记录|聊天历史|对话记录|全部聊天|所有聊天|这个聊天|当前对话|本对话/.test(t);
  if (!mentionsHistory) return null;
  const wantsExport =
    /\b(export|convert|save|download|put|turn|make|create|generate)\b/.test(lower) ||
    /导出|转换|保存|生成|做成|转成/.test(t);
  if (!wantsExport) return null;
  // A summary or analysis of history is model work, not an export,
  // unless a document format is explicitly requested with it.
  const formats: ChatExportFormat[] = [];
  if (/\bpdf\b/.test(lower)) formats.push('pdf');
  if (/\bdocx\b/.test(lower) || /\bword\s+(document|file|doc)\b/.test(lower) || /word\s*文档/i.test(t)) formats.push('docx');
  if (!formats.length) {
    if (/\b(summarize|summary|analyse|analyze|review)\b/.test(lower) || /总结|分析/.test(t)) return null;
    formats.push('pdf');
  }
  // Default scope is the current chat (owner report 2026-12-17: "save
  // all chat in the channel" exported every conversation). All-chats
  // export requires an explicit all/every + plural chats/conversations
  // request; "all chat history" / "my chat history" means this chat.
  const explicitAll =
    /\b(all|every)\s+(of\s+)?(my\s+|the\s+)?(chats|conversations?)\b/.test(lower) || /\bevery\s+chat\b/.test(lower) ||
    /全部聊天|所有聊天|全部对话|所有对话/.test(t);
  return { scope: explicitAll ? 'all' : 'current', formats };
}

const MAX_PARAGRAPH_CHARS = 3500;

/** Split one message into paragraph-sized chunks without dropping or
 *  rewriting any text: line breaks are kept inside chunks, and a chunk
 *  boundary only replaces the paragraph break between chunks. */
export function chunkVerbatim(content: string): string[] {
  const text = String(content ?? '');
  if (text.length <= MAX_PARAGRAPH_CHARS) return [text];
  const chunks: string[] = [];
  let current = '';
  for (const line of text.split('\n')) {
    let rest = line;
    while (rest.length > MAX_PARAGRAPH_CHARS) {
      if (current) { chunks.push(current); current = ''; }
      chunks.push(rest.slice(0, MAX_PARAGRAPH_CHARS));
      rest = rest.slice(MAX_PARAGRAPH_CHARS);
    }
    const joined = current ? `${current}\n${rest}` : rest;
    if (joined.length > MAX_PARAGRAPH_CHARS) {
      chunks.push(current);
      current = rest;
    } else {
      current = joined;
    }
  }
  if (current || !chunks.length) chunks.push(current);
  return chunks;
}

function roleLabel(role: string): string {
  if (role === 'user') return 'You';
  if (role === 'assistant') return 'ZEN';
  return role;
}

/**
 * Build the export document as paragraphs: a scope/count header, then
 * each chat with title and timestamps, then its user/assistant
 * messages in order, verbatim. Internal system/tool rows are not
 * exported. Returns the paragraphs and the exported message count.
 */
export function buildChatExportParagraphs(
  chats: ChatExportChat[],
  scope: ChatExportScope,
  exportedAt: string,
): { paragraphs: string[]; messageCount: number } {
  const visible = chats.map((chat) => ({
    ...chat,
    messages: chat.messages.filter((m) => m.role === 'user' || m.role === 'assistant'),
  }));
  const messageCount = visible.reduce((sum, chat) => sum + chat.messages.length, 0);
  const paragraphs: string[] = [
    scope === 'all' ? 'ZEN chat history — all conversations' : 'ZEN chat history — current conversation',
    `Exported ${exportedAt}. ${visible.length} conversation(s), ${messageCount} message(s). Message text is copied verbatim from the local chat store.`,
  ];
  for (const chat of visible) {
    paragraphs.push(`Conversation: ${chat.title || 'Untitled chat'}`);
    paragraphs.push(`Created ${chat.createdAt}; last updated ${chat.updatedAt}; ${chat.messages.length} message(s).`);
    if (!chat.messages.length) {
      paragraphs.push('(No messages in this conversation.)');
      continue;
    }
    for (const message of chat.messages) {
      paragraphs.push(`${roleLabel(message.role)} — ${message.createdAt}`);
      for (const chunk of chunkVerbatim(message.content)) paragraphs.push(chunk);
      for (const attachment of message.attachments ?? []) {
        paragraphs.push(`[Attachment: ${attachment.filename}]`);
      }
    }
  }
  return { paragraphs, messageCount };
}
