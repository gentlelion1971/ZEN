// Deterministic detection of access challenges (CAPTCHA, MFA, login walls).
// ZEN must never try to solve or bypass these. When one is observed, the
// caller reports it honestly and hands the visible browser to the user via
// Take over; the session stays alive so work can resume afterwards.
export type AccessChallenge = 'captcha' | 'mfa' | 'login';

const PATTERNS: { kind: AccessChallenge; pattern: RegExp }[] = [
  { kind: 'captcha', pattern: /\b(captcha|recaptcha|hcaptcha|turnstile)\b/i },
  { kind: 'captcha', pattern: /verify (that )?you are (a )?human|are you a robot|i'?m not a robot|security check|unusual traffic|automated queries/i },
  { kind: 'mfa', pattern: /two[- ]factor|multi[- ]factor|authenticator app|verification code|one[- ]time (code|passcode)|enter the code (we|sent)/i },
  { kind: 'login', pattern: /(sign|log) in to continue|please (sign|log) in|login required|you must be logged in|session (has )?expired.*(sign|log) in/i },
];

export function detectAccessChallenge(title: string, text: string): AccessChallenge | null {
  const haystack = `${title}\n${text.slice(0, 4000)}`;
  for (const { kind, pattern } of PATTERNS) {
    if (pattern.test(haystack)) return kind;
  }
  return null;
}

export function accessChallengeMessage(kind: AccessChallenge): string {
  const what = kind === 'captcha'
    ? 'a human-verification (CAPTCHA) check'
    : kind === 'mfa'
      ? 'a two-factor / verification-code step'
      : 'a sign-in step';
  return `This page is showing ${what}. ZEN will not solve or bypass it. ` +
    'Use Take over in the browser controls to complete it yourself, then Resume and ask again.';
}
