// Replacing the bootstrap token: the one in `auth.json` that the local CLI signs in with and
// that the saved secrets are encrypted with. A leaked one is ended this way.
//
// `auth.json` and the database change together or not at all, across a crash at any point:
//
//   1. `auth.json` names both tokens: `token` (the old one) and `next`.
//   2. One database transaction encrypts every secret again with the new token, adds its row,
//      ends the browser sessions of the old one and revokes it.
//   3. `auth.json` names the new token alone.
//
// Cut short between 1 and 3, the file names both, and the daemon's next start keeps the one the
// database holds (`bootstrap` in ctx.ts). The `auth.json` from before is kept in `upgrades/`:
// the copies of the database made before now open with it, not with the new one.

import { chmodSync, copyFileSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type { ReplaceBootstrapTokenResponse } from '@bazilion/api-types'
import {
  passwordReplaced,
  rekeySecrets,
  webSessionRepo,
  webTokenRepo,
  writeAuthTokens,
} from '../core/index.ts'
import { backupsUnderWay } from './backup.ts'
import { getCtx, setAuthToken } from './ctx.ts'
import { updateStatus } from './update.ts'

/** Why the token cannot be replaced right now; null when it can. */
export function replacementRefusal(): string | null {
  // A release that does not start gets the database from before its upgrade back, which goes
  // with the token of that moment.
  if (updateStatus().phase !== 'idle') {
    return 'Bazilion is updating: replace the token once the update is over.'
  }
  if (backupsUnderWay() > 0) {
    return 'A backup is being made, and it must hold the token its database goes with: replace the token once it is done.'
  }
  return null
}

/**
 * Replace the bootstrap token. `keepSession` is the browser session that asked, when one did:
 * it goes on under the new token, and every other session opened with the old one ends.
 */
export function replaceBootstrapToken(
  options: { keepSession?: string | null } = {},
): ReplaceBootstrapTokenResponse {
  const { db, paths, authToken: old } = getCtx()
  const current = webTokenRepo.findActiveByToken(db, old)
  if (current?.kind !== 'bootstrap') {
    throw new Error('auth.json does not hold the bootstrap token of this database')
  }
  const next = webTokenRepo.mint()

  mkdirSync(paths.upgradesDir, { recursive: true, mode: 0o700 })
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const kept = join(paths.upgradesDir, `auth-until-${stamp}.json`)
  copyFileSync(paths.authFile, kept)
  chmodSync(kept, 0o600)

  // The commit must be on disk before `auth.json` forgets the old token.
  const sync = db.raw.query<{ synchronous: number }, []>('PRAGMA synchronous').get()?.synchronous
  let replaced: Omit<ReplaceBootstrapTokenResponse, 'kept'>
  try {
    writeAuthTokens(paths.authFile, { token: old, next })
    db.raw.exec('PRAGMA synchronous = FULL')
    replaced = db.raw.transaction(() => {
      const counts = rekeySecrets(db, old, next)
      const created = webTokenRepo.create(db, current.label, { kind: 'bootstrap', token: next })
      if (options.keepSession) {
        webSessionRepo.moveToToken(db, options.keepSession, current.id, created.meta.id)
      }
      const sessionsEnded = webSessionRepo.revokeForToken(db, current.id)
      webTokenRepo.revoke(db, current.id)
      return { token: created.meta, sessionsEnded, ...counts }
    })()
  } catch (error) {
    // Nothing changed in the database: the file names the old token alone again.
    try {
      writeAuthTokens(paths.authFile, { token: old, next: null })
    } catch {
      // The next start settles it: the database holds the old one.
    }
    rmSync(kept, { force: true })
    throw error
  } finally {
    if (sync !== undefined) db.raw.exec(`PRAGMA synchronous = ${sync}`)
  }

  // Committed. Whoever still holds the old token in this process reads the secrets with the new.
  passwordReplaced(db, old, next)
  setAuthToken(next)
  try {
    writeAuthTokens(paths.authFile, { token: next, next: null })
  } catch (error) {
    throw new Error(
      `The token was replaced, but ${paths.authFile} could not be written ` +
        `(${error instanceof Error ? error.message : String(error)}). ` +
        'Restart Bazilion: it finishes the replacement when it starts.',
    )
  }
  return { ...replaced, kept }
}
