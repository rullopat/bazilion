// Auth / secrets entry points keyed off the bootstrap `auth.json` file.
//
// `auth.json` carries one mandatory field — `token` — written by the daemon's
// first-run bootstrap. The daemon uses it as the PBKDF2 seed for the `secrets`
// table; the CLI uses it as the bearer for loopback HTTP. CLI-side `remote`
// overrides (set by `bazilion login`) coexist in the same file. While the token is being replaced
// (`lib/bootstrap-token.ts`) the file also names the one that takes over, as `next`.

import {
  closeSync,
  existsSync,
  fsyncSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeSync,
} from 'node:fs'
import { dirname } from 'node:path'
import { isAgentSecretKey } from './agent-secrets.ts'
import type { BazilionDb } from './db/client.ts'
import {
  CHROME_EXTENSION_CONNECTED_KEY,
  HOME_CLOSED_KEY,
  MEMORY_MODELS_GONE_KEY,
  MODEL_WINDOWS_KEY,
  openConfig,
  PROVIDER_CHECKS_KEY,
} from './repos/config.ts'
import { openSecrets } from './repos/secrets.ts'
import { findFieldByEnvVar } from './services.ts'

export interface AuthFile {
  token: string
  /**
   * Only while the token is being replaced: the one that takes over. Which of the two holds is
   * what the database says (the active bootstrap row); the daemon settles it when it starts.
   */
  next?: string
  remote?: { server: string; token: string } | null
}

/**
 * Read `auth.json` and return the parsed contents. Throws when missing or
 * malformed — callers should treat that as "bazilion not initialized."
 */
export function readAuthFile(authFile: string): AuthFile {
  if (!existsSync(authFile)) {
    throw new Error(
      `${authFile} not found. Start Bazilion (\`bazilion dashboard\`): it makes the home on its first start.`,
    )
  }
  const raw = readFileSync(authFile, 'utf8')
  const parsed = JSON.parse(raw) as Partial<AuthFile>
  if (typeof parsed.token !== 'string' || !parsed.token) {
    throw new Error(`${authFile} is missing the "token" field`)
  }
  return {
    token: parsed.token,
    ...(typeof parsed.next === 'string' && parsed.next ? { next: parsed.next } : {}),
    remote: parsed.remote ?? null,
  }
}

function syncPath(path: string): void {
  let fd: number | undefined
  try {
    fd = openSync(path, 'r')
    fsyncSync(fd)
  } catch {
    // A directory cannot be synced everywhere; the rename itself is what readers see.
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

/**
 * Set the tokens of `auth.json` and keep whatever else it holds (`remote`). Written beside its
 * place, synced and renamed, so that a reader, or a power cut, sees the file before or after,
 * never half of it. `next: null` takes that field away.
 */
export function writeAuthTokens(link: string, tokens: { token: string; next: string | null }) {
  // A file that is a link (a dotfile manager's) is written where it points: replacing the link
  // would leave its target with a token that no longer holds.
  const authFile = realpathSync(link)
  const held = JSON.parse(readFileSync(authFile, 'utf8')) as Record<string, unknown>
  const { next: _next, ...rest } = held
  const value = {
    ...rest,
    token: tokens.token,
    ...(tokens.next === null ? {} : { next: tokens.next }),
  }
  const partial = `${authFile}.${process.pid}.partial`
  try {
    const fd = openSync(partial, 'w', 0o600)
    try {
      writeSync(fd, `${JSON.stringify(value, null, 2)}\n`)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    renameSync(partial, authFile)
  } catch (error) {
    // It holds a token, and may sit beside a link's target, where the start's cleanup of the
    // home does not look.
    rmSync(partial, { force: true })
    throw error
  }
  syncPath(dirname(authFile))
}

/**
 * Merge plaintext config + decrypted secrets + process env into a single
 * env-shaped record. Precedence (low → high): config → secrets → env. The
 * caller supplies the bootstrap `password` (typically `readAuthFile().token`)
 * because the secrets table is encrypted with it. A secret that does not
 * decrypt (corrupt row, other password) is left out. The record of provider
 * tests is state, not a setting, and stays out, as do the secrets of single Agents.
 */
export function mergeSecretsIntoEnv(
  db: BazilionDb,
  password: string,
  env: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  // Daemon state kept as JSON is not a setting a process reads from its environment.
  const {
    [PROVIDER_CHECKS_KEY]: _checks,
    [MODEL_WINDOWS_KEY]: _windows,
    [HOME_CLOSED_KEY]: _closed,
    [CHROME_EXTENSION_CONNECTED_KEY]: _extension,
    [MEMORY_MODELS_GONE_KEY]: _models,
    ...config
  } = openConfig(db).getAll()
  // An Agent's own secrets reach only that Agent's turns (`agent-secrets.ts`).
  const secrets = Object.fromEntries(
    Object.entries(openSecrets(db, password).getAll()).filter(([key]) => !isAgentSecretKey(key)),
  )
  // A setting the owner was asked for holds against an empty variable of the same name
  // (`NAME=` in a shell or a unit file): empty would otherwise mean its fallback.
  const environment = Object.fromEntries(
    Object.entries(env).filter(
      ([key, value]) => value !== '' || !(key in config) || !findFieldByEnvVar(key)?.asked,
    ),
  )
  return { ...config, ...secrets, ...environment }
}
