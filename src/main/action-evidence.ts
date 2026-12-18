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
  launch:['app launch','\u542f\u52a8\u5e94\u7528'], open:['opening the item','\u6253\u5f00\u9879\u76ee'], navigate:['page load','\u52a0\u8f7d\u7f51\u9875'],
  move:['cursor position','\u9f20\u6807\u4f4d\u7f6e'], type:['text entry','\u8f93\u5165\u6587\u5b57'], key:['keystroke','\u6309\u952e'],
  focus:['window focus','\u7a97\u53e3\u7126\u70b9'], click:['control activation','\u6fc0\u6d3b\u63a7\u4ef6'], window:['window change','\u7a97\u53e3\u66f4\u6539'],
  submit:['form submission','\u63d0\u4ea4\u8868\u5355'], search:['site search','\u7ad9\u5185\u641c\u7d22'],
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
    if (!this.calls && !createdFiles.length) return chinese ? '\u6ca1\u6709\u5de5\u5177\u6210\u529f\u6267\u884c，\u65e0\u6cd5\u786e\u8ba4\u64cd\u4f5c\u5b8c\u6210。' : 'No tool succeeded. I could not confirm the requested action.';
    if (!this.remaining.length && !this.unverified.length && (createdFiles.length || !this.failures)) return;
    const list = (items: string[]) => items.map(item => Object.hasOwn(labels,item)
      ? labels[item as ActionEffect][chinese ? 1 : 0] : item).join(chinese ? '、' : ', ');
    // A created artifact is real partial success: name it, and do not
    // reject the whole task (or count a recovered retry failure) when
    // only incidental planned effects such as app launch / text entry
    // have no evidence. What is missing is still listed below.
    const parts = createdFiles.length
      ? [(chinese ? '\u5df2\u521b\u5efa：' : 'Created: ') + createdFiles.join(chinese ? '、' : ', ')]
      : [chinese ? '\u65e0\u6cd5\u786e\u8ba4\u6574\u4e2a\u4efb\u52a1\u5df2\u5b8c\u6210。' : 'I could not verify the whole task.'];
    if (this.verified.length) parts.push((chinese ? '\u5df2\u9a8c\u8bc1：' : 'Verified: ') + list(this.verified));
    if (this.unverified.length) parts.push((chinese ? '\u5df2\u8bf7\u6c42\u4f46\u672a\u9a8c\u8bc1：' : 'Requested but unverified: ') + list(this.unverified));
    if (this.remaining.length) parts.push((chinese ? '\u7f3a\u5c11\u6267\u884c\u8bc1\u636e：' : 'No successful call for: ') + list(this.remaining));
    if (this.failures && !createdFiles.length) parts.push(chinese ? `\u5931\u8d25 ${this.failures} \u6b21。` : `${this.failures} failed tool call(s).`);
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
    && !/(\u5df2\u6253\u5f00|\u5df2\u542f\u52a8|\u5df2\u53d1\u9001|\u5df2\u521b\u5efa|\u5df2\u5220\u9664|\u5df2\u63d0\u4ea4|\u5df2\u5b8c\u6210|\u5df2\u641c\u7d22|\u627e\u5230\u4e86)/.test(answer);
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
    || /(\u5df2\u6253\u5f00|\u5df2\u542f\u52a8|\u5df2\u53d1\u9001|\u5df2\u521b\u5efa|\u5df2\u5220\u9664|\u5df2\u63d0\u4ea4|\u5df2\u641c\u7d22|\u5df2\u8f93\u5165|\u5df2\u70b9\u51fb|\u5df2\u79fb\u52a8|\u5df2\u4e0b\u8f7d|\u5df2\u5b89\u88c5|\u5df2\u8d2d\u4e70|\u5df2\u9884\u8ba2)/.test(text);
}
