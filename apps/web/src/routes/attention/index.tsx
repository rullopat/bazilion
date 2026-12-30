import type {
  AttentionItem,
  AttentionKind,
  AttentionListResponse,
  AttentionState,
  AttentionSummary,
  RetryAttentionResponse,
} from '@bazilion/api-types'
import { createFileRoute, Link } from '@tanstack/react-router'
import { createServerFn } from '@tanstack/react-start'
import { BellRing } from 'lucide-react'
import { memo, useCallback, useEffect, useRef, useState } from 'react'
import { Button } from '../../components/Button'
import { PageHeader, PageShell } from '../../components/Page'
import { Segmented } from '../../components/Segmented'
import { FilterSelect } from '../../components/ui/form'
import {
  Banner,
  CardBody,
  CardEmpty,
  CardList,
  CardToolbar,
  Chip,
  ListRow,
  Notice,
  SetupCard,
} from '../../components/ui/parts'
import { api, errorMessage } from '../../lib/api'
import { useAttentionCount } from '../../lib/attention-count'
import { daemonClient } from '../../lib/daemon-client'
import { useKeptList } from '../../lib/kept'
import { useLive } from '../../lib/live'
import { ATTENTION_KINDS, attentionSource, attentionSummary, severityLabel } from '../../lib/manage'
import { ago } from '../../lib/model-facts'
import { useHydrated } from '../../lib/use-resource'

const LIST_PATH = '/api/attention?state=all&limit=200'
const SUMMARY_PATH = '/api/attention/summary'
/** Questions expire in minutes and commands in two: the page keeps itself current. */
const POLL_MS = 5_000
/** "2 minutes ago" moves on even when nothing in the list changes. */
const CLOCK_MS = 30_000

/** What the item's button says: where it takes you and what you do there. */
function actionLabel(item: AttentionItem): string {
  switch (item.kind) {
    case 'agent_question':
      return 'Answer'
    case 'command_approval':
      return 'Decide'
    case 'app_signed_out':
      return 'Sign in'
    case 'memory_search_changed':
      return 'Choose'
    default:
      return 'Open'
  }
}

/** What Try again says: how many turns it gives once more, or that a paused queue runs again. */
function retryLabel(item: AttentionItem): string {
  if (item.kind === 'queue_interrupted') return 'Resume queue'
  return item.retry && item.retry > 1 ? `Try all ${item.retry} again` : 'Try again'
}

const clock = (at: number) =>
  new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

const loadAttention = createServerFn({ method: 'GET' }).handler(async () => {
  const client = daemonClient()
  const [list, summary] = await Promise.all([
    client.get<AttentionListResponse>(LIST_PATH),
    client.get<AttentionSummary>(SUMMARY_PATH),
  ])
  // "2 hours ago" is counted from one clock, on the server and in the browser.
  return { list, summary, now: Date.now() }
})

export const Route = createFileRoute('/attention/')({
  loader: () => loadAttention(),
  component: AttentionCenter,
})

type Severity = 'all' | AttentionItem['severity']

function AttentionCenter() {
  const initial = Route.useLoaderData()
  const [list, setList] = useState(initial.list)
  const [summary, setSummary] = useState(initial.summary)
  const [now, setNow] = useState(initial.now)
  const [state, setState] = useState<AttentionState>('open')
  const [kind, setKind] = useState<AttentionKind | 'all'>('all')
  const [severity, setSeverity] = useState<Severity>('all')
  const [busy, setBusy] = useState<string | null>(null)
  const [notice, setNotice] = useState<{ text: string; failed: boolean } | null>(null)
  const counts = useAttentionCount()
  const live = useLive()
  const revision = useRef<string | null>(null)
  // A clock time is written in the browser's own format, which the server cannot know.
  const hydrated = useHydrated()
  // What a reload brings again unchanged keeps its object: its row is not drawn again.
  const items = useKeptList(list.items, (item) => item.key)
  const visible = items.filter(
    (item) =>
      (state === 'all' ||
        (state === 'open' ? item.acknowledgedAt === null : item.acknowledgedAt !== null)) &&
      (kind === 'all' || item.kind === kind) &&
      (severity === 'all' || item.severity === severity),
  )
  const openCount = list.items.filter((item) => item.acknowledgedAt === null).length
  const acknowledgeable = list.items.filter(
    (item) => item.acknowledgeable && item.acknowledgedAt === null,
  ).length
  const degraded = [...new Set([...list.degraded, ...summary.degraded].map((entry) => entry.kind))]
  const line = attentionSummary(summary)

  async function refresh() {
    const [nextList, nextSummary] = await Promise.all([
      api<AttentionListResponse>(LIST_PATH),
      api<AttentionSummary>(SUMMARY_PATH),
    ])
    setList(nextList)
    setSummary(nextSummary)
    setNow(Date.now())
  }

  // The live feed says when anything in the list changed. The first event is read too: something
  // may have changed between loading the page and connecting.
  // biome-ignore lint/correctness/useExhaustiveDependencies: refresh only sets state.
  useEffect(
    () =>
      live.subscribe('attention', (event) => {
        const changed = revision.current !== event.revision
        revision.current = event.revision
        if (changed) void refresh().catch(() => {})
      }),
    [live.subscribe],
  )

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), CLOCK_MS)
    return () => clearInterval(timer)
  }, [])

  // Without the live feed, ask every few seconds while the page shows.
  // biome-ignore lint/correctness/useExhaustiveDependencies: refresh only sets state.
  useEffect(() => {
    if (busy !== null || live.connected) return
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void refresh().catch(() => {})
    }, POLL_MS)
    return () => clearInterval(timer)
  }, [busy, live.connected])

  async function run(key: string, request: () => Promise<string | null>) {
    setBusy(key)
    setNotice(null)
    try {
      const text = await request()
      if (text) setNotice({ text, failed: false })
    } catch (cause) {
      setNotice({ text: errorMessage(cause), failed: true })
    } finally {
      await refresh().catch(() => {})
      counts.refresh()
      setBusy(null)
    }
  }

  // The rows hold this for good; it acknowledges with what this render has.
  const latest = useRef<(item: AttentionItem, value: boolean) => void>(() => {})
  const acknowledgeOf = useCallback(
    (item: AttentionItem, value: boolean) => latest.current(item, value),
    [],
  )
  const acknowledge = (item: AttentionItem, value: boolean) =>
    run(item.key, async () => {
      const path = `/api/attention/${encodeURIComponent(item.key)}`
      await api(value ? `${path}/acknowledge` : `${path}/acknowledgement`, {
        method: value ? 'POST' : 'DELETE',
      })
      return null
    })

  const acknowledgeAll = () =>
    run('all', async () => {
      const { acknowledged } = await api<{ acknowledged: number }>(
        '/api/attention/acknowledge-all',
        { method: 'POST' },
      )
      return `Acknowledged ${acknowledged === 1 ? '1 item' : `${acknowledged} items`}. Queues paused by a restart stay open until they are dealt with.`
    })

  latest.current = (item, value) => void acknowledge(item, value)

  // Try again (or, for a queue a restart paused, resume it): with what this render has.
  const latestRetry = useRef<(item: AttentionItem) => void>(() => {})
  const retryOf = useCallback((item: AttentionItem) => latestRetry.current(item), [])
  const retry = (item: AttentionItem) =>
    run(item.key, async () => {
      if (item.kind === 'queue_interrupted' && item.agentId) {
        await api(`/api/agents/${encodeURIComponent(item.agentId)}/queue/control`, {
          method: 'POST',
          body: { paused: false },
        })
        return `The queue of ${item.agentName ?? 'the Agent'} runs again.`
      }
      const { retried } = await api<RetryAttentionResponse>(
        `/api/attention/${encodeURIComponent(item.key)}/retry`,
        { method: 'POST' },
      )
      const tried = retried === 1 ? 'Tried again' : `Tried ${retried} turns again`
      return item.agentName
        ? `${tried}: ${item.agentName} takes ${retried === 1 ? 'it' : 'them'} next.`
        : `${tried}.`
    })
  latestRetry.current = (item) => void retry(item)

  return (
    <PageShell>
      <PageHeader
        title="Attention"
        description="Decisions waiting for you and failures worth a look, from every Agent. Act on an item where it comes from; acknowledge the ones that only inform."
      />
      <Banner tone={line.tone} lead={line.lead}>
        {line.rest}
      </Banner>
      {degraded.length > 0 && (
        <Banner tone="warning" role="alert" lead="Some items could not be loaded.">
          {degraded.map((entry) => ATTENTION_KINDS[entry]).join(', ')} are missing from the list.
        </Banner>
      )}
      <SetupCard
        labelledBy="attention-items"
        icon={<BellRing className="size-5" />}
        title="Items"
        description="Open items need you; history keeps the ones you acknowledged."
        action={
          acknowledgeable > 0 && (
            <Button variant="ghost" disabled={busy !== null} onClick={() => void acknowledgeAll()}>
              Acknowledge {acknowledgeable === 1 ? 'the informational one' : 'informational ones'}
            </Button>
          )
        }
      >
        <CardToolbar>
          <Segmented
            label="Which items"
            value={state}
            onChange={setState}
            options={[
              { id: 'open', label: `Open ${openCount}` },
              { id: 'acknowledged', label: 'History' },
              { id: 'all', label: 'All' },
            ]}
          />
          <FilterSelect
            label="Kind"
            value={kind}
            onChange={setKind}
            options={[
              { value: 'all', label: 'All kinds' },
              ...(Object.entries(ATTENTION_KINDS) as [AttentionKind, string][]).map(
                ([value, label]) => ({ value, label }),
              ),
            ]}
          />
          <FilterSelect
            label="Severity"
            value={severity}
            onChange={setSeverity}
            options={[
              { value: 'all', label: 'Any severity' },
              { value: 'action_required', label: 'Waiting for you' },
              { value: 'error', label: 'Errors' },
              { value: 'warning', label: 'Warnings' },
            ]}
          />
        </CardToolbar>
        {notice && (
          <CardBody className="py-3">
            <Notice
              tone={notice.failed ? 'warning' : 'success'}
              role={notice.failed ? 'alert' : 'status'}
            >
              {notice.text}
            </Notice>
          </CardBody>
        )}
        {visible.length === 0 ? (
          <CardEmpty
            icon={<BellRing className="size-5" />}
            title={
              state === 'open' && kind === 'all' && severity === 'all'
                ? 'Nothing needs you'
                : 'No item matches'
            }
          >
            Items come from Agents' questions and commands to approve, schedules, background turns,
            follow-up queues and message loops.
          </CardEmpty>
        ) : (
          <CardList>
            {visible.map((item) => (
              <AttentionRow
                key={item.key}
                item={item}
                ago={ago(item.occurredAt, now)}
                hydrated={hydrated}
                // The item being acknowledged, or all of them while all are: acknowledging one
                // leaves the other rows as they were.
                locked={busy === item.key || busy === 'all'}
                onAcknowledge={acknowledgeOf}
                onRetry={retryOf}
              />
            ))}
          </CardList>
        )}
      </SetupCard>
    </PageShell>
  )
}

/** One item, drawn again only when it, its age in words or whether actions are open changes. */
const AttentionRow = memo(function AttentionRow({
  item,
  ago: age,
  hydrated,
  locked,
  onAcknowledge,
  onRetry,
}: {
  item: AttentionItem
  ago: string
  hydrated: boolean
  /** An action is running: the others wait. */
  locked: boolean
  onAcknowledge: (item: AttentionItem, value: boolean) => void
  onRetry: (item: AttentionItem) => void
}) {
  const label = severityLabel(item.severity)
  const acknowledged = item.acknowledgedAt !== null
  return (
    <ListRow
      title={item.title}
      chip={
        acknowledged ? (
          <Chip tone="neutral">Acknowledged</Chip>
        ) : (
          <Chip tone={label.tone}>{label.label}</Chip>
        )
      }
      meta={
        <>
          <span>{ATTENTION_KINDS[item.kind]}</span>
          <span>{attentionSource(item)}</span>
          {item.expiresAt !== undefined && hydrated && (
            <span className="text-warning">Waits until {clock(item.expiresAt)}</span>
          )}
          <time
            dateTime={new Date(item.occurredAt).toISOString()}
            title={new Date(item.occurredAt).toISOString().slice(0, 16).replace('T', ' ')}
          >
            {age}
          </time>
        </>
      }
      actions={
        <>
          {(item.retry || (item.kind === 'queue_interrupted' && item.agentId)) && (
            <Button variant="primary" disabled={locked} onClick={() => onRetry(item)}>
              {retryLabel(item)}
            </Button>
          )}
          <Link to={item.href} className="ghost-btn no-underline">
            {actionLabel(item)}
          </Link>
          {item.acknowledgeable && (
            <Button
              variant="ghost"
              disabled={locked}
              onClick={() => onAcknowledge(item, !acknowledged)}
            >
              {acknowledged ? 'Back to open' : 'Acknowledge'}
            </Button>
          )}
        </>
      }
    >
      <p className="m-0 text-sm text-muted-foreground">{item.diagnostic}</p>
    </ListRow>
  )
})
