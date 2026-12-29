// One Agent in the rail: its avatar, name and what it is doing, with a menu for its settings,
// renaming and archiving.

import { type Agent, chosenName } from '@bazilion/api-types'
import { Link } from '@tanstack/react-router'
import {
  Archive,
  ArrowDown,
  ArrowUp,
  Ellipsis,
  GripVertical,
  Pencil,
  Send,
  Settings2,
} from 'lucide-react'
import { DropdownMenu } from 'radix-ui'
import { memo } from 'react'
import { shortTime, useAgentActivity, useAgentState } from '../../../lib/activity'
import { useHydrated } from '../../../lib/use-resource'
import { AgentAvatar } from '../../AgentAvatar'
import { useMenuFocus } from '../../menu-focus'
import { STATE_DOT, STATE_TEXT } from '../state-style'
import { WorkspaceLink } from '../WorkspaceLink'
import { MENU_ITEM } from './menu'
import { DROP_MARK_CLASS, type DropMark, type RailActions } from './use-rail-order'

const IDLE = { kind: 'idle', text: 'Idle' } as const

/**
 * Drawn again only when this Agent, its place or its state changes: not when another Agent's
 * state does, nor at every navigation.
 */
export const AgentRow = memo(function AgentRow({
  agent,
  selected,
  mark,
  canMoveUp,
  canMoveDown,
  actions,
  onRename,
  onArchive,
}: {
  agent: Agent
  selected: boolean
  /** Where a dragged row would land next to this one. */
  mark: DropMark
  canMoveUp: boolean
  canMoveDown: boolean
  /** Dragging and moving rows within the Team (BAZ-098). */
  actions: RailActions
  onRename: (agent: Agent) => void
  onArchive: (agent: Agent) => void
}) {
  const hydrated = useHydrated()
  const focus = useMenuFocus({ modal: false })
  const state = useAgentState(agent.id) ?? IDLE
  const lastActivityAt = useAgentActivity(agent.id)?.lastActivityAt ?? null
  return (
    <div
      className={`group/row relative rounded-full ${mark ? DROP_MARK_CLASS[mark] : ''}`}
      {...actions.dropTarget(agent.id, agent.teamId)}
    >
      {/* Dragging the row moves the Agent in its Team; the grip says so when pointed at. */}
      <GripVertical
        aria-hidden="true"
        className="pointer-events-none absolute -left-1.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground opacity-0 transition-opacity group-hover/row:opacity-100"
      />
      <WorkspaceLink
        {...actions.dragSource({ kind: 'agent', id: agent.id, teamId: agent.teamId })}
        search={{ agent: agent.id }}
        keep={KEEP_PANEL}
        aria-current={selected ? 'page' : undefined}
        className={`flex min-h-9 items-center gap-2.5 rounded-full border py-1 pl-2 pr-3 transition-colors group-hover/row:pr-9 group-has-[button:focus-visible]/row:pr-9 group-has-[[data-state=open]]/row:pr-9 [@media(hover:none)]:min-h-11 [@media(hover:none)]:pr-9 hover:bg-accent/60 ${
          selected ? 'border-primary/20 bg-accent shadow-baziu-sm' : 'border-transparent'
        }`}
      >
        <AgentAvatar identity={agent.identity} size={26} />
        <span className="block min-w-0 flex-1">
          <span className="flex items-center gap-1.5">
            <span
              className={`min-w-0 truncate text-sm font-semibold leading-tight ${
                selected ? 'text-accent-foreground' : 'text-foreground'
              }`}
            >
              {agent.name}
              {chosenName(agent) && (
                <span className="font-normal text-muted-foreground"> · {chosenName(agent)}</span>
              )}
            </span>
            {agent.telegramTopicId !== null && (
              <span
                className="shrink-0 text-primary"
                title={`Telegram topic #${agent.telegramTopicId}`}
                role="img"
                aria-label={`Bound to Telegram topic ${agent.telegramTopicId}`}
              >
                <Send className="size-3" aria-hidden="true" />
              </span>
            )}
            {hydrated && lastActivityAt !== null && (
              <time
                dateTime={new Date(lastActivityAt).toISOString()}
                className="ml-auto shrink-0 text-xs font-normal text-muted-foreground"
              >
                {shortTime(lastActivityAt)}
              </time>
            )}
          </span>
          <span
            className={`${state.kind === 'idle' ? 'sr-only' : 'flex'} items-center gap-1.5 text-xs leading-snug ${STATE_TEXT[state.kind]}`}
          >
            <span
              className={`size-[7px] shrink-0 rounded-full ${STATE_DOT[state.kind]}`}
              aria-hidden="true"
            />
            <span className="min-w-0 truncate">{state.text}</span>
          </span>
        </span>
      </WorkspaceLink>
      <DropdownMenu.Root modal={false}>
        <DropdownMenu.Trigger asChild ref={focus.trigger}>
          <button
            type="button"
            aria-label={`More for ${agent.name}`}
            className="unstyled absolute right-1 top-1/2 flex size-7 -translate-y-1/2 items-center justify-center rounded-full text-muted-foreground opacity-0 transition-opacity hover:bg-card hover:text-primary focus-visible:opacity-100 group-hover/row:opacity-100 data-[state=open]:opacity-100 [@media(hover:none)]:opacity-100"
          >
            <Ellipsis className="size-4" aria-hidden="true" />
          </button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            {...focus.content}
            align="start"
            sideOffset={4}
            className="z-50 w-48 rounded-lg border border-border bg-popover p-1.5 text-popover-foreground shadow-baziu-lg outline-none"
          >
            <DropdownMenu.Item asChild className={MENU_ITEM}>
              <Link to="/" search={{ agent: agent.id, panel: 'agent' }}>
                <Settings2 className="size-3.5" aria-hidden="true" />
                Agent settings
              </Link>
            </DropdownMenu.Item>
            <DropdownMenu.Item className={MENU_ITEM} onSelect={() => onRename(agent)}>
              <Pencil className="size-3.5" aria-hidden="true" />
              Rename
            </DropdownMenu.Item>
            <DropdownMenu.Item
              className={MENU_ITEM}
              disabled={!canMoveUp}
              onSelect={() => actions.moveAgent(agent.teamId, agent.id, -1)}
            >
              <ArrowUp className="size-3.5" aria-hidden="true" />
              Move up
            </DropdownMenu.Item>
            <DropdownMenu.Item
              className={MENU_ITEM}
              disabled={!canMoveDown}
              onSelect={() => actions.moveAgent(agent.teamId, agent.id, 1)}
            >
              <ArrowDown className="size-3.5" aria-hidden="true" />
              Move down
            </DropdownMenu.Item>
            <DropdownMenu.Item className={MENU_ITEM} onSelect={() => onArchive(agent)}>
              <Archive className="size-3.5" aria-hidden="true" />
              Archive
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    </div>
  )
})

/** A row keeps the side panel that is open when it is clicked. */
const KEEP_PANEL = ['panel'] as const
