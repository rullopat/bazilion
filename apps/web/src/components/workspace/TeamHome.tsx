// What the middle of the workspace shows when a Team is in view and no Agent is open: the Team's
// members to pick from, each with what it is doing, and its day so far.

import type { Agent, Team } from '@bazilion/api-types'
import { Link } from '@tanstack/react-router'
import { ArrowLeft, Code2, Images, Network, Plus } from 'lucide-react'
import { memo, useMemo, useState } from 'react'
import { teamSummary, useAgentState, useAgentStates } from '../../lib/activity'
import { MODE_NAME } from '../../lib/team-policy'
import type { PanelTab } from '../../lib/workspace'
import { AgentAvatar } from '../AgentAvatar'
import { Button } from '../Button'
import { TeamThread, useTeamMessages } from '../connections/TeamThread'
import { ResultTile } from '../files/ResultTile'
import { useResults } from '../files/use-results'
import { SpawnDialog } from '../SpawnDialog'
import { useWorkspace } from './context'
import { useTeamCounts } from './counts'
import { PanelToggle } from './PanelToggle'
import { STATE_DOT } from './state-style'
import { TeamToday } from './TeamToday'
import { WorkspaceLink } from './WorkspaceLink'

const VIEWS = [
  { view: 'connections', label: 'Connections', icon: Network },
  { view: 'changes', label: 'Changes', icon: Code2 },
  { view: 'files', label: 'Files', icon: Images },
] as const

const HEADING =
  'm-0 mb-2 mt-7 font-body text-xs font-bold uppercase tracking-[0.08em] text-muted-foreground'

export function TeamHome({
  team,
  panel,
  lastPanel,
}: {
  team: Team
  /** The side panel's tab, or `none` when it is not on screen. */
  panel: PanelTab | 'none'
  /** The tab the panel reopens on. */
  lastPanel: PanelTab
}) {
  const { agents, profiles, teams } = useWorkspace()
  const [spawning, setSpawning] = useState(false)
  const members = useMemo(
    () => agents.filter((agent) => agent.teamId === team.id),
    [agents, team.id],
  )
  const ids = useMemo(() => members.map((member) => member.id), [members])
  const summary = teamSummary(useAgentStates(ids))
  const counts = useTeamCounts(team.id)
  const files = useResults(team.id, {}, 4)
  const messages = useTeamMessages(team.id, 50)
  return (
    <section
      aria-label={team.name}
      className="relative flex h-full flex-col overflow-y-auto rounded-[16px] border border-border bg-card px-4 py-5 shadow-baziu-sm sm:px-8 sm:py-8"
    >
      {/* Where it is above a conversation: the top right of the middle column. */}
      <PanelToggle
        panel={panel}
        lastPanel={lastPanel}
        className="absolute right-3 top-2.5 sm:right-4"
      />
      <div className="mx-auto w-full max-w-2xl">
        <Link
          to="/"
          search={{}}
          className="mb-4 inline-flex items-center gap-1.5 text-sm font-semibold lg:hidden"
        >
          <ArrowLeft className="size-3.5" aria-hidden="true" />
          All Teams
        </Link>
        {/* Clear of the panel's switch, in a column narrow enough that the two would meet. */}
        <h1 className="m-0 pr-6 font-display text-[1.9rem] leading-tight text-charcoal">
          {team.name}
        </h1>
        <p className="m-0 mt-1 text-sm text-mocha">
          {members.length} member{members.length === 1 ? '' : 's'}
          {summary ? ` · ${summary}` : ''}
        </p>

        {members.length === 0 ? (
          <div className="mt-6 rounded-2xl border border-dashed border-border bg-muted/40 px-5 py-8 text-center">
            <p className="m-0 text-sm font-semibold text-foreground">No Agents in this Team yet</p>
            <p className="mx-auto mb-0 mt-1 max-w-md text-sm text-muted-foreground">
              A Team's Agents share its folder and its memory, and hand work to each other. Add the
              first one to start a conversation.
            </p>
            <Button variant="primary" className="mt-4" onClick={() => setSpawning(true)}>
              <Plus className="size-4" aria-hidden="true" />
              Add an Agent
            </Button>
          </div>
        ) : (
          <>
            <ul className="m-0 mt-5 list-none space-y-2 p-0">
              {members.map((member) => (
                <TeamMember key={member.id} member={member} />
              ))}
            </ul>
            <div className="mt-4">
              <Button variant="ghost" onClick={() => setSpawning(true)}>
                <Plus className="size-4" aria-hidden="true" />
                Add an Agent
              </Button>
            </div>
          </>
        )}

        {members.length > 0 && (
          <>
            <h2 className={HEADING}>Today</h2>
            <TeamToday teamId={team.id} />
          </>
        )}

        {/* As many to a row as the column has room for, the row filled: two cards when Changes is
            left out, one above the other in a narrow column. Not for a Team without Agents, where
            there is nothing in them yet and adding one is the only thing to do. */}
        <div
          className={`mt-8 grid-cols-[repeat(auto-fit,minmax(min(12rem,100%),1fr))] gap-2 ${
            members.length === 0 ? 'hidden' : 'grid'
          }`}
        >
          {/* Changes only for a Team whose folder is a Git repository. */}
          {VIEWS.filter(({ view }) => view !== 'changes' || counts.repository !== false).map(
            ({ view, label, icon: Icon }) => (
              <Link
                key={view}
                to="/"
                search={{ team: team.id, view }}
                className="flex min-h-16 items-center gap-2.5 rounded-2xl border border-border bg-muted/50 px-3 py-2.5 text-foreground hover:border-sapphire-light hover:bg-accent/30"
              >
                <Icon className="size-[18px] shrink-0 text-mocha" aria-hidden="true" />
                <span className="min-w-0">
                  <span className="block truncate text-sm font-semibold">{label}</span>
                  <span className="block truncate text-xs text-mocha">
                    {view === 'connections'
                      ? `${MODE_NAME[team.policyMode]} · ${
                          messages.data?.length
                            ? `${messages.data.length} message${messages.data.length === 1 ? '' : 's'}`
                            : 'no messages yet'
                        }`
                      : view === 'changes'
                        ? counts.changes === null
                          ? 'Not readable'
                          : `${counts.changes} changed file${counts.changes === 1 ? '' : 's'}`
                        : `${counts.files ?? 0} saved file${counts.files === 1 ? '' : 's'}`}
                  </span>
                </span>
              </Link>
            ),
          )}
        </div>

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
                  open={{ team: team.id, view: 'files', result: result.id }}
                />
              ))}
            </div>
          </>
        )}

        {(messages.data?.length ?? 0) > 0 && (
          <>
            <h2 className={HEADING}>Lately between its Agents</h2>
            <TeamThread messages={messages.data ?? []} limit={4} />
          </>
        )}
      </div>
      {spawning && (
        <SpawnDialog
          profiles={profiles}
          teams={teams}
          teamId={team.id}
          onClose={() => setSpawning(false)}
        />
      )}
    </section>
  )
}

const IDLE = { kind: 'idle', text: 'Idle' } as const
const KEEP_PANEL = ['panel'] as const

/** One member on the Team's page, drawn again only when it or its state changes. */
const TeamMember = memo(function TeamMember({ member }: { member: Agent }) {
  const state = useAgentState(member.id) ?? IDLE
  return (
    <li>
      <WorkspaceLink
        search={{ agent: member.id }}
        keep={KEEP_PANEL}
        className="flex min-h-16 items-center gap-3 rounded-2xl border border-border bg-card px-3.5 py-2.5 text-foreground shadow-baziu-sm hover:border-sapphire-light hover:bg-accent/30"
      >
        <AgentAvatar identity={member.identity} size={40} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-base font-semibold">{member.name}</span>
          <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs text-mocha">
            <span
              className={`size-[7px] shrink-0 rounded-full ${STATE_DOT[state.kind]}`}
              aria-hidden="true"
            />
            <span className="min-w-0 truncate">{state.text}</span>
          </span>
        </span>
        <span className="shrink-0 text-xs font-semibold text-accent-foreground">Open</span>
      </WorkspaceLink>
    </li>
  )
})
