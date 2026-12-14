// The Agents page's list: every Agent, grouped by Team, found by name, with what can be done to
// each.

import {
  type Agent,
  type ChatModelEntry,
  chosenName,
  type ProfileSummary,
  type Team,
} from '@bazilion/api-types'
import { Link } from '@tanstack/react-router'
import { Bot } from 'lucide-react'
import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { archiveAgent, deleteAgent, unarchiveAgent } from '../../lib/agent-actions'
import { errorMessage } from '../../lib/api'
import {
  type AgentFilter,
  agentCounts,
  agentModel,
  count,
  groupAgents,
  templateName,
} from '../../lib/manage'
import { MODE_SENTENCE } from '../../lib/team-policy'
import { AgentAvatar } from '../AgentAvatar'
import { Button } from '../Button'
import { ConfirmDialog } from '../ConfirmDialog'
import { Segmented } from '../Segmented'
import {
  CardBody,
  CardEmpty,
  CardList,
  CardToolbar,
  Chip,
  GroupHeader,
  ListRow,
  Notice,
  RowMenu,
  SearchField,
  SetupCard,
} from '../ui/parts'
import { MoveAgentDialog } from './MoveAgentDialog'

export function AgentsCard({
  agents,
  teams,
  templates,
  chat,
  onSpawn,
  onChanged,
}: {
  /** Every Agent, archived ones included. */
  agents: Agent[]
  teams: Team[]
  templates: ProfileSummary[]
  chat: ChatModelEntry[]
  /** Open the spawn dialog. */
  onSpawn: () => void
  /** Called after a change; resolves once the page has the new list. */
  onChanged: () => Promise<void>
}) {
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<AgentFilter>('current')
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [archived, setArchived] = useState<Agent | null>(null)
  const [moving, setMoving] = useState<Agent | null>(null)
  const [deleting, setDeleting] = useState<Agent | null>(null)
  const counts = agentCounts(agents)
  // The archived row may have left the list, taking focus with it: the undo is where it goes,
  // once the list has reloaded and the button can take it.
  const restoreButton = useRef<HTMLButtonElement>(null)
  const [focusRestore, setFocusRestore] = useState(false)
  useEffect(() => {
    if (!focusRestore || busy !== null) return
    restoreButton.current?.focus()
    setFocusRestore(false)
  }, [focusRestore, busy])
  const groups = groupAgents(agents, teams, filter, query)

  // The rows hold these for good; they act with what this render has. A key typed in the search
  // draws only the rows that come or go.
  const latest = useRef({ archive: (_agent: Agent) => {}, restore: (_agent: Agent) => {} })
  const actions = useMemo<AgentActions>(
    () => ({
      archive: (agent) => latest.current.archive(agent),
      restore: (agent) => latest.current.restore(agent),
      move: setMoving,
      remove: setDeleting,
    }),
    [],
  )

  async function run(agent: Agent, work: () => Promise<void>) {
    setBusy(agent.id)
    setError(null)
    try {
      await work()
      await onChanged()
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setBusy(null)
    }
  }
  const archive = (agent: Agent) =>
    run(agent, async () => {
      await archiveAgent(agent.id)
      setArchived(agent)
      setFocusRestore(true)
    })
  const restore = (agent: Agent) =>
    run(agent, async () => {
      await unarchiveAgent(agent.id)
      setArchived(null)
    })

  latest.current = {
    archive: (agent) => void archive(agent),
    restore: (agent) => void restore(agent),
  }

  return (
    <SetupCard
      labelledBy="manage-agents"
      icon={<Bot className="size-5" />}
      title="Agents"
      description="Grouped by Team. An archived Agent keeps its files and conversations, takes no work, and can be restored."
    >
      <CardToolbar>
        <SearchField
          label="Find an Agent"
          placeholder="Find by name, creature or vibe"
          value={query}
          onChange={setQuery}
          className="min-w-0 flex-1 basis-60"
        />
        <Segmented
          label="Which Agents"
          value={filter}
          onChange={setFilter}
          options={[
            { id: 'current', label: `Current ${counts.current}` },
            { id: 'archived', label: `Archived ${counts.archived}` },
            { id: 'all', label: 'All' },
          ]}
        />
      </CardToolbar>

      {archived && (
        <CardBody className="py-3">
          <Notice
            tone="neutral"
            actions={
              <Button
                ref={restoreButton}
                variant="ghost"
                disabled={busy !== null}
                onClick={() => void restore(archived)}
              >
                Restore {archived.name}
              </Button>
            }
          >
            {archived.name} is archived. It keeps its files and conversations and takes no work
            until it is restored.
          </Notice>
        </CardBody>
      )}
      {error && (
        <CardBody className="py-3">
          <Notice tone="warning" role="alert" title="That did not work.">
            {error}
          </Notice>
        </CardBody>
      )}

      {agents.length === 0 ? (
        <CardEmpty
          icon={<Bot className="size-5" />}
          title="No Agents yet"
          action={
            <Button
              variant="primary"
              disabled={templates.length === 0 || teams.length === 0}
              onClick={onSpawn}
            >
              Add an Agent
            </Button>
          }
        >
          An Agent is spawned from a template into a Team, and starts talking as soon as it is.
        </CardEmpty>
      ) : groups.length === 0 ? (
        <CardEmpty
          title={query.trim() ? `No Agent matches “${query.trim()}”` : emptyFilter(filter)}
        >
          {query.trim()
            ? 'Try another name, or look in all of them.'
            : 'Archived Agents appear here when there are any.'}
        </CardEmpty>
      ) : (
        groups.map(({ team, agents: members }) => (
          <section key={team.id} aria-label={team.name}>
            <GroupHeader
              title={team.name}
              meta={`${count(members.length, 'Agent')} · ${MODE_SENTENCE[team.policyMode].toLowerCase()}`}
              action={
                <Link to="/" search={{ team: team.id, panel: 'team' }}>
                  Go to the Team
                </Link>
              }
            />
            <CardList>
              {members.map((agent) => (
                <ManagedAgent
                  key={agent.id}
                  agent={agent}
                  templates={templates}
                  chat={chat}
                  busy={busy === agent.id}
                  movable={teams.length > 1}
                  actions={actions}
                />
              ))}
            </CardList>
          </section>
        ))
      )}

      {moving && (
        <MoveAgentDialog
          agent={moving}
          teams={teams}
          onClose={() => setMoving(null)}
          onMoved={async () => {
            setMoving(null)
            await onChanged()
          }}
        />
      )}
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open) setDeleting(null)
        }}
        title={`Delete ${deleting?.name ?? 'this Agent'} permanently?`}
        description={
          <p className="m-0">
            This removes the Agent, its conversations, messages, schedules, skill attachments and
            its folder. It cannot be undone. To keep them, archive it instead.
          </p>
        }
        confirmLabel="Delete permanently"
        onConfirm={async () => {
          if (!deleting) return
          await deleteAgent(deleting.id)
          if (archived?.id === deleting.id) setArchived(null)
          await onChanged()
        }}
      />
    </SetupCard>
  )
}

function emptyFilter(filter: AgentFilter): string {
  return filter === 'archived' ? 'No archived Agents' : 'No current Agents'
}

/** What a row of the list does; the same object for the life of the list. */
interface AgentActions {
  archive: (agent: Agent) => void
  restore: (agent: Agent) => void
  move: (agent: Agent) => void
  remove: (agent: Agent) => void
}

/** One Agent on Manage, drawn again only when it, its template or model, or its being busy changes. */
const ManagedAgent = memo(function ManagedAgent({
  agent,
  templates,
  chat,
  busy,
  movable,
  actions,
}: {
  agent: Agent
  templates: ProfileSummary[]
  chat: ChatModelEntry[]
  busy: boolean
  /** There is another Team to move it to. */
  movable: boolean
  actions: AgentActions
}) {
  const template = templates.find((entry) => entry.id === agent.profileId)
  const model = agentModel(agent, templates, chat)
  const isArchived = agent.status === 'archived'
  const identity = [agent.identity?.creature, agent.identity?.vibe].filter(Boolean).join(' · ')
  return (
    <ListRow
      inline
      leading={<AgentAvatar identity={agent.identity} size={32} />}
      title={
        <Link to="/" search={{ agent: agent.id }} className="text-foreground hover:text-primary">
          {agent.name}
          {chosenName(agent) && (
            <span className="font-normal text-muted-foreground">
              {' '}
              · calls itself {chosenName(agent)}
            </span>
          )}
        </Link>
      }
      chip={isArchived && <Chip tone="neutral">Archived</Chip>}
      meta={
        <>
          {identity && <span>{identity}</span>}
          <span>
            {template ? (
              <a href={`/templates/agents/${encodeURIComponent(template.id)}`}>
                {templateName(template)}
              </a>
            ) : (
              agent.profileId
            )}{' '}
            template
          </span>
          {model && (
            <span className={model.missing ? 'font-semibold text-warning' : ''}>
              {model.name}
              {model.missing ? ', not in Chat' : model.inherited ? '' : ', its own'}
            </span>
          )}
        </>
      }
      actions={
        <>
          {isArchived && (
            <Button variant="ghost" disabled={busy} onClick={() => actions.restore(agent)}>
              Restore
            </Button>
          )}
          {/* Archived, with no other Team to move to, deleting is all there is to do: no menu for it. */}
          {isArchived && !movable ? (
            <Button
              variant="danger"
              disabled={busy}
              aria-label={`Delete ${agent.name} permanently`}
              onClick={() => actions.remove(agent)}
            >
              Delete…
            </Button>
          ) : (
            <RowMenu
              label={`More for ${agent.name}`}
              disabled={busy}
              items={[
                movable && { label: 'Move to another Team…', onSelect: () => actions.move(agent) },
                !isArchived && { label: 'Archive', onSelect: () => actions.archive(agent) },
                {
                  label: 'Delete permanently…',
                  danger: true,
                  onSelect: () => actions.remove(agent),
                },
              ]}
            />
          )}
        </>
      }
    />
  )
})
