// The workspace's left side: Teams with their Agents, each Agent with what it is doing right
// now. In a full-width view it folds to a column of avatars (SlimRail).

import { type Agent, DEFAULT_PROFILE_ID, type Team } from '@bazilion/api-types'
import { useRouter } from '@tanstack/react-router'
import { UsersRound } from 'lucide-react'
import { useCallback, useMemo, useRef, useState } from 'react'
import { archiveAgent } from '../../../lib/agent-actions'
import { RenameAgentDialog } from '../../agent/RenameAgentDialog'
import { Button } from '../../Button'
import { ConfirmDialog } from '../../ConfirmDialog'
import { Dialog } from '../../Dialog'
import { SpawnDialog } from '../../SpawnDialog'
import { SpawnTeamModal } from '../../SpawnTeamModal'
import { TeamForm } from '../../TeamForm'
import { DeleteTeamDialog } from '../../team/DeleteTeamDialog'
import { useWorkspace } from '../context'
import { NewMenu } from './NewMenu'
import { isGroupOpen, writeOpenGroupsCookie } from './open-groups'
import { sortProfiles } from './order'
import { TeamGroup } from './TeamGroup'
import { useRailOrder } from './use-rail-order'

export function Rail({ initialOpenGroups }: { initialOpenGroups: Record<string, boolean> }) {
  const { agents, teams, profiles, teamTemplates, agent: open, team: inView } = useWorkspace()
  const router = useRouter()
  const [spawnProfile, setSpawnProfile] = useState<string | null>(null)
  const [spawnTeam, setSpawnTeam] = useState<string | undefined>(undefined)
  const [spawnTemplate, setSpawnTemplate] = useState<string | null>(null)
  const [createTeamOpen, setCreateTeamOpen] = useState(false)
  const [createTeamBusy, setCreateTeamBusy] = useState(false)
  const [renameTarget, setRenameTarget] = useState<Agent | null>(null)
  const [archiveTarget, setArchiveTarget] = useState<Agent | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<Team | null>(null)
  const [openGroups, setOpenGroups] = useState(initialOpenGroups)
  const newButton = useRef<HTMLButtonElement | null>(null)
  const refocusNewButton = () => window.requestAnimationFrame(() => newButton.current?.focus())

  // The seeded default template and Team come first: the one-click path for a new install.
  const sortedProfiles = useMemo(() => sortProfiles(profiles), [profiles])
  // The owner's order, with a drag or a Move shown before the daemon has it.
  const order = useRailOrder(teams, agents)
  const sortedTeams = order.teams
  const template = teamTemplates.find((entry) => entry.id === spawnTemplate)
  const selectedId = open?.agent.id ?? null
  const onOpenChange = useCallback((teamId: string, next: boolean) => {
    setOpenGroups((current) => {
      const merged = { ...current, [teamId]: next }
      writeOpenGroupsCookie(merged)
      return merged
    })
  }, [])

  return (
    <aside className="flex h-full flex-col overflow-hidden rounded-lg border border-border bg-card shadow-baziu-sm lg:rounded-none lg:border-0 lg:shadow-none">
      <header className="flex items-center justify-between gap-3 border-b border-border bg-muted/60 px-3 py-1.5">
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-accent text-accent-foreground">
            <UsersRound className="size-4" aria-hidden="true" />
          </span>
          <div className="flex min-w-0 items-baseline gap-2">
            <div className="text-sm font-semibold leading-tight text-foreground">Teams</div>
            <p className="sr-only">
              {agents.length} Agent{agents.length === 1 ? '' : 's'} in {teams.length} Team
              {teams.length === 1 ? '' : 's'}
            </p>
          </div>
        </div>
        <NewMenu
          buttonRef={newButton}
          profiles={sortedProfiles}
          teamTemplates={teamTemplates}
          onSpawnAgent={(profileId) => {
            setSpawnTeam(inView?.id)
            setSpawnProfile(profileId)
          }}
          onSpawnTeam={(templateId) => setSpawnTemplate(templateId)}
          onCreateTeam={() => setCreateTeamOpen(true)}
        />
      </header>

      <nav className="flex-1 overflow-y-auto p-1.5" aria-label="Teams and Agents">
        {order.error && (
          <p
            role="alert"
            className="m-1 mb-2 flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive"
          >
            <span className="flex-1">{order.error}</span>
            <button
              type="button"
              onClick={order.clearError}
              className="unstyled px-1 hover:opacity-70"
              aria-label="Dismiss"
            >
              ×
            </button>
          </p>
        )}
        {/* Where the Overview shows beside the list, its own button is the way to the first Agent. */}
        {agents.length === 0 && (
          <div className="m-1 mb-2 flex flex-col items-center rounded-md border border-dashed border-border bg-muted/30 px-4 py-6 text-center lg:hidden">
            <p className="m-0 text-sm font-semibold text-foreground">No Agents yet</p>
            <p className="mt-1 text-xs leading-5 text-muted-foreground">
              Your default Team is ready. Add the first Agent to start a conversation.
            </p>
            {sortedProfiles[0] ? (
              <Button
                variant="primary"
                className="mt-3"
                onClick={() => setSpawnProfile(sortedProfiles[0]?.id ?? DEFAULT_PROFILE_ID)}
              >
                Add the first Agent
              </Button>
            ) : (
              <a href="/templates/agents?new=1" className="mt-3 text-xs font-semibold">
                Create an Agent template
              </a>
            )}
          </div>
        )}
        {sortedTeams.map((team, index) => {
          const current = inView?.id === team.id
          const members = order.membersOf(team.id)
          const mine = open?.team.id === team.id
          // A drag over this Team or one of its Agents: only this Team is drawn again.
          const drop =
            order.drop &&
            (order.drop.id === team.id || members.some((agent) => agent.id === order.drop?.id))
              ? order.drop
              : null
          return (
            <TeamGroup
              key={team.id}
              team={team}
              members={members}
              current={current}
              isOpen={isGroupOpen(openGroups, team.id, current)}
              onOpenChange={onOpenChange}
              openAgentId={mine ? (open?.agent.id ?? null) : null}
              selectedId={members.some((agent) => agent.id === selectedId) ? selectedId : null}
              drop={drop}
              canMoveUp={index > 0}
              canMoveDown={index < sortedTeams.length - 1}
              actions={order.actions}
              onRename={setRenameTarget}
              onArchive={setArchiveTarget}
              onDelete={setDeleteTarget}
            />
          )
        })}
      </nav>

      {spawnProfile && (
        <SpawnDialog
          profiles={sortedProfiles}
          teams={sortedTeams}
          profileId={spawnProfile}
          teamId={spawnTeam}
          onClose={() => {
            setSpawnProfile(null)
            refocusNewButton()
          }}
        />
      )}
      {template && (
        <SpawnTeamModal
          template={template}
          teams={sortedTeams}
          onClose={() => {
            setSpawnTemplate(null)
            refocusNewButton()
          }}
          onSpawned={(slug) => {
            setSpawnTemplate(null)
            void router.navigate({ to: '/', search: { team: slug, panel: 'team' } })
          }}
        />
      )}
      {createTeamOpen && (
        <Dialog
          title="Create a Team"
          description="A Team is one workspace: its folder, its Agents, its notes about you and shared memory, and who may message whom."
          busy={createTeamBusy}
          onClose={() => {
            setCreateTeamOpen(false)
            refocusNewButton()
          }}
        >
          <TeamForm
            taken={teams}
            onBusyChange={setCreateTeamBusy}
            onCreated={async (team) => {
              setCreateTeamOpen(false)
              await router.navigate({ to: '/', search: { team: team.id, panel: 'team' } })
            }}
            extraActions={(busy) => (
              <Button variant="ghost" disabled={busy} onClick={() => setCreateTeamOpen(false)}>
                Cancel
              </Button>
            )}
          />
        </Dialog>
      )}
      {renameTarget && (
        <RenameAgentDialog
          agent={renameTarget}
          onClose={() => setRenameTarget(null)}
          onRenamed={() => router.invalidate()}
        />
      )}
      {deleteTarget && (
        <DeleteTeamDialog
          team={deleteTarget}
          onClose={() => setDeleteTarget(null)}
          onDeleted={async (team) => {
            // The Team in view is gone, and whatever of it was open with it.
            if (team.id === inView?.id) await router.navigate({ to: '/', search: {} })
            else await router.invalidate()
          }}
        />
      )}
      <ConfirmDialog
        open={archiveTarget !== null}
        onOpenChange={(next) => {
          if (!next) setArchiveTarget(null)
        }}
        title={`Archive ${archiveTarget?.name ?? 'the Agent'}?`}
        description={
          <p>
            The Agent leaves this list and receives no work. Restore it later under Manage → Agents,
            in Archived.
          </p>
        }
        confirmLabel="Archive Agent"
        confirmVariant="primary"
        onConfirm={async () => {
          if (!archiveTarget) return
          await archiveAgent(archiveTarget.id)
          if (archiveTarget.id === selectedId) await router.navigate({ to: '/', search: {} })
          else await router.invalidate()
        }}
      />
    </aside>
  )
}
