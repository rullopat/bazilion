// What is signed in to Bazilion: the tokens there are, each with the browsers signed in with it,
// and minting one for another device.

import type {
  CreateTokenResponse,
  ReplaceBootstrapTokenResponse,
  WebSession,
  WebToken,
} from '@bazilion/api-types'
import { Link } from '@tanstack/react-router'
import { KeyRound, MonitorSmartphone, Plus } from 'lucide-react'
import { Fragment, useState } from 'react'
import { api, errorMessage } from '../../lib/api'
import { type TokenDraft, tokenForm, tokenState, useWhen } from '../../lib/token-form'
import { Button } from '../Button'
import { ConfirmDialog } from '../ConfirmDialog'
import { CopyButton } from '../CopyButton'
import { Dialog, DialogActions } from '../Dialog'
import { TextField } from '../ui/form'
import { CardList, CardRow, Chip, ListRow, Notice, SetupCard } from '../ui/parts'

/** A token for another device, a script, or the CLI on another machine. */
export function MintTokenDialog({
  onMinted,
  onClose,
}: {
  onMinted: () => Promise<void>
  onClose: () => void
}) {
  const [draft, setDraft] = useState<TokenDraft>({ label: '', days: '' })
  const [created, setCreated] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const form = tokenForm(draft)

  const edit = (change: Partial<TokenDraft>) => {
    setError(null)
    setDraft((current) => ({ ...current, ...change }))
  }

  async function mint(event: React.FormEvent) {
    event.preventDefault()
    if (!form.body || busy) return
    setBusy(true)
    setError(null)
    try {
      const { token } = await api<CreateTokenResponse>('/api/tokens', { body: form.body })
      setCreated(token)
      setDraft({ label: '', days: '' })
      await onMinted()
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      title="Add a token"
      description="One for each other device or script, so that each can be revoked on its own. It has full access."
      busy={busy}
      onClose={onClose}
    >
      {created ? (
        <>
          <Notice tone="warning" title="Copy this token now; it cannot be shown again.">
            <span className="mt-1 flex items-start gap-2">
              <code className="min-w-0 break-all bg-transparent p-0 text-[0.85em] text-foreground">
                {created}
              </code>
              <CopyButton value={created} ariaLabel="Copy the token" title="Copy the token" />
            </span>
          </Notice>
          <DialogActions>
            <Button variant="primary" onClick={onClose}>
              Done
            </Button>
          </DialogActions>
        </>
      ) : (
        <form onSubmit={(event) => void mint(event)} className="grid gap-4">
          <div className="grid items-start gap-x-3 gap-y-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,11rem)]">
            <TextField
              label="Label"
              value={draft.label}
              disabled={busy}
              placeholder="e.g. laptop-tailscale"
              onChange={(label) => edit({ label })}
            />
            <TextField
              label="Expires in days"
              value={draft.days}
              disabled={busy}
              placeholder="never"
              inputMode="numeric"
              problem={form.problems.days}
              onChange={(days) => edit({ days })}
            />
          </div>
          {error && (
            <Notice tone="warning" role="alert" title="Nothing was created.">
              {error}
            </Notice>
          )}
          <DialogActions>
            {form.missing && (
              <p role="status" className="m-0 mr-auto self-center text-sm text-muted-foreground">
                {form.missing}
              </p>
            )}
            <Button variant="ghost" disabled={busy} onClick={onClose}>
              Cancel
            </Button>
            <Button variant="primary" type="submit" disabled={busy || !form.body}>
              {busy ? 'Creating…' : 'Create'}
            </Button>
          </DialogActions>
        </form>
      )}
    </Dialog>
  )
}

/**
 * Every token that signs in (the one in `auth.json`, and one per other device), each followed by
 * the browsers signed in with it.
 */
export function SignedInCard({
  tokens,
  sessions,
  includeRevoked,
  onMinted,
  now,
  onRevoked,
}: {
  tokens: WebToken[]
  sessions: WebSession[]
  includeRevoked: boolean
  /** Called after a token was minted. */
  onMinted: () => Promise<void>
  /** The moment the list was loaded: expiry is counted from one clock. */
  now: number
  /**
   * Called after a token or a session is revoked, or the token replaced; `signedOut` when this
   * browser was signed in with it.
   */
  onRevoked: (signedOut: boolean) => Promise<void>
}) {
  const when = useWhen()
  const [minting, setMinting] = useState(false)
  const [revoking, setRevoking] = useState<WebToken | null>(null)
  const [ending, setEnding] = useState<WebSession | null>(null)
  const [replacing, setReplacing] = useState(false)
  const [replaced, setReplaced] = useState<ReplaceBootstrapTokenResponse | null>(null)
  const usedHere = (token: WebToken | null) =>
    sessions.some((session) => session.current && session.tokenId === token?.id)
  const bootstrapToken = tokens.find((token) => token.kind === 'bootstrap' && !token.revokedAt)
  /** The sessions a replacement ends: those of the bootstrap token, other than this browser's. */
  const others = sessions.filter(
    (session) => session.tokenId === bootstrapToken?.id && !session.current,
  ).length

  return (
    <SetupCard
      labelledBy="access-tokens"
      icon={<KeyRound className="size-5" />}
      title="Tokens and browsers"
      description="A token signs in to the web UI, the CLI and the HTTP API, with full access. Under it, the browsers signed in with it: a session ends after 30 days without use."
      action={
        <div className="flex flex-wrap gap-2">
          <Link
            to="/config/you"
            search={{ open: 'signed-in', ...(includeRevoked ? {} : { all: 1 as const }) }}
            className="ghost-btn no-underline"
          >
            {includeRevoked ? 'Hide revoked' : 'Show revoked'}
          </Link>
          <Button variant="primary" onClick={() => setMinting(true)}>
            <Plus className="size-4" aria-hidden="true" />
            Add a token
          </Button>
        </div>
      }
    >
      {tokens.length === 0 ? (
        <CardRow className="py-4 text-sm text-muted-foreground">No tokens yet.</CardRow>
      ) : (
        <CardList>
          {tokens.map((token) => {
            const bootstrap = token.kind === 'bootstrap'
            const state = tokenState(token, now)
            return (
              <Fragment key={token.id}>
                <ListRow
                  title={token.label}
                  chip={<Chip tone={state.tone}>{state.label}</Chip>}
                  meta={
                    <>
                      <span>{bootstrap ? 'bootstrap (auth.json)' : token.kind}</span>
                      <span>created {when(token.createdAt)}</span>
                      <span>last used {token.lastUsedAt ? when(token.lastUsedAt) : 'never'}</span>
                      <span>expires {token.expiresAt ? when(token.expiresAt) : 'never'}</span>
                      <code>{token.id}</code>
                    </>
                  }
                  actions={
                    !token.revokedAt &&
                    (bootstrap ? (
                      <Button
                        variant="danger"
                        aria-label="Replace the bootstrap token"
                        onClick={() => setReplacing(true)}
                      >
                        Replace
                      </Button>
                    ) : (
                      <Button
                        variant="danger"
                        aria-label={`Revoke ${token.label}`}
                        onClick={() => setRevoking(token)}
                      >
                        Revoke
                      </Button>
                    ))
                  }
                />
                {sessions
                  .filter((session) => session.tokenId === token.id)
                  .map((session) => (
                    <ListRow
                      key={session.id}
                      leading={
                        <MonitorSmartphone
                          className="ml-1 size-5 text-muted-foreground"
                          aria-hidden="true"
                        />
                      }
                      title="Browser"
                      chip={session.current && <Chip tone="success">This browser</Chip>}
                      meta={
                        <>
                          <span>last seen {when(session.lastSeenAt)}</span>
                          <span>expires {when(session.expiresAt)}</span>
                          <code>{session.id}</code>
                        </>
                      }
                      actions={
                        <Button
                          variant="ghost"
                          aria-label={
                            session.current
                              ? 'Sign out this browser'
                              : `Sign out the ${session.tokenLabel} browser last seen ${when(session.lastSeenAt)}`
                          }
                          onClick={() => setEnding(session)}
                        >
                          Sign out
                        </Button>
                      }
                    />
                  ))}
              </Fragment>
            )
          })}
        </CardList>
      )}
      {replaced && (
        <CardRow className="py-3">
          <Notice tone="success" title="The bootstrap token was replaced.">
            <p className="m-0">{replacedSummary(replaced)}</p>
          </Notice>
        </CardRow>
      )}
      <ConfirmDialog
        open={replacing}
        onOpenChange={setReplacing}
        title="Replace the bootstrap token?"
        description={
          <>
            <p className="m-0">
              For a token that leaked. A new one is written to <code>auth.json</code> in the
              Bazilion home, and the saved keys and passwords are encrypted again with it.
            </p>
            <p className="m-0 mt-2">
              The old token stops working at once, on every device.{' '}
              {others === 0
                ? 'No other browser is signed in with it.'
                : `${others === 1 ? 'One other browser session' : `${others} other browser sessions`} opened with it will be ended.`}{' '}
              This browser stays signed in.
            </p>
            <p className="m-0 mt-2">
              The CLI on this computer reads the new token by itself. Another device that used the
              old one needs the new one: <code>bazilion token show-local</code> prints it.
            </p>
          </>
        }
        confirmLabel="Replace the token"
        onConfirm={async () => {
          setReplaced(
            await api<ReplaceBootstrapTokenResponse>('/api/tokens/bootstrap', { body: {} }),
          )
          await onRevoked(false)
        }}
      />
      <ConfirmDialog
        open={revoking !== null}
        onOpenChange={(open) => {
          if (!open) setRevoking(null)
        }}
        title={`Revoke ${revoking?.label ?? ''}?`}
        description={
          <p className="m-0">
            This permanently revokes token <code>{revoking?.id}</code> and ends every browser
            session opened with it.
            {usedHere(revoking) && ' This includes the session you are using now.'}
          </p>
        }
        confirmLabel="Revoke token and sessions"
        onConfirm={async () => {
          if (!revoking) return
          await api(`/api/tokens/${encodeURIComponent(revoking.id)}`, { method: 'DELETE' })
          await onRevoked(usedHere(revoking))
        }}
      />
      <ConfirmDialog
        open={ending !== null}
        onOpenChange={(open) => {
          if (!open) setEnding(null)
        }}
        title={ending?.current ? 'Sign out this browser?' : 'Sign out that browser?'}
        description={
          <p className="m-0">
            This ends browser session <code>{ending?.id}</code>
            {ending?.current
              ? ': you sign in again with a token to come back.'
              : '. The token stays active for later logins.'}
          </p>
        }
        confirmLabel={ending?.current ? 'Sign out this browser' : 'Sign out'}
        onConfirm={async () => {
          if (!ending) return
          await api(`/api/sessions/${encodeURIComponent(ending.id)}`, { method: 'DELETE' })
          await onRevoked(ending.current)
        }}
      />
      {minting && <MintTokenDialog onMinted={onMinted} onClose={() => setMinting(false)} />}
    </SetupCard>
  )
}

/** What a replacement did, in a sentence or two. */
export function replacedSummary(replaced: ReplaceBootstrapTokenResponse): string {
  const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`
  const parts = [
    `The old one no longer signs in. ${
      replaced.secrets === 0
        ? 'There were no saved secrets to encrypt again.'
        : `${count(replaced.secrets, 'saved secret was', 'saved secrets were')} encrypted again with the new one.`
    }`,
  ]
  if (replaced.unreadable > 0) {
    parts.push(
      `${count(replaced.unreadable, 'saved secret was', 'saved secrets were')} unreadable before and still ${replaced.unreadable === 1 ? 'is' : 'are'}: set ${replaced.unreadable === 1 ? 'it' : 'them'} again.`,
    )
  }
  if (replaced.sessionsEnded > 0) {
    parts.push(
      `${count(replaced.sessionsEnded, 'other browser session was', 'other browser sessions were')} ended.`,
    )
  }
  parts.push(`The auth.json from before is kept at ${replaced.kept}.`)
  return parts.join(' ')
}
