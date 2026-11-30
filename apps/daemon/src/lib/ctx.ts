import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  type BazilionDb,
  initSchema,
  openDb,
  type Paths,
  readAuthFile,
  resolvePaths,
  triggerDispatchRepo,
  webTokenRepo,
  writeAuthTokens,
} from '../core/index.ts'
import { recoverInterrupted as recoverInterruptedQueue } from '../core/repos/user-queue.ts'
import {
  type ApprovedLessons,
  keepApprovedLessons,
  readApprovedLessons,
} from './approved-lessons.ts'
import { moveOldFilesIntoSoul } from './soul-only.ts'

let _db: BazilionDb | null = null
let _paths: Paths | null = null
let _authToken: string | null = null

export const INCOMPATIBLE_BOOTSTRAP_IDENTITY_MESSAGE =
  'Bazilion cannot start because auth.json does not match an active bootstrap credential in ' +
  'bazilion.db. Preserve the entire Bazilion home directory as a filesystem backup first, ' +
  'keeping bazilion.db and auth.json together. Then perform the reset with ' +
  '`bazilion uninstall --yes` (from the repository root of a source checkout: ' +
  '`pnpm tsx apps/cli/src/index.ts uninstall --yes`) and start Bazilion again. ' +
  'Use `--all` only if you also want to remove installed skills.'

export class IncompatibleBootstrapIdentityError extends Error {
  constructor() {
    super(INCOMPATIBLE_BOOTSTRAP_IDENTITY_MESSAGE)
    this.name = 'IncompatibleBootstrapIdentityError'
  }
}

export interface DaemonCtx {
  db: BazilionDb
  paths: Paths
  /**
   * Plaintext bootstrap token from `auth.json`. Used to derive the encryption
   * key for the `secrets` table — `mergeSecretsIntoEnv(db, ctx.authToken)`.
   * It changes when the token is replaced; a caller that kept the one from before still reads
   * and writes the secrets (`passwordReplaced` in core/repos/secrets.ts).
   */
  authToken: string
}

/**
 * A home made before 0.69.0 got the mode of any new folder, so the other users of the computer
 * could list it and read what is not closed file by file (Agent documents, Team workspaces,
 * skills). Close it to them. A home that is the user's own home directory is left as it is.
 */
function closeToOthers(home: string): void {
  if (resolve(home) === resolve(homedir())) return
  try {
    const mode = statSync(home).mode & 0o777
    if ((mode & 0o077) === 0) return
    chmodSync(home, 0o700)
    console.log(
      `bazilion closed ${home} to the other users of this computer ` +
        `(its mode was ${mode.toString(8)}, and is now 700)`,
    )
  } catch (error) {
    console.warn(
      `bazilion could not close ${home} to the other users of this computer: ` +
        `${error instanceof Error ? error.message : String(error)}`,
    )
  }
}

/**
 * Whether `token` is the bootstrap token the database holds. The query works on every schema
 * version so far, as backup restore's check does, and never records use.
 */
function isBootstrapToken(db: BazilionDb, token: string): boolean {
  try {
    const row = db.raw
      .query<{ ok: number }, [string]>(
        "SELECT 1 AS ok FROM web_tokens WHERE token_hash = ? AND kind = 'bootstrap' AND revoked_at IS NULL",
      )
      .get(webTokenRepo.hashToken(token))
    return row !== null
  } catch {
    return false
  }
}

/**
 * One-shot first-run bootstrap. Idempotent: every step skips itself when its
 * artifact already exists. Mints the bootstrap web_tokens row + writes the
 * plaintext into auth.json only when neither half of that identity exists.
 */
function bootstrap(paths: Paths): { db: BazilionDb; authToken: string } {
  // Transcripts, token hashes and the encrypted secrets are the owner's alone.
  mkdirSync(paths.home, { recursive: true, mode: 0o700 })
  closeToOthers(paths.home)

  // auth.json is both the plaintext bootstrap credential and the PBKDF2 seed
  // for encrypted DB rows. Treat it and bazilion.db as an inseparable pair:
  // silently recreating either half can lock the operator out or make stored
  // secrets unreadable. This check runs before opening/mutating SQLite or
  // recreating reset-tier directories.
  const databaseExists = existsSync(paths.db)
  const authFileExists = existsSync(paths.authFile)
  if (databaseExists !== authFileExists) {
    throw new IncompatibleBootstrapIdentityError()
  }

  for (const d of [paths.profilesDir, paths.agentsDir, paths.skillsDir, paths.teamsDir]) {
    mkdirSync(d, { recursive: true })
  }

  const db = openDb(paths.db)
  // SQLite gives the -wal and -shm files the database file's mode.
  if (!databaseExists) chmodSync(paths.db, 0o600)
  try {
    let existingAuthToken: string | null = null
    // A replacement of the token that was cut short (`lib/bootstrap-token.ts`): the file names
    // both, and the database says which one holds.
    let unsettled: 'replaced' | 'kept' | null = null
    if (authFileExists) {
      try {
        const auth = readAuthFile(paths.authFile)
        existingAuthToken = auth.token
        if (auth.next !== undefined) {
          unsettled = isBootstrapToken(db, auth.next) ? 'replaced' : 'kept'
          if (unsettled === 'replaced') existingAuthToken = auth.next
        }
      } catch {
        throw new IncompatibleBootstrapIdentityError()
      }
    }
    const token = existingAuthToken
    let approvedLessons: ApprovedLessons[] = []
    const schema = initSchema(db, {
      copyDir: paths.upgradesDir,
      // Upgrade only a database that auth.json belongs to. The query works on every schema version
      // so far, as backup restore's check does.
      beforeUpgrade: () => {
        if (token === null || !isBootstrapToken(db, token)) {
          throw new IncompatibleBootstrapIdentityError()
        }
        // An upgrade from before 0.66.0 drops reviewed learning: its lessons go to SOUL.md.
        approvedLessons = readApprovedLessons(db)
      },
    })
    if (schema.kind === 'upgraded') {
      keepApprovedLessons(paths, approvedLessons)
      console.log(
        `bazilion upgraded the database from schema ${schema.from} to ${schema.to}; ` +
          `the database as it was is kept at ${schema.copy}`,
      )
    }

    // When both artifacts existed at entry, validate the plaintext credential against the active
    // bootstrap row before touching anything else (an upgrade checked it first, above). The
    // lookup is read-only and never records use.
    if (existingAuthToken !== null) {
      const bootstrap = webTokenRepo.findActiveByToken(db, existingAuthToken)
      if (bootstrap?.kind !== 'bootstrap') {
        throw new IncompatibleBootstrapIdentityError()
      }
      if (unsettled) {
        writeAuthTokens(paths.authFile, { token: existingAuthToken, next: null })
        console.log(
          unsettled === 'replaced'
            ? 'bazilion finished replacing the bootstrap token, which a stop had cut short'
            : 'bazilion kept the bootstrap token: its replacement was cut short before it took effect',
        )
      }
    }
    // What a cut-short write of auth.json left beside it holds a token.
    for (const name of readdirSync(paths.home)) {
      if (/^auth\.json\.\d+\.partial$/.test(name)) rmSync(join(paths.home, name), { force: true })
    }

    // An Agent home or template from before 0.67.0 still has AGENTS.md and TOOLS.md.
    moveOldFilesIntoSoul(paths)

    // Work a daemon stop cut short fails and is not run again: a trigger run, a follow-up (whose
    // queue is paused).
    triggerDispatchRepo.failInterrupted(db)
    recoverInterruptedQueue(db)

    if (existingAuthToken === null) {
      const created = webTokenRepo.create(db, 'bootstrap', { kind: 'bootstrap' })
      writeFileSync(paths.authFile, `${JSON.stringify({ token: created.token }, null, 2)}\n`, {
        mode: 0o600,
      })
      chmodSync(paths.authFile, 0o600)
      console.log(`bazilion auto-bootstrapped at ${paths.home}`)
      console.log(`bootstrap token written to ${paths.authFile}`)
      return { db, authToken: created.token }
    }

    return { db, authToken: existingAuthToken }
  } catch (error) {
    try {
      db.close()
    } catch {
      // Preserve the original startup error; the entry point will still exit.
    }
    throw error
  }
}

export function getCtx(): DaemonCtx {
  if (!_paths) _paths = resolvePaths()
  if (!_db || _authToken === null) {
    const result = bootstrap(_paths)
    _db = result.db
    _authToken = result.authToken
  }
  return { db: _db, paths: _paths, authToken: _authToken }
}

/** The bootstrap token was replaced (`lib/bootstrap-token.ts`): the one to hand out from now on. */
export function setAuthToken(token: string): void {
  _authToken = token
}

/**
 * Synchronously close the process-owned SQLite handle during final daemon
 * shutdown. Callers must exit immediately afterward; background services keep
 * references to this process-lifetime context and are not restartable in situ.
 */
export function closeCtxForShutdown(): void {
  if (!_db) return
  _db.close()
  _db = null
  _authToken = null
}
