// Conversation-scoped image task memory. No model call is needed to resolve common follow-ups.
export interface ImageVersion { messageId: string; path: string; prompt: string }
export interface ImageTask { original: string; prompt: string; revisions: string[]; versions: ImageVersion[]; lastUserId: string }
export const imageTaskKey = (chatId: string) => `image-task-v1:${chatId}`;
export function readImageTask(raw: string): ImageTask | null {
  try { const s = JSON.parse(raw); return typeof s.original === 'string' && typeof s.prompt === 'string' && Array.isArray(s.revisions) && Array.isArray(s.versions) ? s : null; } catch { return null; }
}
export function imageFollowup(text: string, task: ImageTask | null, active: boolean): { kind: 'draw' | 'show'; prompt: string; revision?: string; version?: ImageVersion } | null {
  if (!task) return null;
  const t = text.trim();
  if (/\b(?:email|calendar|password|account|spreadsheet|document|code|settings|reminder)\b|\u90ae\u4ef6|\u65e5\u5386|\u5bc6\u7801|\u8d26\u6237/.test(t.toLowerCase())) return null;
  if (/^(?:where (?:is|are)|show me|open|restore|use)\b.*\b(?:picture|image|photo|version|one)\b/i.test(t) || /^(?:\u663e\u793a|\u6062\u590d|\u6253\u5f00).*(?:\u56fe\u7247|\u7167\u7247|\u4e0a\u4e00\u5f20|\u7b2c\u4e00\u5f20)/.test(t)) {
    const n = /\b(first|second|third|version\s+\d+)\b/i.exec(t)?.[0].toLowerCase();
    const index = n === 'first' || /\u7b2c\u4e00\u5f20/.test(t) ? 0 : n === 'second' ? 1 : n === 'third' ? 2 : n ? Number(n.replace(/\D/g,''))-1 : task.versions.length-1;
    return {kind:'show',prompt:task.prompt,version:task.versions[index]};
  }
  if (!active && !/\b(previous|last|original|that)\s+(?:image|picture|photo)\b|\u4e0a\u4e00\u5f20|\u4e4b\u524d\u7684\u56fe/.test(t.toLowerCase())) return null;
  if (/\b(?:email|calendar|password|account|spreadsheet|document|code|settings|reminder)\b|\u90ae\u4ef6|\u65e5\u5386|\u5bc6\u7801|\u8d26\u6237/.test(t.toLowerCase())) return null;
  if (/^(?:please\s+)?(?:draw|generate|create|make)\s+(?:a\s+)?(?:new\s+)?(?:picture|image|photo)\s+of\b/i.test(t)) return null;
  if (/^(?:please\s+)?(?:draw|try|generate|do)\s+(?:it\s+)?again[.!?]*$/i.test(t) || /^(?:\u518d\u753b\u4e00\u5f20|\u91cd\u753b|\u91cd\u65b0\u751f\u6210)[。！]?$/.test(t)) return {kind:'draw',prompt:task.prompt};
  const missing = /^(?:there (?:is|are) no|\u6ca1\u6709|\u7f3a\u5c11)|(?:is|are) missing\b/i.test(t);
  const correction = /^(?:(?:please|can you|could you|you need to)\s+)?(?:modify|edit|fix|correct|change|add|remove|replace|make|regenerate|redraw)\b/i.test(t) || /^(?:\u8bf7|\u5e2e\u6211)?(?:\u4fee\u6539|\u6539\u6210|\u628a|\u52a0\u4e0a|\u6dfb\u52a0|\u53bb\u6389|\u5220\u9664|\u91cd\u753b)/.test(t);
  if (!missing && !correction) return null;
  if (/^(?:make|change|add|remove)\b/i.test(t) && !/\b(?:it|the|a|an|person|flag|color|background|plane|airplane)\b/i.test(t)) return null;
  const revision = missing ? t.replace(/there (?:is|are) no\s+/gi,'include ').replace(/\u6ca1\u6709|\u7f3a\u5c11/g,'\u52a0\u5165') : t;
  // Keep original requirements and ordered amendments; latest amendment wins.
  const revisions = [...task.revisions, revision];
  return {kind:'draw',revision,prompt:`${task.original}. Revisions (latest overrides earlier conflicts): ${revisions.join('; ')}`};
}
