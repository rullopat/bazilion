// Telegram's page: the bot's credentials, the checks Telegram answers, owner pairing, Attention
// notifications and who else may use the bot.

import type {
  NotificationSettingsResponse,
  TelegramConfigState,
  TelegramHealth,
} from '@bazilion/api-types'
import { useRouter } from '@tanstack/react-router'
import { useState } from 'react'
import { api, errorMessage } from '../../lib/api'
import { botState } from '../../lib/telegram-setup'
import { useResource } from '../../lib/use-resource'
import { NotificationsCard } from './NotificationsCard'
import { AllowedUsersCard } from './telegram/AllowedUsersCard'
import { BotCard } from './telegram/BotCard'
import { MigrationBanner } from './telegram/MigrationBanner'
import { PairingCard } from './telegram/PairingCard'
import { PreflightCard } from './telegram/PreflightCard'
import { TELEGRAM_PATH } from './telegram/parts'

export function TelegramDetail({ stored }: { stored: TelegramConfigState }) {
  const router = useRouter()
  // They also say whether the bot is up, without asking Telegram.
  const notifications = useResource(
    (signal) => api<NotificationSettingsResponse>('/api/notifications', { signal }),
    [],
  )
  const [check, setCheck] = useState<{ health: TelegramHealth; at: number } | null>(null)
  const [working, setWorking] = useState<'check' | 'restart' | null>(null)
  const [restarting, setRestarting] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  // Cards that hold what was typed start again from what is stored after a change.
  const [changes, setChanges] = useState(0)
  const [justSaved, setJustSaved] = useState(false)
  // Pairing or revoking the owner changes the allowed users, which that card loads for itself.
  const [ownerResets, setOwnerResets] = useState(0)

  async function runPreflight() {
    setWorking('check')
    setCheck(null)
    setNote(null)
    setError(null)
    try {
      const health = await api<TelegramHealth>(`${TELEGRAM_PATH}/health`)
      setCheck({ health, at: Date.now() })
      setRestarting(false)
      void notifications.reload()
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setWorking(null)
    }
  }

  async function restartBot() {
    setWorking('restart')
    setCheck(null)
    setNote(null)
    setError(null)
    try {
      await api(`${TELEGRAM_PATH}/restart`, { method: 'POST' })
      // The restart finishes in the background; the next preflight shows how the bot is doing.
      setRestarting(true)
      setNote('Restarting. Run the preflight in a few seconds to see how the bot is doing.')
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setWorking(null)
    }
  }

  /** The credentials changed: what was known about the old bot no longer holds. */
  async function changed(now: { saved: boolean; restarting: boolean }) {
    await router.invalidate({ sync: true })
    setCheck(null)
    setNote(null)
    setError(null)
    setRestarting(now.restarting)
    setJustSaved(now.saved)
    setChanges((count) => count + 1)
    void notifications.reload()
  }

  return (
    <>
      {stored.migratedChatId && (
        <MigrationBanner
          toChatId={stored.migratedChatId}
          onReconnected={() => changed({ saved: false, restarting: true })}
        />
      )}
      <BotCard
        key={`bot:${changes}`}
        stored={stored}
        state={botState({
          configured: stored.configured,
          restarting,
          health: check?.health ?? null,
          ready: notifications.data?.telegramReady,
        })}
        justSaved={justSaved}
        onSaved={() => changed({ saved: true, restarting: false })}
        onDisconnected={() => changed({ saved: false, restarting: false })}
      />
      <PreflightCard
        configured={stored.configured}
        health={check?.health ?? null}
        now={check?.at ?? 0}
        working={working}
        note={note}
        error={error}
        onRun={() => void runPreflight()}
        onRestart={() => void restartBot()}
      />
      {stored.configured && (
        <PairingCard
          key={`pairing:${changes}`}
          onOwnerChange={() => setOwnerResets((count) => count + 1)}
        />
      )}
      <NotificationsCard
        settings={notifications.data}
        error={notifications.error}
        onSaved={notifications.reload}
      />
      {stored.configured && <AllowedUsersCard key={`allowed:${changes}:${ownerResets}`} />}
    </>
  )
}
