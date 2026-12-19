import type {
  RepositoryChanges,
  ReviewLimits,
  ReviewUnavailableResponse,
  TeamReviewResponse,
} from '@bazilion/api-types'
import type { BazilionDb } from '../../core/db/client.ts'
import { DomainError } from '../../core/errors.ts'
import type { Paths } from '../../core/paths.ts'
import * as teamRepo from '../../core/repos/teams.ts'
import { type CapturedGit, captureRepositoryGit, findRepositoryRoot } from '../git/capture.ts'
import { ContextDirectory, ContextReadError } from '../git/context-directory.ts'
import { readChangeAuthors } from './authors.ts'
import { attachPatches, listChanges } from './changes.ts'
import { readRepositoryIdentity, resolveComparisonBase } from './identity.ts'

// Daemon-side Git review operations (BAZ-042).
//
// Everything here is read-only. Inspection never stages, commits, checks out, mutates the index or
// runs a repository-configured helper; the shared capture in `lib/git/capture.ts` is the only path
// to Git and applies those protections itself.

/** A review cannot be produced for this Team or repository layout. */
class ReviewUnavailableError extends DomainError {
  readonly reason: ReviewUnavailableResponse['unavailable']['code']
  constructor(reason: ReviewUnavailableResponse['unavailable']['code'], message: string) {
    super(409, message, reason)
    this.reason = reason
  }
}

export function requireTeam(
  db: BazilionDb,
  paths: Paths,
  teamId: string,
): { id: string; path: string } {
  const team = teamRepo.get(db, teamId, paths)
  if (!team) throw new DomainError(404, 'Team not found.')
  return { id: team.id, path: team.path }
}

/**
 * Open a Team workspace, capture its Git metadata and run `fn` inside that capture.
 *
 * The workspace is reached through an fd-pinned `ContextDirectory` (never a path), and everything is
 * released afterwards even when the work fails. `signal` stops it when whoever asked is gone.
 */
export async function withRepository<T>(
  teamDir: string,
  fn: (captured: CapturedGit) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  let directory: ContextDirectory
  try {
    directory = new ContextDirectory(teamDir)
  } catch (error) {
    throw new ReviewUnavailableError(
      'unsupported_layout',
      error instanceof ContextReadError
        ? `This Team's workspace cannot be inspected safely (${error.code}).`
        : 'This Team workspace cannot be inspected.',
    )
  }
  try {
    const root = findRepositoryRoot([directory])
    if (!root) {
      throw new ReviewUnavailableError('not_repository', 'This Team is not a Git repository.')
    }
    // The capture reaches the repository's files through what Linux and macOS give, not Windows.
    if (process.platform === 'win32') {
      throw new ReviewUnavailableError(
        'unsupported_layout',
        'Changes are not reviewed on Windows yet, while Bazilion is in beta there.',
      )
    }
    let captured: CapturedGit
    try {
      captured = await captureRepositoryGit(root, signal)
    } catch (error) {
      // Whoever asked is gone: that says nothing about the repository.
      if (signal?.aborted) throw error
      throw new ReviewUnavailableError(
        'unsupported_layout',
        error instanceof ContextReadError
          ? `This repository layout is not supported (${error.code}).`
          : 'This repository cannot be inspected.',
      )
    }
    try {
      return await fn(captured)
    } finally {
      captured.cleanup()
    }
  } finally {
    directory.close()
  }
}

/**
 * "Changes since baseline" for a Team, against a pinned base.
 *
 * Patches are opt-in: the change list alone is cheap, and a caller that wants only the file list
 * should not pay for (or receive) the content.
 */
export async function readTeamReview(
  db: BazilionDb,
  paths: Paths,
  teamId: string,
  input: {
    base?: string
    patches?: boolean
    patchPath?: string
    limits?: ReviewLimits
    /** Also say which Agent last wrote each changed file. */
    authors?: boolean
    /** Whoever asked going away, which stops the Git commands it runs. */
    signal?: AbortSignal
  } = {},
): Promise<TeamReviewResponse> {
  const team = requireTeam(db, paths, teamId)
  let changes: RepositoryChanges
  try {
    changes = await withRepository(
      team.path,
      async (captured) => {
        const base = await resolveComparisonBase(captured, input.base ?? 'HEAD')
        const identity = await readRepositoryIdentity(captured)
        const listed = await listChanges(captured, base, identity, input.limits)
        return input.patches
          ? attachPatches(captured, listed, input.limits, input.patchPath)
          : listed
      },
      input.signal,
    )
  } catch (error) {
    // A folder that is not a repository is a state of the Team, not a failed request: the
    // Changes view says so, and the browser logs no error each time an Agent is opened.
    if (!(error instanceof ReviewUnavailableError)) throw error
    return { teamId: team.id, unavailable: { code: error.reason, message: error.message } }
  }
  if (!input.authors) return { teamId: team.id, changes }
  const changedPaths = changes.changes.map((change) => change.path)
  return {
    teamId: team.id,
    changes,
    authors: readChangeAuthors(db, paths, team, changedPaths),
  }
}
