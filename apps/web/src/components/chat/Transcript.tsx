import {
  type CommandApproval,
  type CommandApprovalDecisionRequest,
  type CompactionMark,
  type EarlierPart,
  type Message,
  type ProviderMessage,
  picturesUnreadLine,
  type ReplyFailure,
  type ReplyModel,
  type ToolResultImage,
} from '@bazilion/api-types'
import { Link, useRouter } from '@tanstack/react-router'
import { RefreshCw } from 'lucide-react'
import {
  memo,
  type ReactNode,
  useDeferredValue,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { api, errorMessage } from '../../lib/api'
import { type InboxNote, inboxUpdateLabel, parseInboxWake } from '../../lib/inbox-presentation'
import { AGENT_FILE_ATTRIBUTE, renderMd } from '../../lib/md'
import { dayKey, dayLabel, fullTime, timeOfDay, timeRange } from '../../lib/message-time'
import { formatContext } from '../../lib/model-facts'
import { useResource } from '../../lib/use-resource'
import type { WorkspaceSearch } from '../../lib/workspace'
import { AgentAvatar } from '../AgentAvatar'
import { Button } from '../Button'
import { ResultTile } from '../files/ResultTile'
import { SentFileTile } from '../files/SentFileTile'
import { useWorkspaceOptional } from '../workspace/context'
import { WorkspaceLink } from '../workspace/WorkspaceLink'
import { CommandApprovalCard } from './CommandApprovalCard'
import { groupEntries, projectMessages, type RenderEntry, type TranscriptBlock } from './entries'
import { type ProgressBoard, ProgressContext, progressBoard, sameBoard } from './Progress'
import { type EarlierShown, summariesAfter } from './parts'
import { ReadAloud } from './ReadAloud'
import { StepsBlock } from './Steps'
import { SurroundingsProvider, useSurroundings } from './surroundings'

const INBOX_WAKE_PREFIX = '[[bazilion:inbox-wake]]\n'
/** A turn started by something the Agent began earlier: a job that ended, a picture, an answer. */
const WAKE_PREFIX = '[[bazilion:wake]]\n'

const noSubscription = () => () => {}

/**
 * False during SSR and the hydration pass, true afterwards. Markdown renders as escaped text until
 * then, so the server HTML and the first client render match byte for byte.
 */
export function useMarkdownReady(): boolean {
  return useSyncExternalStore(
    noSubscription,
    () => true,
    () => false,
  )
}

/**
 * Markdown drawn as HTML, parsed again only when its text changes: a long conversation is drawn
 * again for each piece of a reply that arrives, and parsing every message each time is what
 * would make the page slow.
 */
const Markdown = memo(function Markdown({
  text,
  ready,
  className,
  named,
}: {
  text: string
  ready: boolean
  className: string
  /** The paths of the Agent's files the text names: links that open the viewer (BAZ-129). */
  named?: readonly string[]
}) {
  const router = useRouter()
  // A reply that streams in is parsed as often as the page has time for, not at each piece.
  const shown = useDeferredValue(text)
  const html = useMemo(() => renderMd(shown, ready, named), [shown, ready, named])
  // A file's link goes over the address as it is, as WorkspaceLink's `merge` does: it shows
  // where it goes when pointed at or reached by keyboard, and a plain click stays in the page.
  const fileLink = (target: EventTarget | null) =>
    target instanceof Element
      ? target.closest<HTMLAnchorElement>(`a[${AGENT_FILE_ATTRIBUTE}]`)
      : null
  const place = (path: string): WorkspaceSearch => ({
    ...(router.state.location.search as WorkspaceSearch),
    path,
    shown: undefined,
  })
  const fresh = (event: { target: EventTarget | null }) => {
    const link = fileLink(event.target)
    const path = link?.getAttribute(AGENT_FILE_ATTRIBUTE)
    if (link && path) link.href = router.buildLocation({ to: '/', search: place(path) }).href
  }
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the links inside are what is clicked.
    // biome-ignore lint/a11y/useKeyWithClickEvents: a link followed by keyboard clicks too.
    <div
      className={className}
      onPointerOver={named?.length ? fresh : undefined}
      onFocus={named?.length ? fresh : undefined}
      onClick={
        named?.length
          ? (event) => {
              const link = fileLink(event.target)
              const path = link?.getAttribute(AGENT_FILE_ATTRIBUTE)
              if (!link || !path) return
              if (
                event.button !== 0 ||
                event.metaKey ||
                event.ctrlKey ||
                event.shiftKey ||
                event.altKey
              )
                return
              event.preventDefault()
              void router.navigate({ to: '/', search: place(path) })
            }
          : undefined
      }
      // biome-ignore lint/security/noDangerouslySetInnerHtml: marked output sanitized by DOMPurify.
      dangerouslySetInnerHTML={{ __html: html }}
    />
  )
})

export interface ApprovalControls {
  busy: Record<string, boolean>
  errors: Record<string, string>
  decide: (
    approval: CommandApproval,
    decision: 'allow' | 'deny',
    remember?: CommandApprovalDecisionRequest['remember'],
  ) => void
}

/**
 * When a message was sent, small, as in a messaging app (BAZ-101); pointing at it shows the whole
 * date. Shown once the page runs in the browser: the time zone is the browser's, not the server's.
 */
function MessageTime({ at, ready }: { at: number | undefined; ready: boolean }) {
  if (!at || !ready) return null
  return (
    <time
      dateTime={new Date(at).toISOString()}
      title={fullTime(at)}
      className="shrink-0 text-[0.72rem] tabular-nums text-mocha"
    >
      {timeOfDay(at)}
    </time>
  )
}

/** The line before a day's first message: Today, Yesterday, a weekday or a date. */
function DayDivider({ at }: { at: number }) {
  return (
    <div
      data-mark="day"
      data-mark-at={at}
      className="my-5 flex items-center gap-3 text-[0.78rem] text-mocha"
    >
      <span className="h-px flex-1 bg-frost" aria-hidden="true" />
      <p className="m-0 rounded-full border border-frost bg-card px-2.5 py-0.5 font-medium">
        {dayLabel(at)}
      </p>
      <span className="h-px flex-1 bg-frost" aria-hidden="true" />
    </div>
  )
}

/** A teammate's message that woke the Agent: who wrote it, whether it is a reply, its text. */
function TeammateMessage({ note, markdownReady }: { note: InboxNote; markdownReady: boolean }) {
  const workspace = useWorkspaceOptional()
  const sender = note.fromId ? workspace?.agents.find((agent) => agent.id === note.fromId) : null
  const name = sender?.name ?? note.fromName
  return (
    <section
      aria-label={`Message from ${name}`}
      className="rounded-md border border-fawn bg-ivory px-3.5 py-2.5"
    >
      <header className="mb-1 flex items-center gap-2 text-sm">
        <AgentAvatar identity={sender?.identity} size={22} />
        {sender ? (
          <Link
            to="/"
            search={{ agent: sender.id }}
            className="font-semibold text-chocolate hover:text-sapphire"
          >
            {name}
          </Link>
        ) : (
          <span className="font-semibold text-chocolate">{name}</span>
        )}
        <span className="text-xs text-mocha">
          {note.notice ? 'says a request failed' : note.reply ? 'replied' : 'wrote'}
        </span>
      </header>
      <Markdown
        text={note.text}
        ready={markdownReady}
        className="md-content bubble-content leading-[1.55] text-chocolate"
      />
    </section>
  )
}

/**
 * One message, drawn again only when it changes: the entries of a conversation keep their
 * identity while a reply streams in after them.
 */
export const Bubble = memo(MessageBubble)

/** A model as the conversation names it: its provider, then the model in brackets. */
function modelWords(model: { provider?: string; model?: string }, fallback: string): string {
  const who = model.provider ?? fallback
  return model.model ? `${who} (${model.model})` : who
}

/** The way to the Agent's model and fallback, a link inside the workspace and words outside it. */
function AgentModelLink({ children }: { children: ReactNode }) {
  const workspace = useWorkspaceOptional()
  return workspace ? (
    <WorkspaceLink search={{ panel: 'agent', section: undefined }} merge className="font-semibold">
      {children}
    </WorkspaceLink>
  ) : (
    children
  )
}

/**
 * A reply the model's provider refused, the same for every provider: who did not reply, what the
 * provider said, and what can be done about it, whatever the reason was. `before`: the fallback
 * model had taken the turn over and failed too, so both are said (BAZ-128).
 */
function ReplyFailed({
  failure,
  before,
  wake,
}: {
  failure: ReplyFailure
  before?: ReplyFailure
  /** The turn was a request's: its prompt, which names the messages it was given. */
  wake?: string
}) {
  const said = (who: ReactNode, reason: string, first: boolean) => (
    <>
      <p className={`font-semibold text-danger ${first ? '' : 'mt-2'}`}>{who}</p>
      {reason && <p className="mt-0.5 whitespace-pre-wrap break-words">{reason}</p>}
    </>
  )
  const named = (model: ReplyFailure) => (
    <>
      {model.provider ?? 'The model'}
      {model.model && <span className="font-normal"> ({model.model})</span>}
    </>
  )
  return (
    <div
      role="note"
      className="my-3 rounded-r-sm border-l-[3px] border-danger bg-danger/10 px-3 py-1.5 text-[0.92em] text-chocolate"
    >
      {before ? (
        <>
          {said(<>{named(before)} did not reply</>, before.reason, true)}
          {said(
            <>The fallback, {modelWords(failure, 'another model')}, did not reply either</>,
            failure.reason,
            false,
          )}
        </>
      ) : (
        said(<>{named(failure)} did not reply</>, failure.reason, true)
      )}
      {wake ? (
        <TryAgain wake={wake} />
      ) : (
        <p className="mt-1 text-[0.92em]">
          Send your message again to retry, or <AgentModelLink>choose another model</AgentModelLink>{' '}
          for this Agent.
        </p>
      )}
    </div>
  )
}

/**
 * What can be done about a request's failed turn: nobody here sent its message, so it is tried
 * again, while it is still failed. Its messages are the ones the turn's prompt names.
 */
function TryAgain({ wake }: { wake: string }) {
  const notes = useMemo(() => parseInboxWake(wake) ?? [], [wake])
  const ids = notes.map((note) => note.id).filter(Boolean)
  const key = ids.join(' ')
  const failed = useResource(
    async (signal) =>
      (
        await Promise.all(
          key
            .split(' ')
            .filter(Boolean)
            .map((id) =>
              api<Message>(`/api/messages/${encodeURIComponent(id)}`, { signal }).catch(() => null),
            ),
        )
      ).filter((message): message is Message => message?.state === 'failed'),
    [key],
  )
  const [busy, setBusy] = useState(false)
  const [tried, setTried] = useState(false)
  const [error, setError] = useState('')
  const asked = notes.filter((note) => failed.data?.some((message) => message.id === note.id))
  const names = [...new Set(asked.map((note) => note.fromName))]
  const one = asked[0]
  const what =
    asked.length === 1 && one
      ? `${one.fromName}'s ${one.notice ? 'message' : one.reply ? 'answer' : 'request'}`
      : names.length === 1
        ? `${names[0]}'s messages`
        : 'the messages'
  async function tryAgain() {
    setBusy(true)
    setError('')
    try {
      for (const message of failed.data ?? [])
        await api(`/api/messages/${encodeURIComponent(message.id)}/retry`, { method: 'POST' })
      setTried(true)
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setBusy(false)
      await failed.reload()
    }
  }
  if (tried)
    return (
      <p role="status" className="mt-1 text-[0.92em]">
        Tried again: this Agent takes it in this conversation.
      </p>
    )
  return (
    <>
      {asked.length > 0 ? (
        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[0.92em]">
          <p className="m-0 min-w-0 flex-1 basis-60">
            <strong>Try again</strong> gives {what} to this Agent once more, in this conversation.
            If its model is what failed, <AgentModelLink>choose another model</AgentModelLink> for
            it first.
          </p>
          <Button
            variant="ghost"
            className="min-h-9"
            disabled={busy}
            onClick={() => void tryAgain()}
          >
            {busy ? 'Trying again…' : 'Try again'}
          </Button>
        </div>
      ) : (
        failed.data && (
          <p className="mt-1 text-[0.92em]">
            If this Agent's model keeps failing,{' '}
            <AgentModelLink>choose another model</AgentModelLink> for it.
          </p>
        )
      )}
      {error && (
        <p role="alert" className="mt-1 text-[0.92em] text-danger">
          {error}
        </p>
      )}
    </>
  )
}

/**
 * The fallback model took the turn over from a reply its provider refused (BAZ-128): who did not
 * reply and why, who answered instead, and that the next message goes to the Agent's own model.
 */
function FallbackNote({ failure, to }: { failure: ReplyFailure; to: ReplyModel }) {
  const reason = failure.reason.trim()
  return (
    <div
      role="note"
      className="my-3 flex items-start gap-2.5 rounded-r-sm border-l-[3px] border-warning bg-warning/10 px-3 py-1.5 text-[0.92em] text-chocolate"
    >
      <RefreshCw className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden="true" />
      <p className="m-0 min-w-0 break-words">
        <strong>
          {modelWords(failure, 'The model')} did not reply{reason ? ':' : '.'}
        </strong>
        {reason && <span className="whitespace-pre-wrap"> {reason}</span>}{' '}
        <strong>{modelWords(to, 'Another model')} answered instead.</strong> The next message goes
        to {failure.model ?? failure.provider ?? 'its own model'} again.{' '}
        <AgentModelLink>Fallback for this Agent</AgentModelLink>
      </p>
    </div>
  )
}

/** The model that wrote a reply in place of the Agent's own, as a small chip. */
function WrittenBy({ by }: { by: ReplyModel }) {
  const words = [by.provider, by.model].filter(Boolean).join(' · ')
  if (!words) return null
  return (
    <span
      title="Written by the fallback model"
      className="rounded-full border border-frost bg-card px-2 py-px text-[0.72rem] text-mocha"
    >
      <span className="sr-only">Written by the fallback model, </span>
      {words}
    </span>
  )
}

/**
 * The model that answered a reply, where the Agent's model is a name its server answers with one
 * of several (BAZ-158), as a small chip.
 */
function AnsweredBy({ model }: { model: string }) {
  return (
    <span
      title="The model that answered"
      className="rounded-full border border-frost bg-card px-2 py-px text-[0.72rem] text-mocha"
    >
      <span className="sr-only">Answered by </span>
      {model}
    </span>
  )
}

function MessageBubble({
  entry,
  markdownReady,
  onEdit,
  dropped = false,
  approvals,
  wake,
}: {
  entry: Exclude<RenderEntry, { type: 'tool' } | { type: 'result' }>
  markdownReady: boolean
  /** A failed turn's request: the prompt that started it (TryAgain). */
  wake?: string
  /** Shown on the last user message: edit and resend it. */
  onEdit?: () => void
  /** Struck through: an edit in progress replaces it. */
  dropped?: boolean
  approvals?: ApprovalControls
}) {
  const dropClass = dropped ? 'opacity-40 [&_.bubble-content]:line-through' : ''
  // Read aloud is offered while a speech model is ready (BAZ-096).
  const { readAloud, agentId } = useSurroundings()
  switch (entry.type) {
    case 'user':
      if (entry.content.startsWith(WAKE_PREFIX)) {
        const body = entry.content.slice(WAKE_PREFIX.length)
        return (
          <details
            data-message=""
            className={`my-3 rounded-md border border-fawn bg-ivory px-3 py-2 text-sm text-mocha ${dropClass}`}
            aria-label="Update"
          >
            <summary className="flex cursor-pointer items-baseline gap-2 font-medium">
              <span className="min-w-0 flex-1">{body.split('\n', 1)[0] || 'An update'}</span>
              <MessageTime at={entry.at} ready={markdownReady} />
            </summary>
            <p className="mt-2 text-xs">What the Agent was told</p>
            <pre className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap break-words text-xs">
              {body}
            </pre>
          </details>
        )
      }
      if (entry.content.startsWith(INBOX_WAKE_PREFIX)) {
        const body = entry.content.slice(INBOX_WAKE_PREFIX.length)
        const notes = parseInboxWake(body)
        if (notes)
          return (
            <div data-message="" className={`my-4 space-y-2 ${dropClass}`}>
              {notes.map((note, index) => (
                <TeammateMessage
                  // biome-ignore lint/suspicious/noArrayIndexKey: a wake's messages never reorder.
                  key={index}
                  note={note}
                  markdownReady={markdownReady}
                />
              ))}
              <details className="px-1 text-xs text-mocha">
                <summary className="flex cursor-pointer items-baseline gap-2">
                  <span className="min-w-0 flex-1">What the Agent was told</span>
                  <MessageTime at={entry.at} ready={markdownReady} />
                </summary>
                <pre className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap break-words">
                  {body}
                </pre>
              </details>
            </div>
          )
        return (
          <details
            data-message=""
            className={`my-3 rounded-md border border-fawn bg-ivory px-3 py-2 text-sm text-mocha ${dropClass}`}
            aria-label="Teammate update"
          >
            <summary className="flex cursor-pointer items-baseline gap-2 font-medium">
              <span className="min-w-0 flex-1">{inboxUpdateLabel(body)}</span>
              <MessageTime at={entry.at} ready={markdownReady} />
            </summary>
            <p className="mt-2 text-xs">Original message and Agent instructions</p>
            <pre className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap break-words text-xs">
              {body}
            </pre>
          </details>
        )
      }
      return (
        <div
          data-message=""
          // The timeline has a mark for each of the reader's own messages: one told to the
          // working Agent gets its mark where the Agent reads it.
          {...(entry.told !== undefined
            ? { 'data-told': 'waiting' }
            : { 'data-mark': 'turn', 'data-mark-at': entry.at })}
          className={`group relative my-3 flex flex-col items-end ${dropClass}`}
        >
          <span className="sr-only">you</span>
          {drawable(entry.images).length > 0 && (
            <div className="mb-1 flex max-w-[85%] flex-wrap justify-end gap-1">
              {drawable(entry.images).map((image, index) => (
                <img
                  // biome-ignore lint/suspicious/noArrayIndexKey: a message's images never reorder.
                  key={index}
                  src={imageSource(image)}
                  alt="attachment"
                  loading="lazy"
                  className="max-h-48 rounded-md border border-sapphire-light"
                />
              ))}
            </div>
          )}
          {undrawn(entry.images) > 0 && (
            <p className="m-0 mb-1 text-xs text-mocha">
              {undrawn(entry.images) === 1
                ? 'With a picture'
                : `With ${undrawn(entry.images)} pictures`}
            </p>
          )}
          {entry.files && entry.files.length > 0 && (
            <div className="mb-1 flex max-w-[85%] flex-wrap justify-end gap-1.5">
              {entry.files.map((file, index) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: a message's files never reorder.
                <SentFileTile key={index} agentId={agentId} file={file} />
              ))}
            </div>
          )}
          {entry.content && <UserText content={entry.content} />}
          {entry.told !== undefined && (
            <p role="status" className="m-0 mt-1 max-w-[85%] text-right text-xs text-mocha">
              The Agent reads this after the step it is at. If the turn ends first, it is sent as a
              follow-up.
            </p>
          )}
          {(onEdit || (entry.at && markdownReady)) && (
            <div className="mt-1 flex items-center gap-2">
              {onEdit && (
                // Under the message it changes; shown on hover and keyboard focus, and always on
                // a touch screen, which has no hover.
                <button
                  type="button"
                  onClick={onEdit}
                  title="Edit and resend: replaces the last turn"
                  className="rounded-md px-2 py-0.5 text-xs font-semibold text-mocha opacity-0 transition hover:bg-sapphire-glow hover:text-sapphire focus-visible:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100"
                >
                  Edit
                </button>
              )}
              <MessageTime at={entry.at} ready={markdownReady} />
            </div>
          )}
        </div>
      )
    case 'assistant':
      return (
        <div
          data-message=""
          className={`group/message my-3 flex flex-col items-start ${dropClass}`}
        >
          <span className="sr-only">Agent</span>
          <Markdown
            text={entry.content}
            ready={markdownReady}
            className="md-content bubble-content w-full leading-[1.55] text-chocolate"
            {...(entry.named ? { named: entry.named } : {})}
          />
          {((entry.at && markdownReady) ||
            entry.by ||
            entry.answered ||
            (readAloud && entry.content.trim())) && (
            <div className="mt-1 flex items-center gap-2">
              {entry.by && <WrittenBy by={entry.by} />}
              {entry.answered && <AnsweredBy model={entry.answered} />}
              <MessageTime at={entry.at} ready={markdownReady} />
              {readAloud && entry.content.trim() && (
                <ReadAloud text={entry.content} agentId={agentId} />
              )}
            </div>
          )}
        </div>
      )
    case 'images':
      return (
        <div className={`my-2 space-y-2 ${dropClass}`}>
          {entry.images.map((image, index) => (
            <img
              // biome-ignore lint/suspicious/noArrayIndexKey: a result's images never reorder.
              key={index}
              src={imageSource(image)}
              alt="screenshot"
              loading="lazy"
              className="block max-w-full rounded-md border border-fawn"
            />
          ))}
        </div>
      )
    case 'command_approval':
      return (
        <CommandApprovalCard
          approval={entry.approval}
          busy={approvals?.busy[entry.approval.id] ?? false}
          error={approvals?.errors[entry.approval.id]}
          onDecision={approvals?.decide}
        />
      )
    case 'system':
      return (
        <div className="my-3 rounded-r-sm border-l-[3px] border-sapphire bg-sapphire-glow px-3 py-1.5 text-[0.9em] text-sapphire-deep">
          <span className="mr-2 font-semibold">Bazilion</span>
          <span className="whitespace-pre-wrap">{entry.content}</span>
        </div>
      )
    case 'stopped':
      return entry.reason === 'failed' && entry.failure ? (
        <ReplyFailed
          failure={entry.failure}
          {...(entry.before ? { before: entry.before } : {})}
          {...(wake ? { wake } : {})}
        />
      ) : (
        <p className="my-2 px-1 text-[0.85em] italic text-muted-foreground">
          {entry.reason === 'cancelled' ? 'Stopped.' : 'This reply failed.'}
        </p>
      )
    case 'fallback':
      return <FallbackNote failure={entry.failure} to={entry.to} />
    case 'pictures_unread':
      return (
        <p className="my-2 px-1 text-[0.85em] text-warning">{picturesUnreadLine(entry.model)}</p>
      )
    case 'error':
      return (
        <div className="my-3 rounded-r-sm border-l-[3px] border-danger bg-danger/10 px-3 py-1 text-[0.92em] text-danger">
          {entry.content}
        </div>
      )
    case 'compacted':
      return <CompactedDivider mark={entry.mark} markdownReady={markdownReady} />
    case 'compacting':
      return entry.state === 'failed' ? (
        <div
          role="alert"
          className="my-3 rounded-r-sm border-l-[3px] border-danger bg-danger/10 px-3 py-1 text-[0.92em] text-danger"
        >
          Could not summarize older messages: {entry.error}
        </div>
      ) : (
        <p role="status" className="my-2 flex items-center gap-2 px-1 text-[0.85em] text-mocha">
          {entry.state === 'running' && (
            <span className="size-[7px] animate-pulse rounded-full bg-success" aria-hidden="true" />
          )}
          {entry.state === 'running'
            ? 'Summarizing older messages to make room…'
            : 'Older messages summarized to make room.'}
        </p>
      )
  }
}

/**
 * Where a compaction summarized the conversation. The messages above stay for the reader; the
 * Agent reads the summary in their place.
 */
function CompactedDivider({
  mark,
  markdownReady,
}: {
  mark: CompactionMark
  markdownReady: boolean
}) {
  const size = formatContext(mark.tokensBefore)
  return (
    <details data-mark="summary" className="group my-5 text-[0.85em] text-mocha">
      <summary className="flex cursor-pointer list-none items-center gap-3 rounded-md [&::-webkit-details-marker]:hidden">
        <span className="h-px flex-1 bg-fawn" aria-hidden="true" />
        <span className="min-w-0 text-center">
          Older messages summarized to make room{size ? ` (${size} tokens)` : ''} ·{' '}
          <span className="font-semibold text-sapphire-deep group-open:hidden">
            Show the summary
          </span>
          <span className="hidden font-semibold text-sapphire-deep group-open:inline">
            Hide the summary
          </span>
        </span>
        <span className="h-px flex-1 bg-fawn" aria-hidden="true" />
      </summary>
      <div className="mt-2 rounded-md border border-frost bg-muted px-3 py-2 text-chocolate">
        <p className="m-0 mb-1.5 text-[0.92em] text-mocha">
          The Agent reads this summary in place of the messages above; they stay here for you.
        </p>
        <Markdown text={mark.summary} ready={markdownReady} className="md-content" />
      </div>
    </details>
  )
}

const LONG_LINES = 14
const LONG_CHARS = 1_400
const SHOWN_LINES = 8

/** The operator's words. A very long message (a pasted log, a review) starts folded. */
function UserText({ content }: { content: string }) {
  const [open, setOpen] = useState(false)
  const lines = content.split('\n')
  const long = lines.length > LONG_LINES || content.length > LONG_CHARS
  const shown =
    !long || open
      ? content
      : lines
          .slice(0, SHOWN_LINES)
          .join('\n')
          .slice(0, LONG_CHARS / 2)
  return (
    <div className="bubble-content max-w-[85%] rounded-[10px_10px_4px_10px] border border-sapphire-light bg-sapphire-glow px-3 py-2 text-chocolate">
      <div data-mark-text="" className="whitespace-pre-wrap break-words">
        {shown}
        {long && !open ? '…' : ''}
      </div>
      {long && (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="unstyled mt-1.5 text-[0.82em] font-semibold text-sapphire-deep hover:underline"
        >
          {open ? 'Show less' : `Show the whole message (${lines.length} lines)`}
        </button>
      )}
    </div>
  )
}

/** A slash-command note, shown after the entry that was last when it was produced. */
export interface TranscriptNote {
  id: number
  content: string
  afterIndex: number
}

/** A run of work: the steps, then the files it delivered side by side. */
const WorkBlock = memo(WorkSteps, (before, after) => {
  // A run is grouped again each time the transcript is drawn: the same steps and files are the
  // same run.
  const a = before.block
  const b = after.block
  return (
    before.dropped === after.dropped &&
    before.working === after.working &&
    a.items.length === b.items.length &&
    a.items.every((item, index) => item === b.items[index]) &&
    a.resultIds.length === b.resultIds.length &&
    a.resultIds.every((id, index) => id === b.resultIds[index])
  )
})

function WorkSteps({
  block,
  dropped,
  working,
}: {
  block: Extract<TranscriptBlock, { type: 'work' }>
  dropped: boolean
  working: boolean
}) {
  const { team } = useSurroundings()
  return (
    <>
      {block.items.length > 0 && (
        <StepsBlock items={block.items} dimmed={dropped} working={working} />
      )}
      {block.resultIds.length > 0 && (
        <div
          className={`my-3 grid grid-cols-[repeat(auto-fit,minmax(min(15rem,100%),1fr))] gap-3 ${
            dropped ? 'opacity-40' : ''
          }`}
        >
          {block.resultIds.map((resultId) => (
            <ResultTile
              key={resultId}
              resultId={resultId}
              {...(team ? { open: { view: 'files', result: resultId }, merge: true } : {})}
            />
          ))}
        </div>
      )}
    </>
  )
}

/**
 * The transcript: entries grouped into blocks, with each slash-command note after the entry that
 * was last when it was produced.
 */
export function TranscriptBlocks({
  entries,
  notes = [],
  markdownReady,
  editableEntry = -1,
  replacedFrom = -1,
  onEdit,
  approvals,
  working = false,
}: {
  entries: readonly RenderEntry[]
  notes?: readonly TranscriptNote[]
  markdownReady: boolean
  /** A turn of the Agent runs: the steps at the end are the ones it is at. */
  working?: boolean
  /** The entry that offers "edit" (-1: none). */
  editableEntry?: number
  /** While editing, entries from here on are about to be replaced (-1: none). */
  replacedFrom?: number
  onEdit?: () => void
  approvals?: ApprovalControls
}) {
  // Progress cards show once per task, in the state of its latest call. The same board while the
  // cards are the same: a turn's events draw no card again.
  const lastBoard = useRef<ProgressBoard | null>(null)
  const board = useMemo(() => {
    const next = progressBoard(entries)
    if (lastBoard.current && sameBoard(lastBoard.current, next)) return lastBoard.current
    lastBoard.current = next
    return next
  }, [entries])
  const out: ReactNode[] = []
  let next = 0
  // A note made when `afterIndex` entries existed goes before the block that starts there.
  const flush = (upTo: number) => {
    while (next < notes.length && (notes[next]?.afterIndex ?? 0) <= upTo) {
      const note = notes[next] as TranscriptNote
      out.push(
        <Bubble key={`note-${note.id}`} entry={noteEntry(note)} markdownReady={markdownReady} />,
      )
      next++
    }
  }
  // A line before the first message of each day, once the browser's time zone is known. Steps
  // are as old as the message that asked for them: a day that starts with steps (a summarized
  // conversation opens with what was kept, which may be an Agent at work) has its line above them.
  let day: string | null = null
  const blocks = groupEntries(entries)
  const last = blocks[blocks.length - 1]
  // The prompt of the turn the blocks are in, when another Agent's message started it.
  let wake: string | undefined
  for (const block of blocks) {
    flush(block.index)
    if (block.type !== 'work' && block.entry.type === 'user')
      wake = block.entry.content.startsWith(INBOX_WAKE_PREFIX)
        ? block.entry.content.slice(INBOX_WAKE_PREFIX.length)
        : undefined
    const written =
      block.type === 'work' ? block.at : 'at' in block.entry ? block.entry.at : undefined
    const at = markdownReady ? written : undefined
    if (at && dayKey(at) !== day) {
      day = dayKey(at)
      out.push(<DayDivider key={`day-${block.index}`} at={at} />)
    }
    const dropped = replacedFrom >= 0 && block.index >= replacedFrom
    out.push(
      block.type === 'work' ? (
        <WorkBlock
          key={block.index}
          block={block}
          dropped={dropped}
          // The Agent is at the steps nothing follows yet; text after them means it moved on.
          working={working && block === last}
        />
      ) : (
        <Bubble
          key={block.index}
          entry={block.entry}
          markdownReady={markdownReady}
          dropped={dropped}
          onEdit={block.index === editableEntry ? onEdit : undefined}
          // Only a command's card uses them: deciding one draws no other message again.
          approvals={block.entry.type === 'command_approval' ? approvals : undefined}
          wake={block.entry.type === 'stopped' ? wake : undefined}
        />
      ),
    )
  }
  // Notes anchored past the end (the tail was replaced by an edit) stay visible at the bottom.
  flush(Number.POSITIVE_INFINITY)
  return (
    <SurroundingsProvider>
      <ProgressContext.Provider value={board}>{out}</ProgressContext.Provider>
    </SurroundingsProvider>
  )
}

/** A slash-command note as an entry, the same object for the same note. */
const noteEntries = new WeakMap<TranscriptNote, RenderEntry>()
function noteEntry(
  note: TranscriptNote,
): Exclude<RenderEntry, { type: 'tool' } | { type: 'result' }> {
  let entry = noteEntries.get(note)
  if (!entry) {
    entry = { type: 'system', content: note.content }
    noteEntries.set(note, entry)
  }
  return entry as Exclude<RenderEntry, { type: 'tool' } | { type: 'result' }>
}

/**
 * A conversation's messages, read-only (an earlier conversation). Drawn again only when they
 * change: not when the page around it is (a navigation, the list's width). `start` is where they
 * begin in the conversation, when its earlier parts stand before them (`EarlierParts`).
 */
export const ReadOnlyTranscript = memo(function ReadOnlyTranscript({
  messages,
  compactions,
  start = 0,
}: {
  messages: ProviderMessage[]
  compactions?: CompactionMark[]
  start?: number
}) {
  const markdownReady = useMarkdownReady()
  const entries = useMemo(
    () => projectMessages(messages, compactions, start),
    [messages, compactions, start],
  )
  return (
    <section aria-label="Conversation history" data-tail={start}>
      <TranscriptBlocks entries={entries} markdownReady={markdownReady} />
    </section>
  )
})

/**
 * The parts of a conversation before the messages its page holds: one line each, which says from
 * when to when its messages were written, and shows them when asked. The Agent reads a summary in
 * their place; they are kept for the reader, and read from the daemon when they are shown.
 */
export const EarlierParts = memo(function EarlierParts({
  parts,
  shown,
  start,
  compactions,
  onShow,
  onHide,
}: {
  parts: readonly EarlierPart[]
  /** The parts that are shown, or on their way, by where each starts. */
  shown: ReadonlyMap<number, EarlierShown>
  /** Where the page's own messages start. */
  start: number
  compactions: readonly CompactionMark[]
  onShow: (part: EarlierPart) => void
  onHide: (part: EarlierPart) => void
}) {
  const markdownReady = useMarkdownReady()
  return parts.map((part) => (
    <EarlierMessages
      key={part.from}
      part={part}
      state={shown.get(part.from)}
      start={start}
      compactions={compactions}
      markdownReady={markdownReady}
      onShow={onShow}
      onHide={onHide}
    />
  ))
})

/** What the button of an earlier part says, by turns. */
const EARLIER_ACTIONS = ['Show them', 'Loading…', 'Hide them'] as const

const EarlierMessages = memo(function EarlierMessages({
  part,
  state,
  start,
  compactions,
  markdownReady,
  onShow,
  onHide,
}: {
  part: EarlierPart
  state: EarlierShown | undefined
  start: number
  compactions: readonly CompactionMark[]
  markdownReady: boolean
  onShow: (part: EarlierPart) => void
  onHide: (part: EarlierPart) => void
}) {
  const messages = state?.status === 'shown' ? state.messages : null
  const entries = useMemo(
    () => (messages ? projectMessages(messages, [], part.from) : []),
    [messages, part.from],
  )
  const summaries = useMemo(
    () => (messages ? summariesAfter(part, { start }, compactions) : []),
    [messages, part, start, compactions],
  )
  const count = part.to - part.from
  // The times are the browser's: said once the page runs there.
  const when =
    markdownReady && part.firstAt && part.lastAt ? timeRange(part.firstAt, part.lastAt) : ''
  const label = `Earlier messages${when ? `, ${when}` : ''}`
  return (
    <section
      aria-label={label}
      // Inside the conversation's live region: messages shown here are old, and not read out as
      // if they had just come in.
      aria-live="off"
      // Where it starts in the conversation: the place kept for a reader names it.
      data-earlier={part.from}
      data-mark="earlier"
      data-mark-at={part.firstAt}
      data-mark-end={part.lastAt}
    >
      <div className="my-2 flex items-center gap-3 text-[0.85em] text-mocha">
        <span className="h-px flex-1 bg-fawn" aria-hidden="true" />
        <p className="m-0 min-w-0 text-center">
          Earlier messages{when ? ` · ${when}` : ''} · {count} message{count === 1 ? '' : 's'} ·{' '}
          <button
            type="button"
            aria-expanded={messages !== null}
            disabled={state?.status === 'loading'}
            onClick={() => (messages ? onHide(part) : onShow(part))}
            className="unstyled inline-grid font-semibold text-sapphire-deep hover:underline disabled:text-mocha disabled:no-underline"
          >
            {/* As wide as its widest word, so that the line wraps the same whatever it says: a
                line one word wraps and the next does not would move under the reader's pointer. */}
            {EARLIER_ACTIONS.map((action) => (
              <span key={action} aria-hidden="true" className="invisible col-start-1 row-start-1">
                {action}
              </span>
            ))}
            <span className="col-start-1 row-start-1">
              {state?.status === 'loading' ? 'Loading…' : messages ? 'Hide them' : 'Show them'}
            </span>
          </button>
        </p>
        <span className="h-px flex-1 bg-fawn" aria-hidden="true" />
      </div>
      {state?.status === 'failed' && (
        <p role="alert" className="m-0 mb-2 text-center text-sm text-danger">
          These messages could not be read: {state.error}
        </p>
      )}
      {messages && (
        <>
          <TranscriptBlocks entries={entries} markdownReady={markdownReady} />
          {summaries.map((mark) => (
            <CompactedDivider key={mark.at} mark={mark} markdownReady={markdownReady} />
          ))}
        </>
      )}
    </section>
  )
})

/**
 * Where a picture of the conversation is shown from: its bytes while a turn runs, the daemon's
 * address for it in the conversation's history.
 */
/** The pictures that can be drawn: those with their bytes, or with where the daemon serves them. */
function drawable(images: readonly ToolResultImage[] | undefined): readonly ToolResultImage[] {
  return (images ?? []).filter((image) => image.url || image.data)
}

/** How many pictures are told of without anything to draw: of a message not saved yet. */
function undrawn(images: readonly ToolResultImage[] | undefined): number {
  return (images?.length ?? 0) - drawable(images).length
}

function imageSource(image: ToolResultImage): string {
  return image.url ?? `data:${image.mimeType};base64,${image.data ?? ''}`
}
