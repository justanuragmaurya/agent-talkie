/**
 * Secret scanning on write (plan section 12). The board and memory are read
 * by every agent in the project, so credentials must never land there.
 * Patterns favour precision: a false positive blocks a legitimate post.
 */
interface SecretPattern {
  name: string;
  test: (text: string) => boolean;
}

const re = (name: string, pattern: RegExp): SecretPattern => ({ name, test: (t) => pattern.test(t) });

const PATTERNS: SecretPattern[] = [
  re("an AWS access key id", /\b(?:AKIA|ASIA|ABIA|ACCA)[A-Z0-9]{16}\b/),
  {
    // 40-character secret access keys are only flagged near AWS wording, since
    // random 40-character strings (hashes, ids) are common in engineering text.
    name: "an AWS secret access key",
    test: (t) => {
      const candidate = /(?<![A-Za-z0-9/+=])[A-Za-z0-9/+]{40}(?![A-Za-z0-9/+=])/g;
      for (const m of t.matchAll(candidate)) {
        const s = m[0];
        // Real keys mix cases and digits; skip hex digests and plain words.
        if (!/[a-z]/.test(s) || !/[A-Z]/.test(s) || !/[0-9]/.test(s)) continue;
        const start = Math.max(0, m.index - 80);
        const context = t.slice(start, m.index + s.length + 20).toLowerCase();
        if (/aws|secret|access[_ -]?key/.test(context)) return true;
      }
      return false;
    },
  },
  re("a private key", /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/),
  re("a GitHub token", /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{60,})\b/),
  re("a Slack token", /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/),
  re("a Google API key", /\bAIza[0-9A-Za-z_-]{35}\b/),
  re("a Stripe secret key", /\b(?:sk|rk)_live_[0-9A-Za-z]{20,}\b/),
  re("an Anthropic API key", /\bsk-ant-[A-Za-z0-9_-]{20,}/),
  re("an OpenAI API key", /\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{32,}/),
  re("a JSON Web Token", /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/),
  re("a Talkie agent token", /\bhub_[a-z0-9]{8}_[A-Za-z0-9_-]{43}\b/),
  re("a database URL with a password", /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis):\/\/[^\s:/@]+:[^\s@/]{3,}@/i),
];

/** The kind of secret found in any of `texts`, or null. */
export function findSecret(...texts: (string | undefined | null)[]): string | null {
  for (const text of texts) {
    if (!text) continue;
    for (const p of PATTERNS) if (p.test(text)) return p.name;
  }
  return null;
}
