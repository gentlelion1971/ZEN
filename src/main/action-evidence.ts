// Keep arguments, typed text and URLs out of the evidence ledger.
export class ActionEvidence {
  private calls = 0;
  private failures = 0;
  private unverified = new Set<string>();
  record(name: string, result: unknown) {
    const r = result as {ok?: boolean; data?: {navigationVerified?: boolean; outcomeVerified?: boolean; verified?: boolean}};
    if (!r?.ok) return; // Failures, including denied calls, arrive through the trace callback.
    this.calls++;
    if (r.data?.navigationVerified === false || r.data?.outcomeVerified === false ||
        (['computer_launch_app','computer_open','computer_mouse_move','computer_keyboard_text','computer_keyboard_key'].includes(name)
         && r.data?.verified !== true && r.data?.navigationVerified !== true && r.data?.outcomeVerified !== true)) {
      this.unverified.add(name);
    }
  }
  fail() { this.failures++; }
  issue(chinese: boolean): string | undefined {
    if (!this.calls) return chinese ? '没有工具成功执行，无法确认操作完成。' : 'No tool succeeded. I could not confirm the requested action.';
    if (this.failures || this.unverified.size) {
      const summary = chinese
        ? `工具返回成功 ${this.calls} 次，失败 ${this.failures} 次。无法确认整个任务已完成。`
        : `${this.calls} tool call(s) succeeded and ${this.failures} failed. I could not verify the whole task.`;
      return this.unverified.size ? summary + (chinese ? ' 未验证：' : ' Unverified steps: ') + [...this.unverified].join(', ') : summary;
    }
  }
}
