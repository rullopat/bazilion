/**
 * What may be captured from a Team tree: everything but credential-shaped paths. These are never
 * captured automatically. Tracked entries may still appear in a change list (the change is real
 * and the operator asked for the repository), but no content is attached; untracked
 * credential-shaped names are withheld entirely and only counted. Nothing else is hidden on a
 * name match (`memory`, `dist`, `build`): hiding legitimate source is the failure this rules
 * against. The Team's memory is not in its tree but in the home (`Paths.teamMemoryDir`).
 */

import type { ReviewScopeReason } from '@bazilion/api-types'

export type { ReviewScopeReason as ScopeReason }

export type ScopeDecision = { included: true } | { included: false; reason: ReviewScopeReason }

const CREDENTIAL_SEGMENTS = new Set(['.ssh', '.gnupg', '.aws', '.docker'])

const CREDENTIAL_BASENAME_PATTERNS: readonly RegExp[] = [
  /^\.env(\..*)?$/,
  /^\.netrc$/,
  /^_netrc$/,
  /^\.npmrc$/,
  /^\.pgpass$/,
  /^\.git-credentials$/,
  /^credentials(\..*)?$/,
  /^secrets(\..*)?$/,
  /^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/,
]

const CREDENTIAL_EXTENSIONS: readonly string[] = [
  '.pem',
  '.key',
  '.p12',
  '.pfx',
  '.jks',
  '.keystore',
  '.kdbx',
  '.ppk',
  '.asc',
]

/** Decide whether one repository-relative path may be captured. */
export function reviewScope(path: string): ScopeDecision {
  // `path` comes from Git, which reports POSIX-style separators and no leading `./`.
  const segments = path.split('/')
  const basename = segments[segments.length - 1] ?? ''

  if (segments.some((segment) => CREDENTIAL_SEGMENTS.has(segment.toLowerCase()))) {
    return { included: false, reason: 'credential_shaped' }
  }
  const lower = basename.toLowerCase()
  if (CREDENTIAL_BASENAME_PATTERNS.some((pattern) => pattern.test(lower))) {
    return { included: false, reason: 'credential_shaped' }
  }
  if (CREDENTIAL_EXTENSIONS.some((extension) => lower.endsWith(extension))) {
    return { included: false, reason: 'credential_shaped' }
  }
  return { included: true }
}
