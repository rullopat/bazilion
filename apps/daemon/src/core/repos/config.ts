// Plaintext config store, backed by the `config` table.
//
// Companion to `secrets.ts` — same key-shaped values, but for the ones that
// don't need confidentiality (server URLs, region slugs, project IDs). Kept
// separate so the /config UI can show plaintext values directly without
// extra masking logic.
//
// The CONFIG_KEYS allowlist (derived from the services registry) is enforced
// here on writes — a typo or accidental misclassification can't put an API
// key in this table.

import type { BazilionDb } from '../db/client.ts'
import { SERVICES } from '../services.ts'

/**
 * Daemon-managed internal state keys. Not exposed in the services registry
 * because the user never edits them — they're written by background machinery
 * (polling watermarks, derived topic ids, …). Kept here so the allowlist
 * still gates accidental misuse from the generic field write endpoint.
 */
/** The outcome of each provider's last test, as JSON; core/provider-checks.ts reads and writes it. */
export const PROVIDER_CHECKS_KEY = 'PROVIDER_CHECKS'
/** The context windows set by hand, by `provider:model`, as JSON; core/model-windows.ts owns it. */
export const MODEL_WINDOWS_KEY = 'MODEL_CONTEXT_WINDOWS'

/** When the home was closed to the other users of the computer; lib/ctx.ts does it once. */
export const HOME_CLOSED_KEY = 'HOME_CLOSED_AT'

/**
 * The Teams whose memory a start has still to move into the home, as a JSON list of ids
 * (lib/team-memory-home.ts): the Teams of the home at its first start of 0.92.0 or later.
 */
export const TEAM_MEMORY_TO_MOVE_KEY = 'TEAM_MEMORY_TO_MOVE'

/** When Bazilion's extension for Chrome last proved itself to this home (extension-files.ts). */
export const CHROME_EXTENSION_CONNECTED_KEY = 'CHROME_EXTENSION_CONNECTED_AT'

/**
 * When an update took away the models of its own that this home's memory search ran on
 * (0.94.0 to 0.100.0), until the owner has chosen a provider's or a search without them
 * (lib/memory/service.ts): Attention says so meanwhile.
 */
export const MEMORY_MODELS_GONE_KEY = 'MEMORY_SEARCH_MODELS_GONE_AT'

const INTERNAL_CONFIG_KEYS: readonly string[] = [
  PROVIDER_CHECKS_KEY,
  MODEL_WINDOWS_KEY,
  HOME_CLOSED_KEY,
  TEAM_MEMORY_TO_MOVE_KEY,
  CHROME_EXTENSION_CONNECTED_KEY,
  MEMORY_MODELS_GONE_KEY,
  // Telegram: polling watermark + derived topic/message ids.
  'TELEGRAM_LAST_UPDATE_ID',
  'TELEGRAM_SERVICE_TOPIC_ID',
  'TELEGRAM_DIRECTORY_MESSAGE_ID',
  // Proposed new chat id after a migrate_to_chat_id event, pending
  // operator confirmation via POST /api/config/telegram/reconnect.
  'TELEGRAM_MIGRATED_CHAT_ID',
  // Messages taken off the update loop that have not joined their queue yet (routing.ts).
  'TELEGRAM_HELD_UPDATES',
]

/**
 * Env var names that live in the plaintext config store. Derived from the
 * services registry — any field marked `kind: 'config'` ends up here — and
 * unioned with the internal keys list above.
 */
export const CONFIG_KEYS: readonly string[] = [
  ...SERVICES.flatMap((s) => s.fields.filter((f) => f.kind === 'config').map((f) => f.envVar)),
  ...INTERNAL_CONFIG_KEYS,
]

const CONFIG_KEY_SET = new Set<string>(CONFIG_KEYS)

export function isConfigKey(key: string): boolean {
  return CONFIG_KEY_SET.has(key)
}

interface RawRow {
  key: string
  value: string
  updated_at: number
}

export interface ConfigStore {
  get(key: string): string | undefined
  set(key: string, value: string): void
  remove(key: string): void
  list(): { key: string; value: string }[]
  getAll(): Record<string, string>
}

export function openConfig(db: BazilionDb): ConfigStore {
  return {
    get(key) {
      const row = db.raw.query<RawRow, [string]>('SELECT * FROM config WHERE key = ?').get(key)
      return row?.value
    },
    set(key, value) {
      if (!isConfigKey(key)) {
        throw new Error(
          `config.set: "${key}" is not a known config key (${CONFIG_KEYS.join(', ')})`,
        )
      }
      db.raw.run(
        `INSERT INTO config (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
        [key, value, Date.now()],
      )
    },
    remove(key) {
      db.raw.run('DELETE FROM config WHERE key = ?', [key])
    },
    list() {
      return db.raw
        .query<RawRow, []>('SELECT * FROM config ORDER BY key ASC')
        .all()
        .map((r) => ({ key: r.key, value: r.value }))
    },
    getAll() {
      const out: Record<string, string> = {}
      for (const r of db.raw.query<RawRow, []>('SELECT * FROM config').all()) {
        out[r.key] = r.value
      }
      return out
    },
  }
}
