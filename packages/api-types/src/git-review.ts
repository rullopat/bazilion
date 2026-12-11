// Git change review of a Team workspace: the changes since a pinned base, and file feedback.

import type { UserQueueItem } from './user-queue.ts'

/** Machine-readable issue codes. Messages are for operators and never embed host paths. */
export type ReviewIssueCode = 'invalid_base' | 'unknown_base' | 'git_output_limit' | 'file_limit'

export interface ReviewIssue {
  code: ReviewIssueCode
  message: string
}

/** Why a path may not be captured. */
export type ReviewScopeReason = 'bazilion_state' | 'credential_shaped'

export interface RepositoryIdentity {
  /** Current branch name, or null when HEAD is detached. */
  branch: string | null
  /** Commit HEAD points at, or null when the branch is unborn. */
  head: string | null
  headState: 'branch' | 'detached' | 'unborn'
}

/**
 * A comparison point pinned to a concrete commit. `resolvedOid` is the only value a comparison may
 * use; `requestedRef` records what was asked for, so a moved branch tip cannot rewrite a review.
 */
export interface PinnedBase {
  requestedRef: string
  resolvedOid: string
}

/** Bounds applied to a review. */
export interface ReviewLimits {
  files: number
  fileBytes: number
  totalBytes: number
  /** Rendered patch cap per file; a longer diff is cut and marked truncated. */
  patchBytes: number
}

/** 1,000 files, 1 MiB per file diff, 16 MiB of diff text in total. */
export const REVIEW_LIMITS: ReviewLimits = {
  files: 1000,
  fileBytes: 1024 * 1024,
  totalBytes: 16 * 1024 * 1024,
  patchBytes: 256 * 1024,
}

export type ReviewChangeStatus =
  | 'added'
  | 'modified'
  | 'deleted'
  | 'renamed'
  | 'copied'
  | 'type_changed'
  | 'unmerged'
  | 'untracked'
  | 'unknown'

/** Why an entry carries no diff text. Never a silent omission. */
export type ContentOmission = 'excluded' | 'binary' | 'too_large' | 'total_limit' | 'unavailable'

export interface ReviewChange {
  /** Repository-relative path, destination side for renames. */
  path: string
  /** Source path for a rename or copy, otherwise null. */
  previousPath: string | null
  status: ReviewChangeStatus
  binary: boolean
  addedLines: number | null
  deletedLines: number | null
  /** Unified diff text, or null when content was omitted or not requested. */
  patch: string | null
  patchTruncated: boolean
  contentOmitted: ContentOmission | null
  /** Set when the path was refused by scope policy. */
  excludedReason: ReviewScopeReason | null
}

/** "Changes since baseline": the pinned base compared against the working tree. */
export interface RepositoryChanges {
  base: PinnedBase
  identity: RepositoryIdentity
  changes: ReviewChange[]
  /** True when the change list itself was cut by the file limit. */
  truncated: boolean
  /**
   * What was left out of the list, so an omission is never invisible: new files with
   * credential-shaped names are counted, never named. A listed file whose content is withheld
   * says so itself (`excludedReason`).
   */
  withheld: { untracked: number }
  issues: ReviewIssue[]
}

/**
 * What a change list does not show, a sentence each, for the web UI and the CLI alike: the listed
 * files whose content is withheld, by why, and the new files that are only counted.
 */
export function withheldNotes(changes: RepositoryChanges): string[] {
  const count = (reason: ReviewScopeReason) =>
    changes.changes.filter((change) => change.excludedReason === reason).length
  const memory = count('bazilion_state')
  const credentials = count('credential_shaped')
  const unlisted = changes.withheld.untracked
  const notes: string[] = []
  if (memory === 1) notes.push("1 file belongs to the Team's memory: its content is not shown.")
  if (memory > 1)
    notes.push(`${memory} files belong to the Team's memory: their content is not shown.`)
  if (credentials === 1)
    notes.push('1 file has a name that looks like a credential: its content is not shown.')
  if (credentials > 1)
    notes.push(
      `${credentials} files have names that look like credentials: their content is not shown.`,
    )
  if (unlisted === 1) notes.push('1 new file whose name looks like a credential is not listed.')
  if (unlisted > 1)
    notes.push(`${unlisted} new files whose names look like credentials are not listed.`)
  return notes
}

/**
 * The Agent whose turn last wrote a changed file with a file tool (`write`, `edit`). A change made
 * by a shell command has no author here.
 */
export interface ReviewChangeAuthor {
  agentId: string
  agentName: string
  /** The conversation the write happened in. */
  conversationId: string
  /** When the write happened (epoch ms). */
  at: number
}

export interface RepositoryReviewResponse {
  teamId: string
  changes: RepositoryChanges
  /** With `authors=1`: the last Agent to write each changed path, keyed by path. */
  authors?: Record<string, ReviewChangeAuthor>
}

/** Why a Team has no review: its folder is not a Git repository, or not one that can be read. */
export interface ReviewUnavailableResponse {
  teamId: string
  unavailable: { code: 'not_repository' | 'unsupported_layout'; message: string }
}

/** `GET /api/teams/:id/review`: the review, or why there is none (not an error: 200 either way). */
export type TeamReviewResponse = RepositoryReviewResponse | ReviewUnavailableResponse

/** One comment of a review: about a changed file, or about one line of it. */
export interface ReviewFeedbackComment {
  /** A path changed since the base. */
  path: string
  /** Line of the file as it is now (1-based). */
  line?: number
  note?: string
}

/** Queue review feedback for a Team member: every comment in one message. */
export interface ReviewFeedbackRequest {
  agentId: string
  comments: ReviewFeedbackComment[]
  /** A note about the review as a whole. */
  note?: string
  /** Comparison base the operator is reviewing (default HEAD). */
  base?: string
}

export interface ReviewFeedbackResponse {
  /** The exact message that was queued for the Agent. */
  message: string
  item: UserQueueItem
}
