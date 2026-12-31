import type { Api } from 'grammy'
import type { BazilionDb } from '../../core/db/client.ts'
import type { Paths } from '../../core/paths.ts'
import { isStopping } from '../agent-cancel.ts'

/** The running bot, for code that calls the Bot API outside the update loop. */
export interface TelegramLive {
  api: Api
  chatId: number
  db: BazilionDb
  paths: Paths
}

let current: TelegramLive | null = null

/** Null while the bot is stopped, so nothing reaches Telegram after a disconnect. */
export function telegramLive(): TelegramLive | null {
  return current
}

/** Set by the bot when it starts and cleared when it stops. */
export function setTelegramLive(live: TelegramLive | null): void {
  current = live
}

/**
 * What a prompt says of something nobody answered. A stop of the daemon cuts the turn that asked,
 * and what it asked is kept for the next start (BAZ-161), which asks again: it has not ended.
 */
export function unansweredLine(): string {
  return isStopping()
    ? 'Bazilion was stopped before an answer.'
    : 'The turn ended before an answer.'
}
