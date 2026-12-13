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
  if (/\b(?:email|calendar|password|account|spreadsheet|document|code|settings|reminder)\b|邮件|日历|密码|账户/.test(t.toLowerCase())) return null;
  if (/^(?:where (?:is|are)|show me|open|restore|use)\b.*\b(?:picture|image|photo|version|one)\b/i.test(t) || /^(?:显示|恢复|打开).*(?:图片|照片|上一张|第一张)/.test(t)) {
    const n = /\b(first|second|third|version\s+\d+)\b/i.exec(t)?.[0].toLowerCase();
    const index = n === 'first' || /第一张/.test(t) ? 0 : n === 'second' ? 1 : n === 'third' ? 2 : n ? Number(n.replace(/\D/g,''))-1 : task.versions.length-1;
    return {kind:'show',prompt:task.prompt,version:task.versions[index]};
  }
  if (!active && !/\b(previous|last|original|that)\s+(?:image|picture|photo)\b|上一张|之前的图/.test(t.toLowerCase())) return null;
  if (/\b(?:email|calendar|password|account|spreadsheet|document|code|settings|reminder)\b|邮件|日历|密码|账户/.test(t.toLowerCase())) return null;
  if (/^(?:please\s+)?(?:draw|generate|create|make)\s+(?:a\s+)?(?:new\s+)?(?:picture|image|photo)\s+of\b/i.test(t)) return null;
  if (/^(?:please\s+)?(?:draw|try|generate|do)\s+(?:it\s+)?again[.!?]*$/i.test(t) || /^(?:再画一张|重画|重新生成)[。！]?$/.test(t)) return {kind:'draw',prompt:task.prompt};
  const missing = /^(?:there (?:is|are) no|没有|缺少)|(?:is|are) missing\b/i.test(t);
  const correction = /^(?:(?:please|can you|could you|you need to)\s+)?(?:modify|edit|fix|correct|change|add|remove|replace|make|regenerate|redraw)\b/i.test(t) || /^(?:请|帮我)?(?:修改|改成|把|加上|添加|去掉|删除|重画)/.test(t);
  if (!missing && !correction) return null;
  if (/^(?:make|change|add|remove)\b/i.test(t) && !/\b(?:it|the|a|an|person|flag|color|background|plane|airplane)\b/i.test(t)) return null;
  const revision = missing ? t.replace(/there (?:is|are) no\s+/gi,'include ').replace(/没有|缺少/g,'加入') : t;
  // Keep original requirements and ordered amendments; latest amendment wins.
  const revisions = [...task.revisions, revision];
  return {kind:'draw',revision,prompt:`${task.original}. Revisions (latest overrides earlier conflicts): ${revisions.join('; ')}`};
}
