// These are effects from a structured plan, never keywords matched against user text.
export const effects = ['launch','open','navigate','search','move','type','key','focus','click','window','submit'] as const;
export type ActionEffect = typeof effects[number];

export function requestedEffects(input: unknown): ActionEffect[] {
  if (input === undefined) return [];
  if (!Array.isArray(input) || input.length > 32 || input.some(e => !effects.includes(e)))
    throw Error('Invalid requested effects');
  return input;
}

const toolEffects: Record<string, ActionEffect> = {
  computer_launch_app:'launch', computer_open:'open', computer_mouse_move:'move',
  computer_keyboard_text:'type', computer_keyboard_key:'key', computer_focus_app:'focus',
  computer_desktop_focus:'focus', computer_gui_click:'click', computer_ui_invoke:'click',
  computer_accessibility_invoke:'click', computer_desktop_control:'window',
  computer_window_control:'window', web_submit_form:'submit',
};

export function toolEffect(name:string):ActionEffect|undefined {
  return Object.hasOwn(toolEffects,name)?toolEffects[name]:undefined;
}

const labels: Record<ActionEffect, [string,string]> = {
  launch:['app launch','启动应用'], open:['opening the item','打开项目'], navigate:['page load','加载网页'],
  move:['cursor position','鼠标位置'], type:['text entry','输入文字'], key:['keystroke','按键'],
  focus:['window focus','窗口焦点'], click:['control activation','激活控件'], window:['window change','窗口更改'],
  submit:['form submission','提交表单'], search:['site search','站内搜索'],
};

// Do not persist tool arguments, typed text or destinations. Match repeated effects
// separately so one successful call cannot satisfy multiple requested operations.
export class ActionEvidence {
  private calls = 0;
  private failures = 0;
  private remaining: ActionEffect[];
  private unverified: string[] = [];
  private verified: ActionEffect[] = [];

  constructor(required: ActionEffect[] = []) { this.remaining = [...required]; }

  snapshot(){
    return {verified:this.verified.slice(-32),pending:this.remaining.slice(),unverified:this.unverified.slice(-32),failures:this.failures,calls:this.calls};
  }

  record(name: string, result: unknown) {
    const r = result as {ok?: boolean; data?: {navigationVerified?: boolean; outcomeVerified?: boolean; verified?: boolean; searchVerified?: boolean}};
    if (!r?.ok) return; // Denied and failed calls are counted by the trace callback.
    this.calls++;
    const data = r.data;
    // A verified site search also proves navigation, but navigation alone
    // never proves the search: a shopping turn that only opened the
    // homepage keeps 'search' pending and cannot pass the gate.
    if (data?.searchVerified === true) {
      for (const done of ['search', 'navigate'] as ActionEffect[]) {
        const at = this.remaining.indexOf(done);
        if (at >= 0) this.remaining.splice(at, 1);
        if (!this.verified.includes(done)) this.verified.push(done);
      }
      return;
    }
    const navigation=name==='computer_open'||name==='web_lookup'||name==='web_current_page';
    const effect = navigation && typeof data?.navigationVerified === 'boolean'
      ? 'navigate' : toolEffect(name);
    const denied = data?.navigationVerified === false || data?.outcomeVerified === false || data?.verified === false;
    if (!effect) {
      if (denied) this.unverified.push(name);
      return;
    }
    const index = this.remaining.indexOf(effect);
    if (index >= 0) this.remaining.splice(index, 1);
    if (!denied && (data?.verified===true || data?.outcomeVerified===true || data?.navigationVerified===true)) this.verified.push(effect);
    else this.unverified.push(effect);
  }
  fail() { this.failures++; }
  issue(chinese: boolean, createdFiles: string[] = []): string | undefined {
    // No pending effects and no tool ran: an information answer stands
    // on its own. The gate must not replace it with a canned failure
    // (owner weather task, 2026-12-17: 'too easy to quit').
    if (!this.calls && !createdFiles.length && !this.remaining.length) return;
    if (!this.calls && !createdFiles.length) return chinese ? '没有工具成功执行，无法确认操作完成。' : 'No tool succeeded. I could not confirm the requested action.';
    if (!this.remaining.length && !this.unverified.length && (createdFiles.length || !this.failures)) return;
    const list = (items: string[]) => items.map(item => Object.hasOwn(labels,item)
      ? labels[item as ActionEffect][chinese ? 1 : 0] : item).join(chinese ? '、' : ', ');
    // A created artifact is real partial success: name it, and do not
    // reject the whole task (or count a recovered retry failure) when
    // only incidental planned effects such as app launch / text entry
    // have no evidence. What is missing is still listed below.
    const parts = createdFiles.length
      ? [(chinese ? '已创建：' : 'Created: ') + createdFiles.join(chinese ? '、' : ', ')]
      : [chinese ? '无法确认整个任务已完成。' : 'I could not verify the whole task.'];
    if (this.verified.length) parts.push((chinese ? '已验证：' : 'Verified: ') + list(this.verified));
    if (this.unverified.length) parts.push((chinese ? '已请求但未验证：' : 'Requested but unverified: ') + list(this.unverified));
    if (this.remaining.length) parts.push((chinese ? '缺少执行证据：' : 'No successful call for: ') + list(this.remaining));
    if (this.failures && !createdFiles.length) parts.push(chinese ? `失败 ${this.failures} 次。` : `${this.failures} failed tool call(s).`);
    return parts.join('\n');
  }
}

// After the one bounded zero-tool correction, a text answer may stand as
// the conversational outcome only when it asks for the missing detail
// (which item, which app, which editor). A declarative answer on an
// action plan with pending effects - above all a completion claim with
// no tool evidence - must still go through the deterministic gate.
export function zeroToolAnswerStands(answer: string, pending: ActionEffect[] = []): boolean {
  if (/[?\uFF1F]/.test(answer)) return true;
  // Real small-model validation (qwen3:1.7b CPU): the planner can label a
  // plain chat reply ("Reply with exactly: OK") as an action; gating the
  // model's declarative answer then replaces a correct reply with a canned
  // failure. The answer stands unless it claims an external action was
  // completed, or substantive effects (search/navigate/launch/open/submit/
  // click) are still pending. Incidental type/key/focus/move effects from
  // a misclassified chat turn do not gate a plain answer.
  const substantive = pending.some(e => ['search','navigate','launch','open','submit','click','window'].includes(e));
  if (substantive) return false;
  return !/\b(opened|launched|started|sent|created|deleted|submitted|clicked|typed|moved|completed|done|finished|searched|found|bought|ordered)\b/i.test(answer)
    && !/(已打开|已启动|已发送|已创建|已删除|已提交|已完成|已搜索|找到了)/.test(answer);
}

// Direct-loop turns have no planner-declared pending effects, so the gate
// above cannot tell a plain answer from a completion claim. This narrower
// check is the evidence-receipt guard for that path: it only fires on a
// declarative claim that an external action already happened (typed,
// opened, sent, created, ...), never on ordinary chat, math, questions,
// negations, or an inline chart/diagram/code artifact the answer itself
// contains. The caller combines it with "no tool ran this turn"; a claim
// backed by a real tool receipt is never flagged here.
const claimVerbs = 'typed|clicked|opened|launched|submitted|deleted|sent|emailed|bought|ordered|booked|installed|downloaded|created|searched';
export function falseCompletionClaim(answer: string): boolean {
  const text = answer.trim();
  if (!text || /[?？]\s*$/.test(text) || text.includes('```')) return false;
  if (new RegExp(`\\b(not|never|n't|unable|could not|cannot|can't)\\b[^.]{0,40}\\b(${claimVerbs})\\b`, 'i').test(text)) return false;
  return new RegExp(`\\b(${claimVerbs})\\b`, 'i').test(text)
    || /\bmoved (the )?(cursor|mouse|pointer|window|file|folder)\b/i.test(text)
    || /(已打开|已启动|已发送|已创建|已删除|已提交|已搜索|已输入|已点击|已移动|已下载|已安装|已购买|已预订)/.test(text);
}
