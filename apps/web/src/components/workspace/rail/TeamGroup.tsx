// One Team in the rail: a band with its name, which opens the Team, what its Agents are doing and
// an arrow that folds them away, then a row per Agent. The band is what tells a Team from the
// Agents under it at a glance: it has the page's own colour, and an Agent's row has none.

import type { Agent, Team } from '@bazilion/api-types'
import { Link } from '@tanstack/react-router'
import {
  ArrowDown,
  ArrowUp,
  ChevronRight,
  Ellipsis,
  GripVertical,
  Settings2,
  Trash2,
} from 'lucide-react'
import { DropdownMenu } from 'radix-ui'
import { memo, useMemo } from 'react'
import { teamLine, useAgentStates } from '../../../lib/activity'
import { useMenuFocus } from '../../menu-focus'
import { WorkspaceLink } from '../WorkspaceLink'
import { AgentRow } from './AgentRow'
import { MENU_ITEM } from './menu'
import { DROP_MARK_CLASS, dropMarkOf, type RailActions } from './use-rail-order'

/**
 * Drawn again only when the Team, its Agents, what they are doing as a whole or its part of the
 * selection changes.
 */
export const TeamGroup = memo(function TeamGroup({
  team,
  members,
  current,
  isOpen,
  onOpenChange,
  openAgentId,
  selectedId,
  drop,
  canMoveUp,
  canMoveDown,
  actions,
  onRename,
  onArchive,
  onDelete,
}: {
  team: Team
  members: Agent[]
  /** The Team in view. */
  current: boolean
  isOpen: boolean
  /** The user opened or closed the fold. */
  onOpenChange: (teamId: string, open: boolean) => void
  /** The open Agent when it belongs to this Team: the Team's page is not what is open then. */
  openAgentId: string | null
  /** The selected Agent when it belongs to this Team. */
  selectedId: string | null
  /** Where a dragged row would land, when that is in this Team. */
  drop: { id: string; after: boolean } | null
  canMoveUp: boolean
  canMoveDown: boolean
  /** Dragging and moving rows (BAZ-098). */
  actions: RailActions
  onRename: (agent: Agent) => void
  onArchive: (agent: Agent) => void
  /** Delete the Team: asked first, with what goes with it. */
  onDelete: (team: Team) => void
}) {
  const ids = useMemo(() => members.map((agent) => agent.id), [members])
  const line = teamLine(useAgentStates(ids))
  const mark = dropMarkOf(drop, team.id)
  const focus = useMenuFocus({ modal: false })
  // Its Agents, for the fold's button to name.
  const fold = `rail-team-${team.id}`
  // The Team's own page is what is open: its band is then marked as an open Agent's row is.
  const page = current && openAgentId === null
  return (
    <div
      className={`group/team relative mb-2 rounded-full last:mb-0 ${mark ? DROP_MARK_CLASS[mark] : ''}`}
      {...actions.dropTarget(team.id)}
    >
      {/* Dragging the Team's line moves the Team; the grip says so when pointed at. */}
      <GripVertical
        aria-hidden="true"
        className="pointer-events-none absolute -left-1.5 top-2.5 size-3.5 text-muted-foreground opacity-0 transition-opacity group-hover/team:opacity-100"
      />
      <div
        className={`flex min-h-8 items-center rounded-full border text-sm transition-colors hover:bg-accent/60 [@media(hover:none)]:min-h-9 ${
          page
            ? 'border-primary/20 bg-accent'
            : current
              ? 'border-border bg-background'
              : 'border-transparent bg-background'
        }`}
      >
        {/* The arrow folds the Team's Agents away and back. The name is the way into the Team,
            as an Agent's name is into its conversation. */}
        <button
          type="button"
          aria-expanded={isOpen}
          aria-controls={fold}
          aria-label={`Agents of ${team.name}`}
          title={isOpen ? 'Hide its Agents' : 'Show its Agents'}
          onClick={() => onOpenChange(team.id, !isOpen)}
          className="unstyled ml-0.5 flex size-7 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-card hover:text-primary"
        >
          <ChevronRight
            className={`size-3.5 transition-transform ${isOpen ? 'rotate-90' : ''}`}
            aria-hidden="true"
          />
        </button>
        <WorkspaceLink
          {...actions.dragSource({ kind: 'team', id: team.id })}
          search={{ team: team.id }}
          keep={KEEP_PANEL}
          aria-current={page ? 'page' : undefined}
          className={`flex min-w-0 flex-1 items-center gap-1.5 self-stretch py-0.5 pr-3 group-hover/team:pr-9 group-has-[button:focus-visible]/team:pr-9 group-has-[[data-state=open]]/team:pr-9 [@media(hover:none)]:pr-9 ${
            page ? 'text-accent-foreground' : 'text-foreground'
          }`}
        >
          <span className="min-w-0 flex-1 truncate font-bold">{team.name}</span>
          <span className="shrink-0 text-xs text-muted-foreground">
            <span aria-hidden="true">{line.shown}</span>
            <span className="sr-only">{line.spoken}</span>
          </span>
        </WorkspaceLink>
      </div>
      <div id={fold} hidden={!isOpen}>
        {members.length === 0 ? (
          <div className="py-2 pl-7 pr-2 text-xs text-muted-foreground">No Agents in this Team</div>
        ) : (
          <div className="space-y-px py-0.5 pl-1">
            {members.map((agent, index) => (
              <AgentRow
                key={agent.id}
                agent={agent}
                selected={agent.id === selectedId}
                mark={dropMarkOf(drop, agent.id)}
                canMoveUp={index > 0}
                canMoveDown={index < members.length - 1}
                actions={actions}
                onRename={onRename}
                onArchive={onArchive}
              />
            ))}
          </div>
        )}
      </div>
      <DropdownMenu.Root modal={false}>
        <DropdownMenu.Trigger asChild ref={focus.trigger}>
          <button
            type="button"
            aria-label={`More for ${team.name}`}
            className="unstyled absolute right-1 top-0.5 flex size-7 items-center justify-center rounded-full text-muted-foreground opacity-0 transition-opacity hover:bg-card hover:text-primary focus-visible:opacity-100 group-hover/team:opacity-100 data-[state=open]:opacity-100 [@media(hover:none)]:opacity-100"
          >
            <Ellipsis className="size-4" aria-hidden="true" />
          </button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            {...focus.content}
            align="start"
            sideOffset={4}
            className="z-50 w-44 rounded-lg border border-border bg-popover p-1.5 text-popover-foreground shadow-baziu-lg outline-none"
          >
            {/* As an Agent's menu has its settings: the Team's tab of the side panel. */}
            <DropdownMenu.Item asChild className={MENU_ITEM}>
              <Link to="/" search={{ team: team.id, panel: 'team' }}>
                <Settings2 className="size-3.5" aria-hidden="true" />
                Team settings
              </Link>
            </DropdownMenu.Item>
            <DropdownMenu.Item
              className={MENU_ITEM}
              disabled={!canMoveUp}
              onSelect={() => actions.moveTeam(team.id, -1)}
            >
              <ArrowUp className="size-3.5" aria-hidden="true" />
              Move up
            </DropdownMenu.Item>
            <DropdownMenu.Item
              className={MENU_ITEM}
              disabled={!canMoveDown}
              onSelect={() => actions.moveTeam(team.id, 1)}
            >
              <ArrowDown className="size-3.5" aria-hidden="true" />
              Move down
            </DropdownMenu.Item>
            <DropdownMenu.Item
              className={`${MENU_ITEM} text-danger data-[highlighted]:text-danger`}
              onSelect={() => onDelete(team)}
            >
              <Trash2 className="size-3.5" aria-hidden="true" />
              Delete…
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    </div>
  )
})

/** The Team's line keeps the side panel that is open when it is clicked, as an Agent's row does. */
const KEEP_PANEL = ['panel'] as const
