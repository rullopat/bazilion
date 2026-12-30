import { createHash } from 'node:crypto'
import type {
  AttentionDegradedSource,
  AttentionItem,
  AttentionKind,
  AttentionListResponse,
  AttentionRecordedKind,
  AttentionState,
  AttentionSummary,
} from '@bazilion/api-types'
import type { BazilionDb } from './db/client.ts'
import { DomainError } from './errors.ts'
import { classifyProviderFailure } from './provider-failure-kind.ts'
import { INTERRUPTED_BY_RESTART } from './repos/user-queue.ts'
import { rememberedTurnFailures } from './turn-failures.ts'

/** Kinds kept in the database until they are dealt with; Telegram can notify about these. */
export const RECORDED_ATTENTION_KINDS = [
  'schedule_failure',
  'exchange_stopped',
  'queue_interrupted',
  'turn_failure',
] as const satisfies readonly AttentionRecordedKind[]

/**
 * Waiting on the operator, as the daemon finds it at that moment: an Agent's turn, a signed-out
 * app, a memory search an update left without its models (attention-waiting).
 */
export const WAITING_ATTENTION_KINDS = [
  'agent_question',
  'command_approval',
  'app_signed_out',
  'memory_search_changed',
] as const satisfies readonly AttentionKind[]

export const ATTENTION_KINDS = [
  ...WAITING_ATTENTION_KINDS,
  ...RECORDED_ATTENTION_KINDS,
] as const satisfies readonly AttentionKind[]

const isWaitingKind = (kind: AttentionKind): boolean =>
  (WAITING_ATTENTION_KINDS as readonly AttentionKind[]).includes(kind)

type RawItem = Omit<AttentionItem, 'key' | 'acknowledgedAt'> & { acknowledged_at: number | null }
type Source = { kind: AttentionRecordedKind; query: (db: BazilionDb) => RawItem[] }
interface BaseSourceRow {
  sourceId: string
  occurredAt: number
  updatedAt: number
  agentId?: string
  agentName?: string
  teamId?: string
  teamName?: string
  acknowledged_at: number | null
}
interface DiagnosticSourceRow extends BaseSourceRow {
  diagnostic: string | null
}
interface ScheduleFailureRow extends DiagnosticSourceRow {
  /** Its schedule is on, its Agent not archived and no run of it is open: it can run again. */
  retryable: number
}
interface LoopSourceRow extends BaseSourceRow {
  attempted_hop: number
  reason: string
  toName: string
}
interface QueueInterruptedSourceRow extends BaseSourceRow {
  interrupted_count: number
  waiting_count: number
}

export const bounded = (value: string | null, fallback: string): string =>
  (value?.trim() || fallback)
    .replace(/(authorization:\s*bearer\s+)[^\s,;]+/gi, '$1[redacted]')
    .replace(/\bsk-[a-z0-9_-]{8,}\b/gi, '[redacted]')
    .replace(/(https?:\/\/)[^\s/@:]+:[^\s/@]+@/gi, '$1[redacted]@')
    .slice(0, 500)

/** The Agent's conversation in the web workspace, with one of its sheets open over it. */
function agentHref(agentId: string | undefined, section?: 'schedules' | 'mailbox') {
  const query = new URLSearchParams({ agent: agentId ?? '' })
  if (section) query.set('section', section)
  return `/?${query}`
}

type TurnOrigin = 'http' | 'telegram' | 'inbox' | 'wake'
interface TurnFailureRow {
  id: string
  /** A follow-up of the queue, not a turn the daemon keeps in memory. */
  queued: boolean
  /** Try again gives it once more: a follow-up, or a turn of failed messages between Agents. */
  retryable: boolean
  agentId: string
  agentName: string
  teamId: string
  teamName: string
  origin: TurnOrigin
  at: number
  reason: string | null
}

const CAUSE_LEAD: Record<ReturnType<typeof classifyProviderFailure>, string> = {
  credentials: 'The provider refused the credentials',
  limit: 'A usage or rate limit was reached',
  unreachable: 'The model could not be reached',
  model: 'The model is not available',
  other: 'The turn failed',
}
const ORIGIN_TITLE: Record<TurnOrigin, string> = {
  http: 'Follow-up failed',
  telegram: 'Telegram message failed',
  inbox: 'Turn for new mail failed',
  wake: 'Turn for an update failed',
}
const ORIGIN_COUNT: Record<TurnOrigin, [one: string, many: string]> = {
  http: ['follow-up', 'follow-ups'],
  telegram: ['Telegram message', 'Telegram messages'],
  inbox: ['turn for new mail', 'turns for new mail'],
  wake: ['turn for an update', 'turns for an update'],
}

/** Failures with the same cause share one item: a provider kind, or the same message. */
export function turnFailureCause(reason: string): string {
  const kind = classifyProviderFailure(reason)
  if (kind !== 'other') return kind
  // Ids differ in each failure (a request id such as req_011CXyz…, a hex run): they do not count.
  const shape = reason
    .toLowerCase()
    .replace(/\b(?=[\w-]*\d)[\w-]{8,}\b|[0-9a-f]{8,}|\d+/g, '#')
    .replace(/\s+/g, ' ')
    .slice(0, 120)
  return `other-${createHash('sha256').update(shape).digest('hex').slice(0, 12)}`
}

/**
 * Whether the turn of an inbox wake left messages that can be tried again: failed, and not in an
 * exchange the user stopped (lib/request-states.ts retries them).
 */
function failedMessagesOf(db: BazilionDb, turnId: string): string[] {
  return db.raw
    .query<{ id: string }, [string]>(
      `SELECT m.id FROM messages m WHERE m.taken_by = ? AND m.state = 'failed'
        AND NOT EXISTS (SELECT 1 FROM agent_loop_break_events e
                         WHERE e.causal_chain_id = m.causal_chain_id AND e.reason = 'stopped')
        ORDER BY m.created_at, m.rowid`,
    )
    .all(turnId)
    .map((row) => row.id)
}

/** The failures of each item, those since it was acknowledged (all, when none came since). */
function turnFailureGroups(db: BazilionDb): Map<string, TurnFailureRow[]> {
  const queued = db.raw
    .query<Omit<TurnFailureRow, 'queued' | 'retryable'>, [string]>(
      `SELECT q.id, q.agent_id agentId, a.name agentName, a.team_id teamId, t.name teamName,
        q.source origin, COALESCE(q.finished_at, q.updated_at) at, q.diagnostic reason
        FROM user_queue_items q JOIN agents a ON a.id = q.agent_id JOIN teams t ON t.id = a.team_id
        WHERE q.status = 'failed' AND (q.diagnostic IS NULL OR q.diagnostic != ?)`,
    )
    .all(INTERRUPTED_BY_RESTART)
    .map((row): TurnFailureRow => ({ ...row, queued: true, retryable: true }))
  const agents = new Map(
    db.raw
      .query<{ id: string; name: string; teamId: string; teamName: string }, []>(
        'SELECT a.id, a.name, a.team_id teamId, t.name teamName FROM agents a JOIN teams t ON t.id = a.team_id',
      )
      .all()
      .map((agent) => [agent.id, agent]),
  )
  const remembered = rememberedTurnFailures().flatMap((failure): TurnFailureRow[] => {
    const agent = agents.get(failure.agentId)
    return agent
      ? [
          {
            id: failure.id,
            queued: false,
            // The id of an inbox wake's turn, or a turn for an update that keeps its wakes; one
            // that could not start is tried again by itself.
            retryable:
              failure.retry !== undefined ||
              (failure.id.startsWith('inbox:') && failedMessagesOf(db, failure.id).length > 0),
            agentId: agent.id,
            agentName: agent.name,
            teamId: agent.teamId,
            teamName: agent.teamName,
            origin: failure.origin,
            at: failure.at,
            reason: failure.reason,
          },
        ]
      : []
  })
  const acknowledged = new Map(
    db.raw
      .query<{ source_id: string; acknowledged_at: number }, []>(
        "SELECT source_id, acknowledged_at FROM attention_acknowledgements WHERE source_kind = 'turn_failure'",
      )
      .all()
      .map((row) => [row.source_id, row.acknowledged_at]),
  )
  const groups = new Map<string, TurnFailureRow[]>()
  for (const failure of [...queued, ...remembered]) {
    const id = `${failure.agentId}:${turnFailureCause(failure.reason ?? '')}`
    groups.set(id, [...(groups.get(id) ?? []), failure])
  }
  return new Map(
    [...groups].map(([sourceId, all]) => {
      const ack = acknowledged.get(sourceId) ?? null
      const since = all.filter((failure) => ack === null || failure.at > ack)
      return [sourceId, (since.length > 0 ? since : all).toSorted((a, b) => a.at - b.at)]
    }),
  )
}

/** What Try again on a turn failure gives once more: its follow-ups, and its inbox turns' mail. */
export function turnFailureRetries(
  db: BazilionDb,
  sourceId: string,
): { agentId: string; followUps: string[]; messages: string[]; turns: string[] } | null {
  const counted = turnFailureGroups(db).get(sourceId)
  const first = counted?.[0]
  if (!counted || !first) return null
  const turns = counted.filter((failure) => failure.retryable && !failure.queued)
  return {
    agentId: first.agentId,
    followUps: counted
      .filter((failure) => failure.retryable && failure.queued)
      .map((failure) => failure.id),
    messages: turns.flatMap((failure) => failedMessagesOf(db, failure.id)),
    turns: turns.map((failure) => failure.id),
  }
}

/**
 * Background turns that failed, one item per Agent and cause: failed follow-ups (sent from the
 * web, a terminal or Telegram) and turns for new mail. An acknowledged item opens again when a
 * failure of the same cause follows; a follow-up retried or removed leaves it, and so does a
 * turn for new mail whose messages are tried again.
 */
function turnFailures(db: BazilionDb): RawItem[] {
  const acknowledged = new Map(
    db.raw
      .query<{ source_id: string; acknowledged_at: number }, []>(
        "SELECT source_id, acknowledged_at FROM attention_acknowledgements WHERE source_kind = 'turn_failure'",
      )
      .all()
      .map((row) => [row.source_id, row.acknowledged_at]),
  )
  return [...turnFailureGroups(db)].map(([sourceId, counted]): RawItem => {
    const ack = acknowledged.get(sourceId) ?? null
    const since = counted.filter((failure) => ack === null || failure.at > ack)
    const first = counted[0] as TurnFailureRow
    const latest = counted.at(-1) as TurnFailureRow
    const reason = bounded(latest.reason, 'The turn ended without a reply.')
    const origins = new Map<TurnOrigin, number>()
    for (const failure of counted)
      origins.set(failure.origin, (origins.get(failure.origin) ?? 0) + 1)
    const breakdown = [...origins]
      .map(([origin, n]) => `${n} ${ORIGIN_COUNT[origin][n === 1 ? 0 : 1]}`)
      .join(', ')
    const retry = counted.filter((failure) => failure.retryable).length
    return {
      ...(retry > 0 ? { retry } : {}),
      kind: 'turn_failure',
      severity: 'error',
      sourceId,
      occurredAt: first.at,
      updatedAt: latest.at,
      agentId: latest.agentId,
      agentName: latest.agentName,
      teamId: latest.teamId,
      teamName: latest.teamName,
      title:
        counted.length === 1
          ? ORIGIN_TITLE[latest.origin]
          : `${counted.length} background turns failed`,
      diagnostic: `${CAUSE_LEAD[classifyProviderFailure(reason)]}: ${reason}${counted.length > 1 ? ` (${breakdown})` : ''}`,
      href: agentHref(
        latest.agentId,
        origins.size === 1 && origins.has('inbox') ? 'mailbox' : undefined,
      ),
      acknowledgeable: true,
      acknowledged_at: since.length > 0 ? null : ack,
    }
  })
}

const sources: Source[] = [
  {
    kind: 'schedule_failure',
    query: (db) =>
      db.raw
        .query<ScheduleFailureRow, []>(`SELECT d.id sourceId, d.scheduled_at occurredAt,
        COALESCE(d.finished_at, d.scheduled_at) updatedAt,
        d.agent_id agentId, a.name agentName, a.team_id teamId, t.name teamName,
        d.error diagnostic, aa.acknowledged_at,
        (s.enabled = 1 AND a.status != 'archived' AND NOT EXISTS (
          SELECT 1 FROM trigger_dispatches o WHERE o.trigger_id = d.trigger_id
            AND o.status IN ('pending','running'))) retryable
        FROM trigger_dispatches d
        JOIN agent_triggers s ON s.id = d.trigger_id
        JOIN agents a ON a.id = d.agent_id JOIN teams t ON t.id = a.team_id
        LEFT JOIN attention_acknowledgements aa ON aa.source_kind = 'schedule_failure' AND aa.source_id = d.id
        WHERE d.status = 'failed'`)
        .all()
        .map(
          ({ retryable, ...r }): RawItem => ({
            ...r,
            ...(retryable ? { retry: 1 } : {}),
            kind: 'schedule_failure',
            severity: 'error',
            title: 'Scheduled trigger failed',
            diagnostic: bounded(r.diagnostic, 'The scheduled Agent turn failed.'),
            href: agentHref(r.agentId, 'schedules'),
            acknowledgeable: true,
          }),
        ),
  },
  {
    kind: 'exchange_stopped',
    query: (db) =>
      db.raw
        .query<
          LoopSourceRow,
          []
        >(`SELECT e.id sourceId, e.created_at occurredAt, e.created_at updatedAt,
        e.from_agent_id agentId, a.name agentName, e.source_team_id teamId, t.name teamName,
        e.attempted_hop, e.reason, b.name toName, aa.acknowledged_at FROM agent_loop_break_events e
        JOIN agents a ON a.id = e.from_agent_id JOIN agents b ON b.id = e.to_agent_id
        JOIN teams t ON t.id = e.source_team_id
        LEFT JOIN attention_acknowledgements aa ON aa.source_kind = 'exchange_stopped' AND aa.source_id = e.id
        WHERE e.reason != 'stopped'`)
        .all()
        .map(
          // An exchange the user stopped needs no word from Attention: they did it.
          (r): RawItem => ({
            ...r,
            kind: 'exchange_stopped',
            severity: 'warning',
            ...(r.reason === 'repeated_message'
              ? {
                  title: 'Agents went round in circles',
                  diagnostic: `${r.agentName} sent ${r.toName} the same message again, so it was not delivered. ${r.agentName} was told to say where the work stands in its conversation.`,
                }
              : {
                  title: 'Agent message loop stopped',
                  diagnostic: `An exchange between Agents stopped at step ${r.attempted_hop} under the step limit of earlier versions.`,
                }),
            href: agentHref(r.agentId, 'mailbox'),
            acknowledgeable: true,
          }),
        ),
  },
  {
    kind: 'queue_interrupted',
    query: (db) =>
      // A daemon restart fails the follow-up it interrupted and pauses that queue until the owner
      // resumes it. Without this item the pause is invisible. Resuming clears it.
      db.raw
        .query<QueueInterruptedSourceRow, [string, string]>(
          `SELECT 'queue:' || c.agent_id sourceId,
          COALESCE((SELECT MAX(q.updated_at) FROM user_queue_items q WHERE q.agent_id = c.agent_id), a.created_at) occurredAt,
          COALESCE((SELECT MAX(q.updated_at) FROM user_queue_items q WHERE q.agent_id = c.agent_id), a.created_at) updatedAt,
          c.agent_id agentId, a.name agentName, a.team_id teamId, t.name teamName,
          (SELECT COUNT(*) FROM user_queue_items q WHERE q.agent_id = c.agent_id AND q.status = 'failed' AND q.diagnostic = ?) interrupted_count,
          (SELECT COUNT(*) FROM user_queue_items q WHERE q.agent_id = c.agent_id AND q.status = 'pending') waiting_count,
          NULL acknowledged_at
          FROM user_queue_controls c
          JOIN agents a ON a.id = c.agent_id JOIN teams t ON t.id = a.team_id
          WHERE c.paused = 1 AND EXISTS (SELECT 1 FROM user_queue_items q
            WHERE q.agent_id = c.agent_id AND q.status = 'failed' AND q.diagnostic = ?)`,
        )
        .all(INTERRUPTED_BY_RESTART, INTERRUPTED_BY_RESTART)
        .map(
          (r): RawItem => ({
            ...r,
            kind: 'queue_interrupted',
            severity: 'action_required',
            title: 'Agent queue paused after a daemon restart',
            diagnostic: `The daemon restarted during a follow-up, which was not run again (${r.interrupted_count} interrupted). ${r.waiting_count} follow-up${r.waiting_count === 1 ? ' waits' : 's wait'} in the paused queue: check them, then resume the queue.`,
            href: agentHref(r.agentId),
            acknowledgeable: false,
          }),
        ),
  },
  { kind: 'turn_failure', query: turnFailures },
]

function normalize(row: RawItem): AttentionItem {
  const { acknowledged_at, ...item } = row
  return { ...item, key: `${item.kind}:${item.sourceId}`, acknowledgedAt: acknowledged_at }
}

export function parseAttentionKey(key: string): { kind: AttentionKind; sourceId: string } | null {
  const at = key.indexOf(':')
  const kind = key.slice(0, at) as AttentionKind
  const sourceId = key.slice(at + 1)
  return at > 0 && ATTENTION_KINDS.includes(kind) && sourceId ? { kind, sourceId } : null
}

/**
 * Everything open or acknowledged, newest first; `waiting` (questions and command approvals, which
 * only the daemon process knows) comes before the rest, the one that expires soonest first.
 */
export function projectAttention(
  db: BazilionDb,
  options: { state?: AttentionState; kind?: AttentionKind; limit?: number } = {},
  waiting: readonly AttentionItem[] = [],
): AttentionListResponse {
  const degraded: AttentionDegradedSource[] = []
  const recorded = sources.flatMap((source) => {
    if (options.kind && source.kind !== options.kind) return []
    try {
      return source.query(db).map(normalize)
    } catch (error) {
      degraded.push({
        kind: source.kind,
        error: bounded(error instanceof Error ? error.message : String(error), 'Projection failed'),
      })
      return []
    }
  })
  const state = options.state ?? 'open'
  // A waiting item is never acknowledged: it is answered, or it stops waiting.
  const now = (state === 'acknowledged' ? [] : waiting)
    .filter((item) => !options.kind || item.kind === options.kind)
    .toSorted(
      (a, b) =>
        (a.expiresAt ?? Number.POSITIVE_INFINITY) - (b.expiresAt ?? Number.POSITIVE_INFINITY) ||
        a.key.localeCompare(b.key),
    )
  const rest = recorded
    .filter(
      (item) =>
        state === 'all' ||
        (state === 'acknowledged' ? item.acknowledgedAt !== null : item.acknowledgedAt === null),
    )
    .sort((a, b) => b.updatedAt - a.updatedAt || a.key.localeCompare(b.key))
  return {
    items: [...now, ...rest].slice(0, Math.max(options.limit ?? 100, 1)),
    degraded,
  }
}

export function attentionSummary(
  db: BazilionDb,
  waiting: readonly AttentionItem[] = [],
): AttentionSummary {
  const projected = projectAttention(db, { state: 'open', limit: 100_000 }, waiting)
  return summarizeAttention(projected.items, projected.degraded)
}

/** The counts of a projection's open items. */
export function summarizeAttention(
  items: readonly AttentionItem[],
  degraded: AttentionDegradedSource[],
): AttentionSummary {
  const open = items.filter((item) => item.acknowledgedAt === null)
  const bySeverity = { action_required: 0, error: 0, warning: 0 }
  const byKind = Object.fromEntries(ATTENTION_KINDS.map((kind) => [kind, 0])) as Record<
    AttentionKind,
    number
  >
  for (const item of open) {
    bySeverity[item.severity]++
    byKind[item.kind]++
  }
  return { openTotal: open.length, bySeverity, byKind, degraded }
}

export function acknowledgeAttention(
  db: BazilionDb,
  key: string,
  acknowledged: boolean,
): AttentionItem {
  const parsed = parseAttentionKey(key)
  if (!parsed) throw new DomainError(400, 'invalid attention key')
  if (isWaitingKind(parsed.kind))
    throw new DomainError(409, 'action-required items must be resolved at their source')
  const current = projectAttention(db, {
    state: 'all',
    kind: parsed.kind,
    limit: 100_000,
  }).items.find((item) => item.sourceId === parsed.sourceId)
  if (!current) throw new DomainError(404, 'attention source not found or no longer eligible')
  if (!current.acknowledgeable)
    throw new DomainError(409, 'action-required items must be resolved at their source')
  if (acknowledged)
    db.raw.run(
      `INSERT INTO attention_acknowledgements (source_kind, source_id, acknowledged_at) VALUES (?, ?, ?) ON CONFLICT(source_kind, source_id) DO UPDATE SET acknowledged_at = excluded.acknowledged_at`,
      [parsed.kind, parsed.sourceId, Date.now()],
    )
  else
    db.raw.run('DELETE FROM attention_acknowledgements WHERE source_kind = ? AND source_id = ?', [
      parsed.kind,
      parsed.sourceId,
    ])
  const updated = projectAttention(db, {
    state: 'all',
    kind: parsed.kind,
    limit: 100_000,
  }).items.find((item) => item.sourceId === parsed.sourceId)
  if (!updated) throw new DomainError(404, 'attention source not found or no longer eligible')
  return updated
}

export function acknowledgeAllAttention(db: BazilionDb): number {
  return db.raw.transaction(() => {
    const items = projectAttention(db, { state: 'open', limit: 100_000 }).items.filter(
      (item) => item.acknowledgeable,
    )
    const now = Date.now()
    for (const item of items)
      db.raw.run(
        `INSERT INTO attention_acknowledgements (source_kind, source_id, acknowledged_at) VALUES (?, ?, ?) ON CONFLICT(source_kind, source_id) DO UPDATE SET acknowledged_at = excluded.acknowledged_at`,
        [item.kind, item.sourceId, now],
      )
    return items.length
  })()
}
