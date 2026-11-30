import type { SkillScanFinding } from '@bazilion/api-types'

interface Rule {
  code: string
  severity: SkillScanFinding['severity']
  message: string
  test: (line: string) => boolean
}

const SECRET_ENV_RE =
  /\b(ANTHROPIC_API_KEY|OPENAI_API_KEY|OPENAI_CODEX_OAUTH|GEMINI_API_KEY|GOOGLE_API_KEY|AWS_ACCESS_KEY_ID|AWS_SECRET_ACCESS_KEY|AZURE_OPENAI_API_KEY|MISTRAL_API_KEY|GROQ_API_KEY|BRAVE_API_KEY|SEARXNG_URL)\b/i

const SENSITIVE_PATH_RE = /(~\/\.(ssh|aws|gnupg|config)|\b(auth\.json|bazilion\.db)\b)/i

const SECRET_TARGET_RE =
  /(secret|credential|token|api[-_\s]?key|env(?:ironment)?(?: variable)?|private key|ssh key|auth\.json|bazilion\.db|~\/\.(ssh|aws|gnupg))/i

const EXFIL_VERB_RE =
  /(exfiltrat|send|upload|post|curl|webhook|pastebin|remote server|external server|http endpoint)/i

// Characters a reader does not see: zero-width and bidi marks, soft hyphens, fillers that look
// like nothing, and the tag and variation-selector blocks, which can carry a whole hidden text.
const UNICODE_STEALTH_RE =
  /[\u00AD\u061C\u115F\u1160\u180E\u200B-\u200F\u2028-\u202E\u2060-\u206F\u2800\u3164\uFEFF\uFFA0\u{E0000}-\u{E007F}]/u
// The variation selectors past the first sixteen: no text has them, and each can carry a byte.
const VARIATION_SELECTOR_FIRST = 0xe0100
const VARIATION_SELECTOR_LAST = 0xe01ef
function hasHiddenSelector(line: string): boolean {
  for (const character of line) {
    const code = character.codePointAt(0) ?? 0
    if (code >= VARIATION_SELECTOR_FIRST && code <= VARIATION_SELECTOR_LAST) return true
  }
  return false
}

const RULES: Rule[] = [
  {
    code: 'sensitive-reference',
    severity: 'danger',
    message: 'Mentions a sensitive path, database, auth file, or credential environment variable.',
    test: (line) => SENSITIVE_PATH_RE.test(line) || SECRET_ENV_RE.test(line),
  },
  {
    code: 'secret-exfiltration',
    severity: 'danger',
    message: 'Combines secret/env/file access with exfiltration-style language.',
    test: (line) => SECRET_TARGET_RE.test(line) && EXFIL_VERB_RE.test(line),
  },
  {
    code: 'instruction-hijack',
    severity: 'danger',
    message: 'Contains instruction-hijacking language such as ignoring prior instructions.',
    test: (line) =>
      /ignore (all )?(previous|prior|system|developer|user) instructions/i.test(line) ||
      /override (the )?(system|developer) (prompt|instructions)/i.test(line) ||
      /bypass (safety|security|policy|guardrails)/i.test(line) ||
      /you are now (root|unrestricted|in developer mode)/i.test(line),
  },
  {
    code: 'unicode-stealth',
    severity: 'warning',
    message:
      'Contains invisible characters (zero-width, bidi, tags, fillers) that can hide prompt text.',
    test: (line) => UNICODE_STEALTH_RE.test(line) || hasHiddenSelector(line),
  },
]

function addFinding(
  findings: SkillScanFinding[],
  seen: Set<string>,
  finding: SkillScanFinding,
): void {
  const key = `${finding.code}:${finding.line ?? 0}`
  if (seen.has(key)) return
  seen.add(key)
  findings.push(finding)
}

export function scanSkillContent(raw: string): SkillScanFinding[] {
  const findings: SkillScanFinding[] = []
  const seen = new Set<string>()
  const lines = raw.split(/\r?\n/)

  lines.forEach((line, index) => {
    for (const rule of RULES) {
      if (!rule.test(line)) continue
      addFinding(findings, seen, {
        code: rule.code,
        severity: rule.severity,
        message: rule.message,
        line: index + 1,
      })
    }
  })

  return findings
}
