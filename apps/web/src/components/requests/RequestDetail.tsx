// One request to the model in detail: what it carried, part by part (Contents), where its start
// first differs from the request before (Change), and the body as it was sent (Body).

import type {
  ModelRequestItem,
  ModelRequestResponse,
  ModelRequestSummary,
} from '@bazilion/api-types'
import { ChevronRight, Copy, Download, FileJson } from 'lucide-react'
import { type ReactNode, type Ref, useEffect, useMemo, useRef, useState } from 'react'
import { api, errorMessage } from '../../lib/api'
import { dayLabel } from '../../lib/message-time'
import {
  characters,
  counted,
  duration,
  groupItems,
  imageCount,
  keptLabel,
  type PartGroup,
  pathLabel,
  percent,
  prettyBody,
  promptOf,
  REPLY_WORDS,
  readable,
  readPointer,
  replyState,
  sentTime,
  startBroken,
  startLabel,
  stopWords,
  wordDiff,
} from '../../lib/model-requests'
import { cn } from '../../lib/utils'
import { Button } from '../Button'
import { copyText } from '../CopyButton'
import { Segmented } from '../Segmented'
import {
  CardBody,
  CardToolbar,
  Chip,
  Fact,
  Facts,
  GroupHeader,
  Notice,
  SetupCard,
} from '../ui/parts'

export type DetailView = 'contents' | 'change' | 'body'

const VIEWS: ReadonlyArray<{ id: DetailView; label: string }> = [
  { id: 'contents', label: 'Contents' },
  { id: 'change', label: 'Change' },
  { id: 'body', label: 'Body' },
]

/**
 * Text that keeps its lines, in a box of its own that scrolls. The keyboard reaches it, to scroll
 * it, and its name says what it holds.
 */
function CodeBox({
  label,
  className,
  ref,
  children,
}: {
  label: string
  className?: string
  ref?: Ref<HTMLElement>
  children: ReactNode
}) {
  return (
    <section
      ref={ref}
      aria-label={label}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: a box that scrolls is scrolled by keyboard once it has the focus.
      tabIndex={0}
      className={cn(
        'relative overflow-auto rounded-lg border border-border bg-muted p-3 focus-visible:outline-offset-[-2px]',
        className,
      )}
    >
      <pre className="m-0 whitespace-pre-wrap break-words font-mono text-xs leading-[1.5] text-foreground">
        {children}
      </pre>
    </section>
  )
}

export function RequestDetail({
  summary,
  previous,
  detail,
  error,
  waiting,
  path,
  view,
  onView,
}: {
  /** The request as the list has it now: its reply may have come since the detail loaded. */
  summary: ModelRequestSummary
  /** The number of the request before it in the list; null for the first. */
  previous: number | null
  /** Null while it loads. */
  detail: ModelRequestResponse | null
  error: string | null
  /** Its reply may still come. */
  waiting: boolean
  /** The address of this request (`…/requests/:n`). */
  path: string
  view: DetailView
  onView: (view: DetailView) => void
}) {
  const prompt = promptOf(summary.reply?.usage)
  const reply = replyState(summary, waiting)
  const took = summary.reply ? summary.reply.endedAt - summary.sentAt : null
  const first = summary.reply?.firstTokenMs ?? null
  const kept = keptLabel(summary.start)
  return (
    <SetupCard
      labelledBy="request-detail"
      icon={<FileJson className="size-5" />}
      title={`Request ${summary.n}`}
      description={
        <>
          {dayLabel(summary.sentAt)}, {sentTime(summary.sentAt)} · {summary.model}
          <span className="block text-xs">
            {summary.provider} · {summary.api}
          </span>
        </>
      }
      action={
        reply.kind === 'error' ? (
          <Chip tone="warning">Error</Chip>
        ) : reply.kind === 'ok' ? null : (
          <Chip tone="neutral">No reply</Chip>
        )
      }
    >
      <Facts>
        <Fact label="Prompt">
          {prompt ? (
            <>
              {counted(prompt.total, 'token')}
              <span className="block text-xs font-normal text-muted-foreground">
                {prompt.cached.toLocaleString()} read from the cache
                {prompt.total > 0 ? ` (${percent(prompt.cached / prompt.total)})` : ''},{' '}
                {prompt.processed.toLocaleString()} processed
                {summary.reply?.usage?.cacheWrite
                  ? `, of which ${summary.reply.usage.cacheWrite.toLocaleString()} written to the cache`
                  : ''}
              </span>
            </>
          ) : (
            'Not said'
          )}
        </Fact>
        {reply.kind === 'error' ? (
          <Fact label="Reply" tone="warning">
            {reply.text}
          </Fact>
        ) : reply.kind !== 'ok' ? (
          <Fact label="Reply">{REPLY_WORDS[reply.kind]}</Fact>
        ) : (
          (summary.reply?.usage || reply.stopReason) && (
            <Fact label="Reply">
              {summary.reply?.usage && counted(summary.reply.usage.output, 'token')}
              {reply.stopReason && (
                <span className="block text-xs font-normal text-muted-foreground">
                  {stopWords(reply.stopReason)}
                </span>
              )}
            </Fact>
          )
        )}
        {took !== null && (
          <Fact label="Took">
            {duration(took)}
            {first !== null && `, the first token after ${duration(first)}`}
          </Fact>
        )}
        <Fact label="Start" tone={startBroken(summary.start) ? 'warning' : undefined}>
          {startLabel(summary.start)}
          {kept && `, ${kept}`}
        </Fact>
      </Facts>
      <CardToolbar>
        <Segmented label="Show" value={view} options={VIEWS} onChange={onView} />
      </CardToolbar>
      {detail ? (
        view === 'contents' ? (
          <Contents detail={detail} />
        ) : view === 'change' ? (
          <Change detail={detail} previous={previous} />
        ) : (
          <Body detail={detail} path={path} />
        )
      ) : (
        <CardBody>
          {error ? (
            <Notice role="alert" title="This request could not be loaded.">
              {error}
            </Notice>
          ) : (
            <p role="status" className="m-0 text-sm text-muted-foreground">
              Loading the request…
            </p>
          )}
        </CardBody>
      )}
    </SetupCard>
  )
}

/** The items of each part, each opening to its value in the body. */
function Contents({ detail }: { detail: ModelRequestResponse }) {
  const groups = useMemo(() => groupItems(detail.items), [detail.items])
  if (groups.length === 0) {
    return (
      <CardBody>
        <p className="m-0 text-sm text-muted-foreground">Nothing is listed for this request.</p>
      </CardBody>
    )
  }
  return (
    <div>
      {groups.map((group) => (
        <section key={group.part} aria-label={group.title}>
          <GroupHeader
            title={group.title}
            meta={characters(group.chars)}
            action={<GroupChanges group={group} />}
          />
          <ul className="m-0 list-none p-0">
            {group.items.map((item) => (
              <Item key={item.pointer} item={item} payload={detail.payload} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  )
}

function GroupChanges({ group }: { group: PartGroup }) {
  const said = [
    group.changed > 0 && `${group.changed} changed`,
    group.added > 0 && `${group.added} added`,
  ].filter(Boolean)
  return said.length > 0 ? (
    <span className={group.changed > 0 ? 'text-warning' : 'text-muted-foreground'}>
      {said.join(', ')}
    </span>
  ) : (
    <span className="font-normal text-muted-foreground">As before</span>
  )
}

function ItemStatus({ status }: { status: ModelRequestItem['status'] }) {
  if (status === 'changed') return <Chip tone="warning">Changed</Chip>
  if (status === 'added') return <Chip tone="neutral">Added</Chip>
  return <span className="w-16 shrink-0 text-right text-xs text-muted-foreground">Same</span>
}

function Item({ item, payload }: { item: ModelRequestItem; payload: unknown }) {
  const [open, setOpen] = useState(false)
  const value = open ? readPointer(payload, item.pointer) : null
  return (
    <li className="border-t border-border">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((shown) => !shown)}
        className="flex min-h-11 w-full items-center gap-3 px-4 py-1.5 text-left text-sm text-foreground hover:bg-accent/40 focus-visible:outline-offset-[-2px] sm:px-5"
      >
        <ChevronRight
          aria-hidden="true"
          className={cn(
            'size-4 shrink-0 text-muted-foreground transition-transform',
            open && 'rotate-90',
          )}
        />
        <span className="min-w-0 flex-1 break-words font-medium">{item.label}</span>
        <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
          {characters(item.chars)}
        </span>
        <ItemStatus status={item.status} />
      </button>
      {value && (
        <div className="px-4 pb-3 sm:px-5">
          {value.found ? (
            <CodeBox label={`${item.label}, as sent`} className="max-h-96">
              {readable(value.value)}
            </CodeBox>
          ) : (
            <p className="m-0 text-sm text-muted-foreground">
              Not in the body as it is shown here.
            </p>
          )}
        </div>
      )}
    </li>
  )
}

/**
 * Where the start first differs from the request it was compared with, and the value there,
 * before and now. A change names that request (`previous`); for a start that did not change it is
 * the one before in the list, which leaves out a request that cannot be read, as the comparison
 * does.
 */
function Change({ detail, previous }: { detail: ModelRequestResponse; previous: number | null }) {
  const start = detail.request.start
  const change = detail.change
  const compared = change?.previous ?? previous
  const before = compared === null ? 'The request before it' : `Request ${compared}`
  let said: ReactNode
  if (start.kind === 'first') {
    said = (
      <Notice tone="neutral">
        The first request recorded in this conversation: there is nothing before it to compare it
        with.
      </Notice>
    )
  } else if (start.kind === 'kept') {
    said = (
      <Notice tone="success">
        It starts as {before.toLowerCase()} did: its tools, system prompt and earlier messages could
        all be read from the provider’s cache.
      </Notice>
    )
  } else if (start.kind === 'model') {
    said = (
      <Notice tone="warning">
        {before} went to {start.previous}. A provider keeps its cache for each model, so none of it
        could be read.
      </Notice>
    )
  } else {
    said = (
      <Notice tone="warning" title={`Changed at ${pathLabel(start.part, start.path)}`}>
        {before} started the same way up to there, {percent(start.keptShare)} of the prompt.
        Everything after it had to be processed again.
      </Notice>
    )
  }
  return (
    <CardBody>
      {said}
      {change && <ChangedValue before={change.before} after={change.after} />}
    </CardBody>
  )
}

function ChangedValue({ before, after }: { before: unknown; after: unknown }) {
  // Each part keyed by where it starts in the text before and in the text now.
  const parts = useMemo(() => {
    let was = 0
    let now = 0
    return wordDiff(readable(before), readable(after)).map((part) => {
      const key = `${part.kind}:${was}:${now}`
      if (part.kind !== 'added') was += part.text.length
      if (part.kind !== 'removed') now += part.text.length
      return { ...part, key }
    })
  }, [before, after])
  const box = useRef<HTMLElement | null>(null)
  // A long value opens on its first change.
  useEffect(() => {
    const element = box.current
    const first = element?.querySelector<HTMLElement>('del, ins')
    if (element && first)
      element.scrollTop = Math.max(0, first.offsetTop - element.clientHeight / 3)
  }, [])
  return (
    <div className="grid gap-2">
      <p className="m-0 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span>
          <del className="rounded-sm bg-danger/15 px-0.5 text-foreground decoration-danger">
            Struck through
          </del>
          : before
        </span>
        <span>
          <ins className="rounded-sm bg-success/15 px-0.5 text-foreground decoration-success">
            Underlined
          </ins>
          : now
        </span>
      </p>
      <CodeBox ref={box} label="The value there, before and now, word by word" className="max-h-96">
        {parts.map((part) =>
          part.kind === 'same' ? (
            <span key={part.key}>{part.text}</span>
          ) : part.kind === 'removed' ? (
            <del
              key={part.key}
              className="mr-0.5 rounded-sm bg-danger/15 text-foreground decoration-danger"
            >
              <span className="sr-only">[before: </span>
              {part.text}
              <span className="sr-only">]</span>
            </del>
          ) : (
            <ins
              key={part.key}
              className="rounded-sm bg-success/15 text-foreground decoration-success"
            >
              <span className="sr-only">[now: </span>
              {part.text}
              <span className="sr-only">]</span>
            </ins>
          ),
        )}
      </CodeBox>
    </div>
  )
}

/** Save text as a file through the browser. */
function save(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }))
  const link = document.createElement('a')
  link.href = url
  link.download = name
  document.body.append(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(url)
}

/** The body as sent, to read, copy or save; with the images' data when asked for. */
function Body({ detail, path }: { detail: ModelRequestResponse; path: string }) {
  const text = useMemo(() => prettyBody(detail.payload), [detail.payload])
  const images = useMemo(() => imageCount(detail.payload), [detail.payload])
  const [copied, setCopied] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const name = `request-${detail.request.n}.json`

  async function withImages() {
    setBusy(true)
    setError(null)
    try {
      const whole = await api<ModelRequestResponse>(`${path}?images=true`)
      save(name, prettyBody(whole.payload))
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setBusy(false)
    }
  }

  return (
    <CardBody>
      {images > 0 && (
        <Notice
          tone="neutral"
          title={`The data of its ${counted(images, 'image')} is left out here.`}
          actions={
            <Button variant="ghost" disabled={busy} onClick={() => void withImages()}>
              <Download className="size-4" aria-hidden="true" />
              {busy ? 'Getting it…' : 'Download it with the images'}
            </Button>
          }
        >
          Each shows as a note of its type and size.
        </Notice>
      )}
      {error && (
        <Notice role="alert" title="The body could not be downloaded.">
          {error}
        </Notice>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="ghost"
          onClick={() =>
            void copyText(text).then((ok) => {
              if (!ok) return
              setCopied(true)
              setTimeout(() => setCopied(false), 1500)
            })
          }
        >
          <Copy className="size-4" aria-hidden="true" />
          {copied ? 'Copied' : 'Copy'}
        </Button>
        <Button variant="ghost" onClick={() => save(name, text)}>
          <Download className="size-4" aria-hidden="true" />
          Download {name}
        </Button>
        <span className="text-xs text-muted-foreground">{characters(text.length)}</span>
      </div>
      <CodeBox label="The body as sent" className="max-h-[60dvh]">
        {text}
      </CodeBox>
    </CardBody>
  )
}
