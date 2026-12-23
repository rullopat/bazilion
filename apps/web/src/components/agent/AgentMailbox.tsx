// One Agent's mailbox: the messages other Agents sent it, a way to write to it as one of them,
// and the message chains that were stopped for going round in circles.

import type {
  Agent,
  AgentLoopBreakEvent,
  ListAgentLoopBreaksResponse,
  ListInboxResponse,
  Message,
  SendMessageRequest,
} from '@bazilion/api-types'
import { Inbox, OctagonX, Paperclip, Send } from 'lucide-react'
import { type FormEvent, memo, useCallback, useMemo, useRef, useState } from 'react'
import { api, errorMessage } from '../../lib/api'
import { archiveSize } from '../../lib/backup'
import { useKeptList } from '../../lib/kept'
import { messageText as decodeText, messageState } from '../../lib/messages'
import { useHydrated, useResource } from '../../lib/use-resource'
import { AgentAvatar } from '../AgentAvatar'
import { Button } from '../Button'
import { Segmented } from '../Segmented'
import { SelectField, TextAreaField } from '../ui/form'
import {
  CardEmpty,
  CardForm,
  CardList,
  CardToolbar,
  Chip,
  ListRow,
  Notice,
  SetupCard,
} from '../ui/parts'

export function AgentMailbox({ agent, agents }: { agent: Agent; agents: Agent[] }) {
  const base = `/api/agents/${encodeURIComponent(agent.id)}`
  const data = useResource(
    async (signal) => {
      const [inbox, loopBreaks, everyone] = await Promise.all([
        api<ListInboxResponse>(`${base}/messages`, { signal }),
        api<ListAgentLoopBreaksResponse>(`${base}/loop-breaks?limit=10`, { signal }),
        // Archived Agents too: mail they sent still says who they are.
        api<Agent[]>('/api/agents?includeArchived=true', { signal }).catch(() => agents),
      ])
      // The daemon lists oldest first; the mailbox shows the newest on top.
      return {
        messages: [...inbox.messages].reverse(),
        loopBreaks: loopBreaks.events,
        agents: everyone,
      }
    },
    [base],
  )
  if (!data.data) {
    return data.error ? (
      <Notice role="alert" title="The mailbox could not be loaded.">
        {data.error}
      </Notice>
    ) : (
      <p role="status" className="m-0 text-sm text-muted-foreground">
        Loading the mailbox…
      </p>
    )
  }
  return <MailboxView agent={agent} {...data.data} onChanged={data.reload} />
}

type Known = Pick<Agent, 'id' | 'name' | 'status'> & Partial<Pick<Agent, 'identity'>>

/** An Agent's name; two Agents with one name get the start of their id as well. */
export function agentNamer(agents: readonly Known[]): (id: string) => string {
  const byId = new Map(agents.map((entry) => [entry.id, entry]))
  const count = new Map<string, number>()
  for (const entry of agents) count.set(entry.name, (count.get(entry.name) ?? 0) + 1)
  return (id) => {
    const known = byId.get(id)
    if (!known) return 'A deleted Agent'
    const name = (count.get(known.name) ?? 0) > 1 ? `${known.name} (${id.slice(0, 8)})` : known.name
    return known.status === 'archived' ? `${name} (archived)` : name
  }
}

/** Who a message can be written as: the other Agents that are not archived. */
export function mailSenders(
  agentId: string,
  agents: readonly Known[],
): { value: string; label: string }[] {
  const nameOf = agentNamer(agents)
  return agents
    .filter((entry) => entry.status !== 'archived' && entry.id !== agentId)
    .map((entry) => ({ value: entry.id, label: nameOf(entry.id) }))
}

/** The mailbox as loaded: the messages, the form to write one, the stopped chains. */
export function MailboxView({
  agent,
  agents,
  messages: all,
  loopBreaks,
  onChanged,
}: {
  agent: Pick<Agent, 'id' | 'name'>
  agents: Known[]
  /** Newest first. */
  messages: Message[]
  loopBreaks: AgentLoopBreakEvent[]
  onChanged: () => Promise<void>
}) {
  const [show, setShow] = useState<'all' | 'unread'>('all')
  const [busyId, setBusyId] = useState<string | null>(null)
  // What a row's action could not do, with its words.
  const [failed, setFailed] = useState<{ title: string; text: string } | null>(null)
  const hydrated = useHydrated()
  const when = (at: number) => (hydrated ? new Date(at).toLocaleString() : '')
  // A reload that brings a message again unchanged keeps it: its row is not drawn again.
  const kept = useKeptList(all, (message) => message.id)
  const unread = kept.filter((message) => message.state === 'waiting')
  const messages = show === 'unread' ? unread : kept
  // The Agents read again with each reload keep their objects: the rows they send are not drawn
  // again for a new copy of the same Agent.
  const known = useKeptList(agents, (entry) => entry.id)
  const byId = useMemo(() => new Map(known.map((entry) => [entry.id, entry])), [known])
  const nameOf = agentNamer(known)
  const senders = mailSenders(agent.id, agents)

  // The rows hold this for good; it marks with what this render has.
  const latest = useRef<(message: Message) => void>(() => {})
  const markReadOf = useCallback((message: Message) => latest.current(message), [])
  const retryLatest = useRef<(message: Message) => void>(() => {})
  const retryOf = useCallback((message: Message) => retryLatest.current(message), [])

  async function markRead(message: Message) {
    setBusyId(message.id)
    setFailed(null)
    try {
      await api(`/api/messages/${encodeURIComponent(message.id)}`, {
        method: 'PATCH',
        body: { read: true },
      })
      await onChanged()
    } catch (cause) {
      setFailed({ title: 'It could not be marked read.', text: errorMessage(cause) })
    } finally {
      setBusyId(null)
    }
  }

  latest.current = (message) => void markRead(message)

  async function retry(message: Message) {
    setBusyId(message.id)
    setFailed(null)
    try {
      await api(`/api/messages/${encodeURIComponent(message.id)}/retry`, { method: 'POST' })
      await onChanged()
    } catch (cause) {
      setFailed({ title: 'It could not be tried again.', text: errorMessage(cause) })
    } finally {
      setBusyId(null)
    }
  }

  retryLatest.current = (message) => void retry(message)

  return (
    <div className="grid gap-5">
      <SetupCard
        labelledBy="agent-mailbox"
        icon={<Inbox className="size-5" />}
        title="Messages"
        description={`What other Agents sent ${agent.name}. It reads the unread ones when it is next free.`}
        action={
          unread.length > 0 ? (
            <Chip tone="warning">{unread.length} unread</Chip>
          ) : (
            <Chip tone="neutral">0 unread</Chip>
          )
        }
      >
        {all.length > 0 && (
          <CardToolbar>
            <Segmented
              label="Which messages"
              value={show}
              onChange={setShow}
              options={[
                { id: 'all', label: `All ${all.length}` },
                { id: 'unread', label: `Unread ${unread.length}` },
              ]}
            />
          </CardToolbar>
        )}
        {failed && (
          <div className="border-t border-border px-4 py-3 sm:px-5">
            <Notice role="alert" title={failed.title}>
              {failed.text}
            </Notice>
          </div>
        )}
        {messages.length === 0 ? (
          <CardEmpty
            icon={<Inbox className="size-5" />}
            title={all.length === 0 ? 'No messages yet' : 'Nothing unread'}
          >
            {all.length === 0 && 'Teammates write here with their messaging tool.'}
          </CardEmpty>
        ) : (
          <CardList>
            {messages.map((message) => (
              <MailRow
                key={message.id}
                message={message}
                from={byId.get(message.fromAgentId)}
                fromName={nameOf(message.fromAgentId)}
                hydrated={hydrated}
                busy={busyId === message.id}
                onMarkRead={markReadOf}
                onRetry={retryOf}
              />
            ))}
          </CardList>
        )}
      </SetupCard>

      <SetupCard
        labelledBy="agent-loop-breaks"
        icon={<OctagonX className="size-5" />}
        title="Stopped exchanges"
        description="An exchange between Agents stops when one sends another the same message again, or when you stop it in the Connections tab."
      >
        {loopBreaks.length === 0 ? (
          <CardEmpty title="No exchange has been stopped" />
        ) : (
          <CardList>
            {loopBreaks.map((event) => (
              <ListRow
                key={event.id}
                inline
                title={`${nameOf(event.fromAgentId)} → ${nameOf(event.toAgentId)}`}
                meta={
                  <>
                    <span>{STOPPED[event.reason]}</span>
                    <span>{when(event.createdAt)}</span>
                  </>
                }
              />
            ))}
          </CardList>
        )}
      </SetupCard>

      {/* A way to try how the Agent handles mail, not mail itself: last, and folded. */}
      {senders.length > 0 && (
        <SendMessage agent={agent} senders={senders} onSent={() => void onChanged()} />
      )}
    </div>
  )
}

/** Why an exchange stopped, as its row says it. */
const STOPPED: Record<AgentLoopBreakEvent['reason'], string> = {
  repeated_message: 'The same message again: not delivered',
  stopped: 'Stopped by you',
  step_limit: 'Reached the step limit of earlier versions',
}

function SendMessage({
  agent,
  senders,
  onSent,
}: {
  agent: Pick<Agent, 'id' | 'name'>
  senders: { value: string; label: string }[]
  onSent: () => void
}) {
  const [from, setFrom] = useState(senders[0]?.value ?? '')
  const [text, setText] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [sent, setSent] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [trying, setTrying] = useState(false)

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!text.trim()) return
    setError(null)
    setSubmitting(true)
    try {
      const body: SendMessageRequest = { from, payload: { text } }
      await api(`/api/agents/${encodeURIComponent(agent.id)}/messages`, { body })
      setText('')
      setSent(true)
      onSent()
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <SetupCard
      labelledBy="agent-mailbox-send"
      icon={<Send className="size-5" />}
      title="Try a message from a teammate"
      description={`Write to ${agent.name} as one of its teammates, to see how it handles mail.`}
      action={
        !trying && (
          <Button variant="ghost" onClick={() => setTrying(true)}>
            Try it
          </Button>
        )
      }
    >
      {trying && (
        <CardForm onSubmit={(event) => void submit(event)}>
          <SelectField
            label="From"
            value={from}
            options={senders}
            disabled={submitting}
            onChange={setFrom}
          />
          <TextAreaField
            label="Message"
            value={text}
            rows={3}
            disabled={submitting}
            onChange={(value) => {
              setText(value)
              setSent(false)
            }}
          />
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <Button variant="primary" type="submit" disabled={submitting || !text.trim()}>
              {submitting ? 'Sending…' : 'Send'}
            </Button>
            <p
              role="status"
              className={`m-0 text-sm font-medium ${error ? 'text-warning' : 'text-success'}`}
            >
              {error
                ? `Not sent: ${error}`
                : sent
                  ? `Sent. ${agent.name} reads it when it is free.`
                  : ''}
            </p>
          </div>
        </CardForm>
      )}
    </SetupCard>
  )
}

/** One message, drawn again only when it or its being marked changes. */
const MailRow = memo(function MailRow({
  message,
  from,
  fromName,
  hydrated,
  busy,
  onMarkRead,
  onRetry,
}: {
  message: Message
  from: Known | undefined
  fromName: string
  hydrated: boolean
  busy: boolean
  onMarkRead: (message: Message) => void
  onRetry: (message: Message) => void
}) {
  const isUnread = message.state === 'waiting'
  const state = messageState(message)
  const notice = message.notice !== null
  // Its text read once, not at each drawing of the list.
  const text = useMemo(() => decodeText(message.payload), [message.payload])
  return (
    <ListRow
      inline
      leading={<AgentAvatar identity={notice ? undefined : from?.identity} size={32} />}
      title={notice ? 'From Bazilion' : `From ${fromName}`}
      chip={<Chip tone={state.tone}>{state.label}</Chip>}
      meta={
        <>
          <span>{hydrated ? new Date(message.createdAt).toLocaleString() : ''}</span>
          {notice ? (
            <span>A request to {fromName} failed</span>
          ) : (
            message.replyTo && <span>A reply</span>
          )}
          {message.state === 'failed' && message.stateReason && <span>{message.stateReason}</span>}
        </>
      }
      actions={
        isUnread ? (
          <Button
            variant="ghost"
            disabled={busy}
            aria-label={`Mark the message from ${fromName} read`}
            onClick={() => onMarkRead(message)}
          >
            Mark read
          </Button>
        ) : (
          message.state === 'failed' && (
            <Button
              variant="ghost"
              disabled={busy}
              aria-label={`Try the message from ${notice ? 'Bazilion' : fromName} again`}
              onClick={() => onRetry(message)}
            >
              Try again
            </Button>
          )
        )
      }
    >
      <p className="m-0 whitespace-pre-wrap break-words rounded-xl bg-muted/50 px-3 py-2 text-sm text-foreground">
        {text}
      </p>
      {message.files.length > 0 && (
        <ul aria-label="Files sent with it" className="m-0 mt-2 list-none space-y-1 p-0 text-sm">
          {message.files.map((file) => (
            <li key={file.name} className="flex min-w-0 items-center gap-2 text-muted-foreground">
              <Paperclip className="size-3.5 shrink-0" aria-hidden="true" />
              <span className="min-w-0 truncate text-foreground">{file.name}</span>
              <span className="shrink-0">{archiveSize(file.size)}</span>
            </li>
          ))}
        </ul>
      )}
    </ListRow>
  )
})
