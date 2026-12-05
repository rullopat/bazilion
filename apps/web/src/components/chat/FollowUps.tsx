import type { UserQueueItem, UserQueueListResponse } from '@bazilion/api-types'
import { memo, useCallback, useRef, useState } from 'react'
import { type ApiInit, api, errorMessage } from '../../lib/api'
import { useKeptList } from '../../lib/kept'
import { Button } from '../Button'

/**
 * Follow-ups waiting for the Agent's current turn. Hidden while there are none. Drawn again only
 * when the queue changes, not at each key typed in the composer; an edit draws its own item.
 */
export const FollowUps = memo(function FollowUps({
  agentId,
  queue,
  onChanged,
  onViewConversation,
  conversationId,
}: {
  agentId: string
  queue: UserQueueListResponse | null
  onChanged: () => void
  onViewConversation: (id: string) => void
  /** The conversation on screen: a follow-up for it needs no link to it. */
  conversationId: string | null
}) {
  const [editing, setEditing] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const items = useKeptList(queue?.items ?? NO_ITEMS, (item) => item.id)
  const base = `/api/agents/${encodeURIComponent(agentId)}/queue`

  // The items hold these for good; they act with what this render has.
  const latest = useRef({ base, onChanged })
  latest.current = { base, onChanged }
  const act = useCallback(async (path: string, init: ApiInit) => {
    setBusy(true)
    setError('')
    try {
      await api(`${latest.current.base}${path}`, init)
      setEditing(null)
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setBusy(false)
      latest.current.onChanged()
    }
  }, [])

  if (!queue || (items.length === 0 && !queue.paused)) return null
  const pending = items.some((item) => item.status === 'pending')
  return (
    <section
      aria-label="Follow-up queue"
      className="max-h-[35%] min-w-0 shrink-0 space-y-3 overflow-y-auto border-t border-frost px-5 py-3 text-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <strong>Follow-ups{queue.paused ? ' · paused' : ''}</strong>
        {(queue.paused || pending) && (
          <Button
            variant="ghost"
            disabled={busy}
            onClick={() => void act('/control', { body: { paused: !queue.paused } })}
          >
            {queue.paused ? 'Resume queue' : 'Pause queue'}
          </Button>
        )}
      </div>
      {error && (
        <p role="alert" className="m-0 break-words text-danger">
          {error}
        </p>
      )}
      {items.map((item) => (
        <FollowUpItem
          key={item.id}
          item={item}
          elsewhere={item.conversationId !== conversationId}
          editing={editing === item.id}
          busy={busy}
          act={act}
          onEdit={setEditing}
          onViewConversation={onViewConversation}
        />
      ))}
    </section>
  )
})

const NO_ITEMS: UserQueueItem[] = []

/** One follow-up; while it is edited, its text is its own and the others are left alone. */
const FollowUpItem = memo(function FollowUpItem({
  item,
  elsewhere,
  editing,
  busy,
  act,
  onEdit,
  onViewConversation,
}: {
  item: UserQueueItem
  /** It is for another conversation than the one on screen. */
  elsewhere: boolean
  editing: boolean
  busy: boolean
  act: (path: string, init: ApiInit) => Promise<void>
  onEdit: (id: string | null) => void
  onViewConversation: (id: string) => void
}) {
  const [text, setText] = useState(item.text)
  return (
    <article className="flex min-w-0 flex-col gap-2 rounded-lg border border-frost bg-ivory p-3">
      <div className="flex flex-wrap items-center gap-2">
        <strong className="rounded-full bg-frost px-2 py-0.5 text-xs capitalize">
          {item.status}
        </strong>
        <span className="text-xs text-mocha">
          {item.source === 'telegram' ? 'Telegram' : 'Web / API'}
        </span>
        {elsewhere && (
          <Button
            variant="ghost"
            className="ml-auto"
            onClick={() => onViewConversation(item.conversationId)}
          >
            View its conversation
          </Button>
        )}
      </div>
      {editing ? (
        <form
          className="flex min-w-0 flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            void act(`/${encodeURIComponent(item.id)}`, {
              method: 'PATCH',
              body: { message: text },
            })
          }}
        >
          <textarea
            aria-label="Edit follow-up"
            rows={3}
            className="w-full resize-y"
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" type="submit" disabled={busy}>
              Save
            </Button>
            <Button variant="ghost" onClick={() => onEdit(null)}>
              Cancel
            </Button>
          </div>
        </form>
      ) : (
        <p className="m-0 whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{item.text}</p>
      )}
      {item.attachments.map((file, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a follow-up's attachments never change.
        <p key={index} className="m-0 break-all text-xs text-mocha">
          {file.name ?? 'Attachment'} · {file.byteLength} bytes
        </p>
      ))}
      {item.diagnostic && <p className="m-0 break-words">{item.diagnostic}</p>}
      {item.status !== 'running' && !editing && (
        <div className="flex flex-wrap gap-2">
          {item.status === 'pending' && (
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() => {
                setText(item.text)
                onEdit(item.id)
              }}
            >
              Edit
            </Button>
          )}
          <Button
            variant="danger"
            disabled={busy}
            onClick={() => void act(`/${encodeURIComponent(item.id)}`, { method: 'DELETE' })}
          >
            Remove
          </Button>
        </div>
      )}
    </article>
  )
})
