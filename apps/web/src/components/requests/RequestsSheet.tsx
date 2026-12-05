// The requests Bazilion sent the model for the conversation on screen (BAZ-120), recorded while
// Developer tools are on: one bar per request with what the provider's cache gave and what it
// processed again, the list, and one request in detail. It loads again when a turn of its Agent
// starts or ends, keeping what is on screen meanwhile.

import type {
  ModelRequestListResponse,
  ModelRequestResponse,
  ModelRequestSummary,
} from '@bazilion/api-types'
import { formatTokens } from '@bazilion/api-types'
import { BarChart3, List, Wrench } from 'lucide-react'
import { memo, useEffect, useRef, useState } from 'react'
import { useAgentActivity, useTurnsEndedOf } from '../../lib/activity'
import { api } from '../../lib/api'
import {
  counted,
  duration,
  keptLabel,
  percent,
  promptOf,
  REPLY_WORDS,
  replyState,
  requestsPath,
  sentTime,
  startBroken,
  startLabel,
  tookMs,
  totals,
} from '../../lib/model-requests'
import { useResource } from '../../lib/use-resource'
import { cn } from '../../lib/utils'
import { Button } from '../Button'
import { ConfirmDialog } from '../ConfirmDialog'
import { CardEmpty, Notice, SetupCard } from '../ui/parts'
import { RequestBars, StartMark } from './RequestBars'
import { type DetailView, RequestDetail } from './RequestDetail'

/** Where Developer tools are turned on. */
export const DEVELOPER_TOOLS_HREF = '/config/system#system-developer'

/**
 * Whether the ways into the sheet show: while Developer tools record requests, and after they
 * are turned off for as long as the conversation on screen keeps requests recorded before, so
 * that they can still be read and deleted. Only then is that conversation's list asked for, and
 * again when a sheet closes, since a delete there may have emptied it.
 */
export function useRequestsShown({
  recording,
  agentId,
  conversationId,
  section,
}: {
  /** Developer tools record requests now. */
  recording: boolean
  agentId: string | null
  /** The conversation on screen; null while the Agent has none. */
  conversationId: string | null
  /** The sheet open over the workspace. */
  section: string | undefined
}): boolean {
  const path =
    !recording && agentId && conversationId ? requestsPath(agentId, conversationId) : null
  // The address of a list that has requests: what another conversation kept says nothing here.
  const kept = useResource(
    (signal) =>
      path
        ? api<ModelRequestListResponse>(path, { signal }).then((list) =>
            list.requests.length > 0 ? path : null,
          )
        : Promise.resolve(null),
    [path],
    { refreshOn: section },
  )
  return recording || (path !== null && kept.data === path)
}

export function RequestsSheet({
  agentId,
  conversationId,
}: {
  agentId: string
  /** The conversation on screen; null while the Agent has none. */
  conversationId: string | null
}) {
  if (!conversationId) {
    return (
      <Notice tone="neutral">
        This Agent has no conversation yet. Its requests to the model show here once it has one.
      </Notice>
    )
  }
  return <ConversationRequests agentId={agentId} conversationId={conversationId} />
}

function ConversationRequests({
  agentId,
  conversationId,
}: {
  agentId: string
  conversationId: string
}) {
  // This Agent's activity alone: another Agent at work draws nothing here.
  const working = useAgentActivity(agentId)?.working ?? false
  const ended = useTurnsEndedOf(agentId)
  const path = requestsPath(agentId, conversationId)
  // Again when a turn of this Agent starts (its first request waits for its reply) and when one
  // ends; other Agents' turns change nothing here.
  const list = useResource((signal) => api<ModelRequestListResponse>(path, { signal }), [path], {
    refreshOn: `${ended}:${working}`,
  })
  if (!list.data) {
    return list.error ? (
      <Notice role="alert" title="The requests could not be loaded.">
        {list.error}
      </Notice>
    ) : (
      <p role="status" className="m-0 text-sm text-muted-foreground">
        Loading the requests…
      </p>
    )
  }
  return <RequestsBoard path={path} data={list.data} working={working} onChanged={list.reload} />
}

/** The bars, the list and one request, for a conversation's recorded requests. */
export function RequestsBoard({
  path,
  data,
  working,
  onChanged,
}: {
  /** The conversation's requests (`…/requests`). */
  path: string
  data: ModelRequestListResponse
  /** Its Agent is working: the newest request's reply may still come. */
  working: boolean
  /** Resolves once the list was read again. */
  onChanged: () => Promise<void>
}) {
  const { requests, recording } = data
  const [picked, setPicked] = useState<number | null>(null)
  const [view, setView] = useState<DetailView>('contents')
  const [deleting, setDeleting] = useState(false)
  const newest = requests.at(-1) ?? null
  // The newest until one is picked; one that is gone gives way to the newest again.
  const selected = requests.find((request) => request.n === picked) ?? newest
  const detailPath = selected ? `${path}/${selected.n}` : null
  const detail = useResource(
    (signal) =>
      detailPath ? api<ModelRequestResponse>(detailPath, { signal }) : Promise.resolve(null),
    // A request deleted and recorded again under its number is another one.
    [detailPath, selected?.sentAt],
  )
  const waiting = (request: ModelRequestSummary) => working && request.n === newest?.n

  if (requests.length === 0) {
    return (
      <SetupCard
        labelledBy="requests-chart"
        icon={<BarChart3 className="size-5" />}
        title="Prompt tokens per request"
        description="What Bazilion sends the model in this conversation, request by request."
      >
        {recording ? (
          <CardEmpty icon={<BarChart3 className="size-5" />} title="Nothing recorded yet">
            Requests show here from the next message.
          </CardEmpty>
        ) : (
          <CardEmpty
            icon={<Wrench className="size-5" />}
            title="Developer tools are off"
            action={
              <a href={DEVELOPER_TOOLS_HREF} className="btn-primary no-underline">
                Open Setup → System
              </a>
            }
          >
            Turn them on under Setup → System to record each request Bazilion sends the model, with
            what the provider read from its cache.
          </CardEmpty>
        )}
      </SetupCard>
    )
  }

  const sum = totals(requests)
  return (
    <div className="grid gap-5">
      {!recording && (
        <Notice tone="neutral" title="Developer tools are off.">
          These were recorded while they were on; new requests are not.{' '}
          <a href={DEVELOPER_TOOLS_HREF} className="font-semibold underline">
            Turn them on under Setup → System
          </a>
          .
        </Notice>
      )}
      <SetupCard
        labelledBy="requests-chart"
        icon={<BarChart3 className="size-5" />}
        title="Prompt tokens per request"
        description={
          <>
            {counted(requests.length, 'request')}, {formatTokens(sum.prompt.total)} prompt tokens
            {sum.prompt.total > 0 &&
              `, ${percent(sum.prompt.cached / sum.prompt.total)} read from the provider’s cache`}
            .
            {sum.broken > 0 &&
              ` The start changed ${sum.broken === 1 ? 'once' : `${sum.broken} times`}.`}
          </>
        }
        action={
          <Button variant="danger" onClick={() => setDeleting(true)}>
            Delete these requests
          </Button>
        }
      >
        <div className="border-t border-border px-4 pb-2 pt-4 sm:px-5">
          <RequestBars
            requests={requests}
            selected={selected?.n ?? null}
            waiting={working}
            onSelect={setPicked}
          />
        </div>
      </SetupCard>
      {/* Side by side where both have room; the request under the list otherwise. */}
      <div className="grid gap-5 xl:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] xl:items-start">
        <SetupCard
          labelledBy="requests-list"
          icon={<List className="size-5" />}
          title="Requests"
          description="Oldest first. Pick one to see what it carried."
        >
          <RequestList
            requests={requests}
            selected={selected?.n ?? null}
            waiting={waiting}
            onSelect={setPicked}
          />
        </SetupCard>
        {selected && detailPath && (
          <RequestDetail
            summary={selected}
            previous={requests[requests.indexOf(selected) - 1]?.n ?? null}
            detail={detail.data && detail.data.request.n === selected.n ? detail.data : null}
            error={detail.error}
            waiting={waiting(selected)}
            path={detailPath}
            view={view}
            onView={setView}
          />
        )}
      </div>
      <ConfirmDialog
        open={deleting}
        title="Delete these requests?"
        description={
          <p className="m-0">
            The {counted(requests.length, 'request')} recorded for this conversation{' '}
            {requests.length === 1 ? 'is' : 'are'} deleted. The conversation itself stays as it is.
          </p>
        }
        confirmLabel="Delete requests"
        onOpenChange={setDeleting}
        onConfirm={async () => {
          await api(path, { method: 'DELETE' })
          // The list first: picked anew before it is read again, the newest would be asked for,
          // and it is gone.
          await onChanged()
          setPicked(null)
        }}
      />
    </div>
  )
}

/** One row per request: when, what its prompt was, how long it took, and how it started. */
export function RequestList({
  requests,
  selected,
  waiting,
  onSelect,
}: {
  requests: readonly ModelRequestSummary[]
  selected: number | null
  waiting: (request: ModelRequestSummary) => boolean
  onSelect: (n: number) => void
}) {
  const box = useRef<HTMLOListElement | null>(null)
  const selectedAt = requests.findIndex((request) => request.n === selected)
  // The selected row in view, within the list only: the sheet itself does not move.
  useEffect(() => {
    const list = box.current
    const row = list?.children[selectedAt] as HTMLElement | undefined
    if (!list || !row) return
    // The list is positioned: a row's offset is from its top.
    const top = row.offsetTop
    if (top < list.scrollTop || top + row.offsetHeight > list.scrollTop + list.clientHeight) {
      list.scrollTop = top - list.clientHeight / 2 + row.offsetHeight / 2
    }
  }, [selectedAt])
  return (
    <ol
      ref={box}
      aria-label="Requests, oldest first"
      className="relative m-0 max-h-[24rem] list-none overflow-y-auto border-t border-border p-0 xl:max-h-[70dvh]"
    >
      {requests.map((request) => (
        <li key={request.n} className="border-b border-border last:border-b-0">
          <RequestRow
            request={request}
            selected={request.n === selected}
            waiting={waiting(request)}
            onSelect={onSelect}
          />
        </li>
      ))}
    </ol>
  )
}

/** One request in the list, drawn again only when it or its being selected changes. */
const RequestRow = memo(function RequestRow({
  request,
  selected,
  waiting,
  onSelect,
}: {
  request: ModelRequestSummary
  selected: boolean
  waiting: boolean
  onSelect: (n: number) => void
}) {
  const prompt = promptOf(request.reply?.usage)
  const reply = replyState(request, waiting)
  const took = tookMs(request)
  const first = request.reply?.firstTokenMs ?? null
  const kept = keptLabel(request.start)
  const broken = startBroken(request.start)
  return (
    <button
      type="button"
      aria-current={selected ? 'true' : undefined}
      onClick={() => onSelect(request.n)}
      className={cn(
        'grid w-full gap-0.5 px-4 py-2.5 text-left text-sm text-foreground focus-visible:outline-offset-[-2px] sm:px-5',
        selected ? 'bg-accent' : 'hover:bg-accent/40',
      )}
    >
      {/* How long it took goes under the rest where a line has no room for both. */}
      <span className="flex min-w-0 flex-wrap items-baseline gap-x-3">
        <span className="flex min-w-[12rem] flex-1 basis-0 items-baseline gap-x-2">
          <span className="shrink-0 font-semibold tabular-nums">#{request.n}</span>
          <span className="shrink-0 tabular-nums text-muted-foreground">
            {sentTime(request.sentAt)}
          </span>
          <span className="min-w-0 truncate text-muted-foreground" title={request.model}>
            {request.model}
          </span>
        </span>
        {took !== null && (
          <span className="shrink-0 tabular-nums">
            {duration(took)}
            {first !== null && (
              <span className="text-muted-foreground"> · first token {duration(first)}</span>
            )}
          </span>
        )}
      </span>
      <span className="tabular-nums">
        {prompt ? (
          <>
            {formatTokens(prompt.total)} prompt
            <span className="text-muted-foreground">
              , {prompt.total > 0 ? percent(prompt.cached / prompt.total) : '0%'} from the cache
            </span>
            {request.reply?.usage && (
              <span className="text-muted-foreground">
                {' '}
                · {formatTokens(request.reply.usage.output)} out
              </span>
            )}
          </>
        ) : reply.kind === 'ok' ? (
          <span className="text-muted-foreground">No token counts</span>
        ) : (
          <span className={reply.kind === 'error' ? 'text-warning' : 'text-muted-foreground'}>
            {reply.kind === 'error' ? `Error: ${reply.text}` : REPLY_WORDS[reply.kind]}
          </span>
        )}
      </span>
      <span
        className={cn(
          'flex min-w-0 items-center gap-1.5 break-words',
          broken ? 'text-foreground' : 'text-muted-foreground',
        )}
      >
        {broken && <StartMark />}
        <span className="min-w-0">
          {startLabel(request.start)}
          {kept && <span className="text-muted-foreground"> ({kept})</span>}
        </span>
      </span>
    </button>
  )
})
