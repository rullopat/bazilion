// Encrypted secrets store, backed by the `secrets` table.
//
// Layout: one row per env-var-shaped key (`ANTHROPIC_API_KEY`,
// `OPENAI_CODEX_OAUTH`, …). Each value is an AES-256-GCM envelope (salt +
// iv + tag + data, hex-encoded JSON), with the key derived from the
// bootstrap token via PBKDF2-SHA256 (100k iterations).
//
// Why encrypt at all when the password lives in `~/.bazilion/auth.json`
// next to the DB? It is defense against accidental exposure (cat'd dumps,
// screenshares, naive backups), not against an attacker with filesystem
// read. Anyone who can read both files wins.
//
// Caching: PBKDF2 is deliberately slow and blocks the event loop, while every
// turn and chat-history load decrypts every row (to merge and redact secrets).
// `deriveKey` therefore runs PBKDF2 once per (password, salt) pair and keeps
// the key in memory. Each write draws a fresh salt, so the cache never needs
// invalidating; it is only bounded.
//
// Replacing the bootstrap token (`lib/bootstrap-token.ts`) encrypts every row again with the new
// one. Code that started before then (a turn, the Telegram bot, a token refresh in flight) still
// holds the old password: for the rest of the process, a store opened with it reads and writes
// with the one that took its place.

import { createCipheriv, createDecipheriv, pbkdf2Sync, randomBytes } from 'node:crypto'
import type { BazilionDb } from '../db/client.ts'

const ALGORITHM = 'aes-256-gcm'
const KEY_LEN = 32
const ITERATIONS = 100_000
const DIGEST = 'sha256'

interface EncryptedEnvelope {
  salt: string
  iv: string
  tag: string
  data: string
}

const derivedKeys = new Map<string, Buffer>()

/** Per database: the passwords this process replaced, each with the one that took its place. */
const replacedPasswords = new WeakMap<BazilionDb, Map<string, string>>()

/** The password the rows of `db` are encrypted with now, for a caller that holds `password`. */
function passwordNow(db: BazilionDb, password: string): string {
  const replaced = replacedPasswords.get(db)
  if (!replaced) return password
  let now = password
  for (let next = replaced.get(now); next !== undefined; next = replaced.get(now)) now = next
  return now
}

/** After `rekeySecrets` has been committed: `from` now means `to` for every store of `db`. */
export function passwordReplaced(db: BazilionDb, from: string, to: string): void {
  const replaced = replacedPasswords.get(db) ?? new Map<string, string>()
  replaced.set(from, to)
  replacedPasswords.set(db, replaced)
}

function deriveKey(password: string, salt: Buffer): Buffer {
  const id = `${salt.toString('hex')}:${password}`
  let key = derivedKeys.get(id)
  if (!key) {
    if (derivedKeys.size >= 1024) derivedKeys.clear()
    key = pbkdf2Sync(password, salt, ITERATIONS, KEY_LEN, DIGEST)
    derivedKeys.set(id, key)
  }
  return key
}

function encrypt(
  plaintext: string,
  password: string,
  salt: Buffer = randomBytes(16),
): EncryptedEnvelope {
  const key = deriveKey(password, salt)
  const iv = randomBytes(12)
  const cipher = createCipheriv(ALGORITHM, key, iv)
  let data = cipher.update(plaintext, 'utf8', 'hex')
  data += cipher.final('hex')
  const tag = cipher.getAuthTag()
  return {
    salt: salt.toString('hex'),
    iv: iv.toString('hex'),
    tag: tag.toString('hex'),
    data,
  }
}

function decrypt(envelope: EncryptedEnvelope, password: string): string {
  const salt = Buffer.from(envelope.salt, 'hex')
  const key = deriveKey(password, salt)
  const iv = Buffer.from(envelope.iv, 'hex')
  const tag = Buffer.from(envelope.tag, 'hex')
  const decipher = createDecipheriv(ALGORITHM, key, iv)
  decipher.setAuthTag(tag)
  let plaintext = decipher.update(envelope.data, 'hex', 'utf8')
  plaintext += decipher.final('utf8')
  return plaintext
}

interface RawRow {
  key: string
  envelope: string
  updated_at: number
}

function openEnvelope(text: string, password: string): string | undefined {
  try {
    return decrypt(JSON.parse(text) as EncryptedEnvelope, password)
  } catch {
    return undefined
  }
}

/**
 * Encrypt every row again, from the password `from` to `to`. Call it inside a transaction, and
 * `passwordReplaced` once that is committed. A row `from` does not open (it was unreadable
 * before) is left as it is and counted. The rows share one new salt, so the key is derived once;
 * each keeps an IV of its own.
 */
export function rekeySecrets(
  db: BazilionDb,
  from: string,
  to: string,
): { secrets: number; unreadable: number } {
  const rows = db.raw.query<RawRow, []>('SELECT * FROM secrets ORDER BY key ASC').all()
  const salt = randomBytes(16)
  let secrets = 0
  let unreadable = 0
  for (const row of rows) {
    const value = openEnvelope(row.envelope, from)
    if (value === undefined) {
      unreadable++
      continue
    }
    db.raw.run('UPDATE secrets SET envelope = ? WHERE key = ?', [
      JSON.stringify(encrypt(value, to, salt)),
      row.key,
    ])
    secrets++
  }
  return { secrets, unreadable }
}

export interface SecretsStore {
  get(key: string): string | undefined
  set(key: string, value: string): void
  remove(key: string): void
  has(key: string): boolean
  list(): { key: string; preview: string }[]
  getAll(): Record<string, string>
}

/**
 * Open the encrypted secrets store. `password` is the bootstrap token
 * (read from `auth.json` by the caller). Throws on individual-row decrypt
 * failures only when actively reading that row — bad rows show as
 * `undefined` from `get`, the caller can `set` to overwrite.
 */
export function openSecrets(db: BazilionDb, password: string): SecretsStore {
  function getRow(key: string): RawRow | null {
    return db.raw.query<RawRow, [string]>('SELECT * FROM secrets WHERE key = ?').get(key)
  }

  function listAll(): RawRow[] {
    return db.raw.query<RawRow, []>('SELECT * FROM secrets ORDER BY key ASC').all()
  }

  function tryDecrypt(row: RawRow): string | undefined {
    return openEnvelope(row.envelope, passwordNow(db, password))
  }

  return {
    get(key) {
      const row = getRow(key)
      if (!row) return undefined
      return tryDecrypt(row)
    },
    set(key, value) {
      const envelope = JSON.stringify(encrypt(value, passwordNow(db, password)))
      db.raw.run(
        `INSERT INTO secrets (key, envelope, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET envelope = excluded.envelope, updated_at = excluded.updated_at`,
        [key, envelope, Date.now()],
      )
    },
    remove(key) {
      db.raw.run('DELETE FROM secrets WHERE key = ?', [key])
    },
    has(key) {
      return getRow(key) !== null
    },
    list() {
      return listAll().map((r) => {
        const value = tryDecrypt(r)
        return {
          key: r.key,
          preview: value ? (value.length > 8 ? `${value.slice(0, 6)}…` : '***') : '(unreadable)',
        }
      })
    },
    getAll() {
      const out: Record<string, string> = {}
      for (const r of listAll()) {
        const v = tryDecrypt(r)
        if (v !== undefined) out[r.key] = v
      }
      return out
    },
  }
}
