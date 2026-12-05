// What the middle of the workspace shows when nothing is open: across every Team, what waits for
// the operator, what is being worked on, the Teams themselves, the latest files, and the Agents
// that were active last. Built from the same parts as a Team's own overview (TeamHome).

import type { Agent, Team } from '@bazilion/api-types'
import { Link } from '@tanstack/react-router'
import { BellRing, Plus } from 'lucide-react'
import { memo, useCallback, useMemo, useState } from 'react'
import {
  type AgentState,
  type AgentStateKind,
  shortTime,
  teamSummary,
  useActivitySelect,
} from '../../lib/activity'
import { useAttentionCount } from '../../lib/attention-count'
import { useHydrated } from '../../lib/use-resource'
import { AgentAvatar } from '../AgentAvatar'
import { Button } from '../Button'
import { ResultTile } from '../files/ResultTile'
import { useResults } from '../files/use-results'
import { SpawnDialog } from '../SpawnDialog'
import { useWorkspace } from './context'
import { STATE_DOT, STATE_TEXT } from './state-style'
import { WorkspaceLink } from './WorkspaceLink'

const HEADING =
  'm-0 mb-2 mt-7 font-body text-xs font-bold uppercase tracking-[0.08em] text-muted-foreground'
const ROW =
  'flex min-h-14 items-center gap-3 rounded-2xl border border-border bg-card px-3.5 py-2 text-foreground shadow-baziu-sm hover:border-sapphire-light hover:bg-accent/30'
/** How many Agents "Recently active" lists. */
const RECENT = 5

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`

/** What the overview reads of one Agent: its state, and when it was last active while idle. */
interface Seen {
  kind: AgentStateKind
  text: string
  at: number | null
}

const sameSeen = (a: Record<string, Seen>, b: Record<string, Seen>) =>
  JSON.stringify(a) === JSON.stringify(b)

export function Overview() {
  const { agents, teams, profiles } = useWorkspace()
  // Drawn again when an Agent's state changes, not at every reading of the feed; an Agent at
  // work is listed by its state, so the time of its last write does not count.
  const seen = useActivitySelect(
    useCallback(
      (activity) => {
        const all: Record<string, Seen> = {}
        for (const agent of agents) {
          const state = activity.stateOf(agent.id)
          const busy = state.kind === 'needs' || state.kind === 'working'
          all[agent.id] = {
            kind: state.kind,
            text: state.text,
            at: busy ? null : (activity.byAgent.get(agent.id)?.lastActivityAt ?? null),
          }
        }
        return all
      },
      [agents],
    ),
    sameSeen,
    NOTHING_SEEN,
  )
  const attention = useAttentionCount()
  const [spawning, setSpawning] = useState(false)
  // Times are written in the browser's own format, which the server cannot know.
  const hydrated = useHydrated()
  const files = useResults('', {}, 4)
  const view = useMemo(() => {
    const teamName = new Map(teams.map((team) => [team.id, team.name]))
    const stateOf = (agent: Agent): AgentState => seen[agent.id] ?? { kind: 'idle', text: '' }
    const waiting = agents.filter((agent) => stateOf(agent).kind === 'needs')
    const working = agents.filter((agent) => stateOf(agent).kind === 'working')
    const recent = agents
      .map((agent) => ({ agent, at: seen[agent.id]?.at ?? null }))
      .filter((entry): entry is { agent: Agent; at: number } => entry.at !== null)
      .sort((a, b) => b.at - a.at)
      .slice(0, RECENT)
    const cards = teams.map((team) => {
      const members = agents.filter((agent) => agent.teamId === team.id)
      return { team, members, summary: teamSummary(members.map(stateOf)) }
    })
    return {
      teamName,
      stateOf,
      waiting,
      working,
      recent,
      cards,
      summary: teamSummary(agents.map(stateOf)),
    }
  }, [agents, teams, seen])
  const { teamName, stateOf, waiting, working, recent, summary } = view
  // Attention items that are not an Agent's question or command (failures, paused queues).
  const elsewhere = Math.max(attention.open - attention.agentWaits, 0)

  const agentRow = (agent: Agent, trailing?: string) => {
    const state = stateOf(agent)
    return (
      <OverviewRow
        key={agent.id}
        agent={agent}
        team={teamName.get(agent.teamId)}
        kind={state.kind}
        text={state.text}
        trailing={trailing}
      />
    )
  }

  return (
    <section
      aria-label="Overview"
      className="flex h-full flex-col overflow-y-auto rounded-[16px] border border-border bg-card px-4 py-5 shadow-baziu-sm sm:px-8 sm:py-8"
    >
      <div className="mx-auto w-full max-w-2xl">
        <h1 className="m-0 font-display text-[1.9rem] leading-tight text-charcoal">Overview</h1>
        <p className="m-0 mt-1 text-sm text-mocha">
          {plural(agents.length, 'Agent')} in {plural(teams.length, 'Team')}
          {summary ? ` · ${summary}` : ''}
        </p>

        <h2 className={HEADING}>Waiting for you</h2>
        {waiting.length > 0 ? (
          <ul className="m-0 list-none space-y-2 p-0">{waiting.map((agent) => agentRow(agent))}</ul>
        ) : (
          <p className="m-0 rounded-2xl border border-dashed border-border bg-muted/40 px-4 py-3 text-sm text-muted-foreground">
            No Agent is waiting for you.
          </p>
        )}
        {elsewhere > 0 && (
          <Link
            to="/attention"
            className="mt-2 inline-flex items-center gap-1.5 text-sm font-semibold"
          >
            <BellRing className="size-3.5" aria-hidden="true" />
            {plural(elsewhere, 'more item')} in Attention
          </Link>
        )}

        {working.length > 0 && (
          <>
            <h2 className={HEADING}>Working now</h2>
            <ul className="m-0 list-none space-y-2 p-0">
              {working.map((agent) => agentRow(agent))}
            </ul>
          </>
        )}

        <h2 className={HEADING}>Teams</h2>
        <ul className="m-0 grid list-none grid-cols-1 gap-2 p-0 sm:grid-cols-2">
          {view.cards.map(({ team, members, summary: line }) => (
            <TeamCard key={team.id} team={team} members={members} summary={line} />
          ))}
        </ul>
        {agents.length === 0 && (
          <div className="mt-4">
            <Button variant="primary" onClick={() => setSpawning(true)}>
              <Plus className="size-4" aria-hidden="true" />
              Add your first Agent
            </Button>
          </div>
        )}

        {files.results.length > 0 && (
          <>
            <h2 className={HEADING}>Latest files</h2>
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
              {files.results.map((result) => (
                <ResultTile
                  key={result.id}
                  resultId={result.id}
                  result={result}
                  compact
                  detail={agents.find((agent) => agent.id === result.agentId)?.name}
                  open={{ team: result.teamId, view: 'files', result: result.id }}
                />
              ))}
            </div>
          </>
        )}

        {recent.length > 0 && (
          <>
            <h2 className={HEADING}>Recently active</h2>
            <ul className="m-0 list-none space-y-2 p-0">
              {recent.map(({ agent, at }) => agentRow(agent, hydrated ? shortTime(at) : undefined))}
            </ul>
          </>
        )}
      </div>
      {spawning && (
        <SpawnDialog
          profiles={profiles}
          teams={teams}
          teamId={teams[0]?.id ?? 'default'}
          onClose={() => setSpawning(false)}
        />
      )}
    </section>
  )
}

const NOTHING_SEEN: Record<string, Seen> = {}
const KEEP_PANEL = ['panel'] as const

/** One Agent on the overview, drawn again only when it or its state changes. */
const OverviewRow = memo(function OverviewRow({
  agent,
  team,
  kind,
  text,
  trailing,
}: {
  agent: Agent
  team: string | undefined
  kind: AgentStateKind
  text: string
  trailing: string | undefined
}) {
  return (
    <li>
      <WorkspaceLink search={{ agent: agent.id }} keep={KEEP_PANEL} className={ROW}>
        <AgentAvatar identity={agent.identity} size={36} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-base font-semibold">
            {agent.name}
            <span className="font-normal text-mocha"> · {team}</span>
          </span>
          <span className={`mt-0.5 flex min-w-0 items-center gap-1.5 text-xs ${STATE_TEXT[kind]}`}>
            <span
              className={`size-[7px] shrink-0 rounded-full ${STATE_DOT[kind]}`}
              aria-hidden="true"
            />
            <span className="min-w-0 truncate">{text}</span>
          </span>
        </span>
        {trailing && <span className="shrink-0 text-xs text-mocha">{trailing}</span>}
        <span className="shrink-0 text-xs font-semibold text-accent-foreground">Open</span>
      </WorkspaceLink>
    </li>
  )
})

/** One Team on the overview, drawn again only when it, its Agents or their summary changes. */
const TeamCard = memo(function TeamCard({
  team,
  members,
  summary,
}: {
  team: Team
  members: Agent[]
  summary: string
}) {
  return (
    <li>
      <WorkspaceLink
        search={{ team: team.id }}
        className="flex h-full min-h-16 items-center gap-3 rounded-2xl border border-border bg-muted/40 px-3.5 py-2.5 text-foreground hover:border-sapphire-light hover:bg-accent/30"
      >
        <span className="min-w-0 flex-1">
          <span className="block truncate text-base font-semibold">{team.name}</span>
          <span className="block truncate text-xs text-mocha">
            {plural(members.length, 'member')}
            {summary ? ` · ${summary}` : ''}
          </span>
        </span>
        <span className="flex shrink-0 -space-x-2" aria-hidden="true">
          {members.slice(0, 4).map((member) => (
            <span key={member.id} className="rounded-full ring-2 ring-card">
              <AgentAvatar identity={member.identity} size={26} />
            </span>
          ))}
        </span>
      </WorkspaceLink>
    </li>
  )
}, sameCard)

function sameCard(
  a: { team: Team; members: Agent[]; summary: string },
  b: { team: Team; members: Agent[]; summary: string },
): boolean {
  return (
    a.team === b.team &&
    a.summary === b.summary &&
    a.members.length === b.members.length &&
    a.members.every((member, index) => member === b.members[index])
  )
}
