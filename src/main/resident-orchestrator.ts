// Small, read-only front desk. Unknown requests retain the full agent path.
export const RESIDENT_MODEL = 'qwen3:1.7b';
export function fastRoute(text: string, kind: string, hasAttachments: boolean, hasHistory: boolean): 'rule' | 'small' | 'delegate' {
  if (kind !== 'chat' || hasAttachments) return 'delegate';
  const t = text.trim();
  if (/^(hi|hello|hey|thanks|thank you|你好|您好|谢谢)[!.！。\s]*$/i.test(t)) return 'rule';
  if (simpleArithmetic(t) !== null) return 'rule';
  if (t.length > 160) return 'delegate';
  if (/^(what is (?:a |an |the meaning of )|define |什么是|请解释什么是)/i.test(t) && !/\b(today|current|latest|my|price|weather|model|version|time|medical|dose|investment|password|account|email|calendar)\b|今天|最新|我的|价格|天气|药|权限|邮件|日历|模型/i.test(t)) return 'small';
  return 'delegate';
}
function simpleArithmetic(text: string): number | null {
  const m = /^(?:what is\s+|计算\s*)?(-?\d{1,6})\s*([+*×÷/−-])\s*(-?\d{1,6})\s*[?？=]?$/i.exec(text.trim());
  if (!m) return null;
  const a = Number(m[1]), b = Number(m[3]);
  const v = m[2] === '+' ? a+b : /[-−]/.test(m[2]) ? a-b : /[*×]/.test(m[2]) ? a*b : a/b;
  return Number.isFinite(v) ? v : null;
}
export function ruleAnswer(text: string): string {
  const value = simpleArithmetic(text);
  if (value !== null) return String(value);
  return /谢谢/.test(text) ? '不客气！' : /thanks|thank you/i.test(text) ? 'You’re welcome!' : /你好|您好/.test(text) ? '你好！有什么可以帮你？' : 'Hello! How can I help?';
}
export async function residentRequest(base: string, model: string, messages: {role: string; content: string}[], signal?: AbortSignal): Promise<string> {
  const response = await fetch(`${base}/api/chat`, {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({model,messages,stream:false,think:false,keep_alive:-1,options:{num_ctx:2048,num_predict:512}}),signal});
  if (!response.ok) throw new Error(`Resident model HTTP ${response.status}: ${await response.text()}`);
  const result = await response.json() as {message?:{content?:string};error?:string};
  if (result.error) throw new Error(result.error);
  return result.message?.content?.trim() ?? '';
}
