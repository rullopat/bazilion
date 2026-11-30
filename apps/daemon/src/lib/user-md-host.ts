// What the Agents are told about the human, and may rewrite: About you, which every Team reads
// (the `shared` part), and the Team's own notes (the `team` part). The worker calls over IPC and
// the daemon answers through this host, as it does for messaging.
//
// Optimistic concurrency: `get` returns the text plus a short hash of it, and `write` must echo
// that hash in `ifMatch`. When the text moved on meanwhile (another Agent wrote, in this Team or
// another one for About you) the write fails with the new hash, and the caller reads again,
// merges and retries. No locks: one would hold Agents up for whole turns.
//
// Each part is capped at USER_MD_MAX_BYTES, as the web UI's and the CLI's writes are, because
// both are in every turn's instructions.

import { createHash } from 'node:crypto'
import { aboutYouRepo, type BazilionDb, teamRepo } from '../core/index.ts'
import type { Paths } from '../core/paths.ts'
import type {
  UserMdGetResult,
  UserMdHost,
  UserMdPart,
  UserMdWriteResult,
} from '../runtime/index.ts'

export const USER_MD_MAX_BYTES = 12_000

/** Short content hash. 16 hex chars is comfortable headroom against accidental collision. */
function computeEtag(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex').slice(0, 16)
}

const NAMES: Record<UserMdPart, string> = {
  shared: 'the shared USER.md',
  team: "the Team's notes",
}

export function createDbUserMdHost(db: BazilionDb, paths: Paths): UserMdHost {
  /** The part a call means: the shared one unless it says otherwise, where the Team reads it. */
  function target(teamId: string, asked: UserMdPart | undefined) {
    const team = teamRepo.get(db, teamId, paths)
    if (!team) throw new Error(`team not found: ${teamId}`)
    const part: UserMdPart = asked ?? (team.readsAboutYou ? 'shared' : 'team')
    if (part === 'shared' && !team.readsAboutYou) {
      throw new Error(
        'This Team does not read the shared USER.md: what its Agents know about the human is in the Team\'s own notes. Use part "team".',
      )
    }
    return { part, content: part === 'shared' ? aboutYouRepo.get(db).text : team.userMd }
  }

  return {
    get(teamId, asked): UserMdGetResult {
      const { part, content } = target(teamId, asked)
      return { part, content, etag: computeEtag(content) }
    },
    write(teamId, content, ifMatch, asked): UserMdWriteResult {
      const { part, content: current } = target(teamId, asked)
      const currentEtag = computeEtag(current)
      if (currentEtag !== ifMatch) {
        throw new Error(
          `etag mismatch: ${NAMES[part]} changed since you read it. Its etag is now ${currentEtag} (you passed ${ifMatch}). Call user_md_get again for that part, merge your change, and retry.`,
        )
      }
      const bytes = Buffer.byteLength(content, 'utf8')
      if (bytes > USER_MD_MAX_BYTES) {
        throw new Error(
          `${NAMES[part]} would exceed the ${USER_MD_MAX_BYTES}-byte cap (you tried to write ${bytes}). Trim your content or ask the human to shorten it in the web UI.`,
        )
      }
      if (part === 'shared') aboutYouRepo.set(db, content)
      else teamRepo.setUserMd(db, teamId, content)
      return { part, etag: computeEtag(content), totalBytes: bytes }
    },
  }
}

/**
 * The host of one turn: the Team is the Agent's own, whichever one a call names, so that no
 * worker reads another Team's notes, or About you from a Team that leaves it out.
 */
export function createTeamUserMdHost(db: BazilionDb, paths: Paths, teamId: string): UserMdHost {
  const host = createDbUserMdHost(db, paths)
  return {
    get: (_named, part) => host.get(teamId, part),
    write: (_named, content, ifMatch, part) => host.write(teamId, content, ifMatch, part),
  }
}
