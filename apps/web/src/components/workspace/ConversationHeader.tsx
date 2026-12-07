// The bar above a conversation: who it is with, in which Team, on which model, which of the
// Agent's conversations it is, and the switch for the side panel. How full the model's window is
// shows under the composer (chat/WindowMeter.tsx), where it always has room.
//
// The bar wraps by its own width, not the window's: the column beside the list and the side panel
// can be narrow on a wide screen. Each part asks for what it needs before it shares a line: the
// Agent and its Team, the model whole, and the conversation menu with room for a readable title
// and the panel button. What does not fit goes to the next line, so nothing is pushed out of the
// bar or squeezed to an empty pill. On a phone the menu always has a line of its own.

import {
  type Conversation,
  type ConversationListResponse,
  chosenName,
  type ResolvedAgent,
  usageSummary,
} from '@bazilion/api-types'
import { Link, useRouter } from '@tanstack/react-router'
import {
  ArrowLeft,
  BarChart3,
  Check,
  ChevronDown,
  GitCommitVertical,
  History,
  MessageSquare,
  PanelRight,
  Pencil,
  Plus,
  ScanSearch,
} from 'lucide-react'
import { DropdownMenu } from 'radix-ui'
import { type CSSProperties, memo, useEffect, useRef, useState } from 'react'
import { shortTime, useTurnsEndedOf } from '../../lib/activity'
import { api, errorMessage } from '../../lib/api'
import { CONVERSATION_PAGE, readNewest } from '../../lib/conversation-pages'
import { NEW_CONVERSATION_EVENT } from '../../lib/shortcuts'
import { useHydrated, useResource } from '../../lib/use-resource'
import { cn } from '../../lib/utils'
import type { PanelTab, WorkspaceSearch } from '../../lib/workspace'
import { AgentAvatar } from '../AgentAvatar'
import { Button } from '../Button'
import type { ChatControls } from '../chat/ChatPane'
import { Dialog, DialogActions } from '../Dialog'
import { useMenuFocus } from '../menu-focus'
import { useWorkspace } from './context'
import { WorkspaceLink } from './WorkspaceLink'

// A chip gives way to a long name with an ellipsis, and always keeps a few letters of it.
const CHIP =
  'inline-flex h-[26px] min-w-[3.5rem] max-w-[11rem] shrink items-center gap-1 rounded-full border border-border bg-muted px-2.5 text-xs font-semibold text-mocha hover:border-sapphire-light hover:text-sapphire'
// The conversation menu with the panel button beside it asks for this much before it shares a
// line: enough for the first words of a title.
const MENU_LEAST = '10rem'
const MENU_ITEM =
  'flex min-h-10 w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm text-foreground outline-none data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground data-[disabled]:cursor-not-allowed data-[disabled]:opacity-50'

/** The model without its provider: `lmstudio:paper-coder-32b` reads as `paper-coder-32b`. */
function shortModel(model: string): string {
  const colon = model.indexOf(':')
  return colon > 0 ? model.slice(colon + 1) : model
}

export function ConversationHeader({
  agent,
  chat,
  panel,
  lastPanel,
}: {
  agent: ResolvedAgent
  /** Absent while an earlier conversation is being read. */
  chat?: ChatControls
  /** The side panel's tab, or `none` when it is not on screen (a narrow window hides one). */
  panel: PanelTab | 'none'
  /** The tab the panel reopens on. */
  lastPanel: PanelTab
}) {
  const { to } = useWorkspace()
  return (
    <div
      className="flex flex-wrap items-center gap-x-2.5 gap-y-2 border-b border-frost px-3 py-2.5 sm:px-4"
      style={{ '--menu-least': MENU_LEAST } as CSSProperties}
    >
      {/* Who: never wider than it needs. On a line of its own that is too narrow for it, a long
          Team name gives way four times as fast as the Agent's name, down to its few letters. */}
      <div className="flex min-w-0 max-w-full flex-[0_1_auto] items-center gap-2.5">
        <Link
          to="/"
          search={{}}
          aria-label="Back to the list of Agents"
          className="flex size-8 shrink-0 items-center justify-center rounded-[10px] border border-border text-mocha lg:hidden"
        >
          <ArrowLeft className="size-4" aria-hidden="true" />
        </Link>
        <AgentAvatar identity={agent.agent.identity} size={32} />
        <h1
          title={agent.agent.name}
          className="m-0 min-w-0 max-w-[14rem] shrink truncate font-display text-xl leading-tight text-charcoal"
        >
          {agent.agent.name}
          {chosenName(agent.agent) && (
            <span className="font-body text-sm text-muted-foreground">
              {' '}
              · {chosenName(agent.agent)}
            </span>
          )}
        </h1>
        <Link
          to="/"
          search={to({ panel: 'team', section: undefined })}
          title={agent.team.name}
          // A short Team name stays whole; only a long one gives way.
          className={cn(CHIP, 'shrink-[4]', agent.team.name.length <= 16 && 'shrink-0')}
        >
          <span className="min-w-0 truncate">{agent.team.name}</span>
        </Link>
      </div>
      {/* The model, whole up to the chip's own limit. */}
      <Link
        to="/"
        search={to({ panel: 'agent', section: undefined })}
        title={`Model: ${agent.model}`}
        className={cn(CHIP, 'hidden font-mono font-normal sm:inline-flex')}
      >
        <span className="min-w-0 truncate">{shortModel(agent.model)}</span>
        <ChevronDown className="size-[11px] shrink-0" aria-hidden="true" />
      </Link>
      {/* Which conversation, and the panel: they take what is left of their line, at the right. */}
      <div className="flex min-w-(--menu-least) flex-[1_1_100%] items-center justify-end gap-1.5 sm:basis-(--menu-least)">
        <ConversationMenu agentId={agent.agent.id} chat={chat} />
        <Link
          to="/"
          search={to({ panel: panel === 'none' ? lastPanel : 'none', section: undefined })}
          // A link, so no "pressed" state: its name says what it does next.
          aria-label={panel === 'none' ? 'Show the side panel' : 'Hide the side panel'}
          title={panel === 'none' ? 'Show the side panel' : 'Hide the side panel'}
          className={`flex size-8 shrink-0 items-center justify-center rounded-[10px] border ${
            panel === 'none'
              ? 'border-border bg-card text-mocha hover:text-sapphire'
              : 'border-primary/25 bg-accent text-accent-foreground'
          }`}
        >
          <PanelRight className="size-4" aria-hidden="true" />
        </Link>
      </div>
    </div>
  )
}

/**
 * How many conversations the menu shows, per Agent, for as long as the page is open: reading an
 * older one puts another bar on screen, which still lists as many, and so names it.
 */
const shownCount = new Map<string, number>()

/** The Agent's conversations: read an earlier one, continue it, start a new one, rename. */
function ConversationMenu({ agentId, chat }: { agentId: string; chat?: ChatControls }) {
  const focus = useMenuFocus()
  const { search, to, requestsShown, timeline, setTimeline } = useWorkspace()
  // A turn of this Agent may have named a conversation; another Agent's turn names none of these.
  const turnsEnded = useTurnsEndedOf(agentId)
  const router = useRouter()
  const hydrated = useHydrated()
  const base = `/api/agents/${encodeURIComponent(agentId)}/conversations`
  const [ownOpen, setOwnOpen] = useState(false)
  const [renaming, setRenaming] = useState<Conversation | null>(null)
  const [error, setError] = useState('')
  // A finished turn may have named the conversation after its first message. Each read takes the
  // newest ones again, as many as are shown (conversation-pages.ts).
  const list = useResource(
    (signal) =>
      readNewest(shownCount.get(base) ?? CONVERSATION_PAGE, (limit, offset) =>
        api<ConversationListResponse>(`${base}?limit=${limit}&offset=${offset}`, { signal }),
      ),
    [base],
    { refreshOn: turnsEnded },
  )
  const [loadingOlder, setLoadingOlder] = useState(false)
  const open = chat ? chat.conversationsOpen : ownOpen
  const setOpen = chat ? chat.setConversationsOpen : setOwnOpen
  const conversations = list.data?.conversations ?? []
  const total = list.data?.total ?? 0
  const activeId = list.data?.selectedId ?? null
  const shownId = search.conversation ?? activeId
  const shown = conversations.find((conversation) => conversation.id === shownId)

  async function showOlder() {
    setLoadingOlder(true)
    setError('')
    shownCount.set(base, conversations.length + CONVERSATION_PAGE)
    await list.reload()
    setLoadingOlder(false)
  }

  async function startNew() {
    setError('')
    try {
      await api(base, { body: {} })
      if (chat) {
        // The chat on screen loads the new, empty conversation.
        await chat.reload()
      } else {
        // An earlier conversation was being read: the chat that opens next starts from the
        // page's data, so that is loaded again, and waited for, before leaving.
        await router.invalidate({ sync: true })
        await router.navigate({ to: '/', search: to({ conversation: undefined }) })
      }
      await list.reload()
    } catch (cause) {
      setError(errorMessage(cause))
      setOpen(true)
    }
  }
  // The palette's "New conversation" does what the menu's own item does, with the latest state,
  // and not while a turn runs (the item is disabled then).
  const ask = useRef<() => void>(() => {})
  ask.current = () => {
    if (chat?.agentBusy) {
      setError('Wait for the turn to end, or stop it, before starting a new conversation.')
      setOpen(true)
      return
    }
    void startNew()
  }
  useEffect(() => {
    const onAsk = (event: Event) => {
      if ((event as CustomEvent<{ agentId: string }>).detail?.agentId === agentId) ask.current()
    }
    window.addEventListener(NEW_CONVERSATION_EVENT, onAsk)
    return () => window.removeEventListener(NEW_CONVERSATION_EVENT, onAsk)
  }, [agentId])

  return (
    <>
      <DropdownMenu.Root
        open={open}
        onOpenChange={(next) => {
          setOpen(next)
          if (next) void list.reload()
        }}
      >
        <DropdownMenu.Trigger asChild ref={focus.trigger}>
          <button
            type="button"
            // The title it shows comes first in its name (what is seen is what is said).
            aria-label={shown ? `${shown.title}: conversations` : 'Conversations'}
            className="unstyled inline-flex h-8 min-w-0 max-w-[15rem] items-center gap-1.5 rounded-[10px] border border-border bg-card px-2.5 text-sm font-semibold text-foreground hover:border-sapphire-light"
          >
            <MessageSquare className="size-[15px] shrink-0 text-mocha" aria-hidden="true" />
            <span className="min-w-0 truncate">{shown?.title ?? 'Conversations'}</span>
            <ChevronDown className="size-3 shrink-0 text-mocha" aria-hidden="true" />
          </button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            {...focus.content}
            align="end"
            sideOffset={6}
            collisionPadding={12}
            className="z-50 max-h-[70vh] w-[min(22rem,calc(100vw-1.5rem))] overflow-y-auto rounded-xl border border-border bg-popover p-1.5 text-popover-foreground shadow-baziu-lg outline-none"
          >
            <DropdownMenu.Label className="px-2.5 pb-1 pt-1.5 text-xs font-bold uppercase tracking-[0.08em] text-muted-foreground">
              Conversations
            </DropdownMenu.Label>
            {list.error && (
              <p role="alert" className="m-0 px-2.5 py-1.5 text-xs text-danger">
                {list.error}
              </p>
            )}
            {error && (
              <p role="alert" className="m-0 px-2.5 py-1.5 text-xs text-danger">
                {error}
              </p>
            )}
            {!list.data && !list.error && (
              <p role="status" className="m-0 px-2.5 py-2 text-sm text-muted-foreground">
                Loading…
              </p>
            )}
            {list.data && conversations.length === 0 && (
              <p className="m-0 px-2.5 py-2 text-sm text-muted-foreground">
                The first message starts the first conversation.
              </p>
            )}
            {conversations.map((conversation) => (
              <ConversationItem
                key={conversation.id}
                conversation={conversation}
                search={to({
                  conversation: conversation.id === activeId ? undefined : conversation.id,
                })}
                active={conversation.id === activeId}
                reading={conversation.id === shownId}
                used={list.data?.usage[conversation.id]}
                hydrated={hydrated}
              />
            ))}
            {list.data && total > conversations.length && (
              <DropdownMenu.Item
                className={MENU_ITEM}
                // Stays open: the older conversations come in above this item.
                onSelect={(event) => {
                  event.preventDefault()
                  if (!loadingOlder) void showOlder()
                }}
              >
                <History className="size-3.5" aria-hidden="true" />
                {loadingOlder ? 'Loading…' : 'Show older'}
                <span className="ml-auto text-xs text-muted-foreground">
                  {total - conversations.length} more
                </span>
              </DropdownMenu.Item>
            )}
            <DropdownMenu.Separator className="my-1.5 h-px bg-border" />
            <DropdownMenu.Item
              className={`${MENU_ITEM} font-semibold`}
              disabled={chat?.agentBusy ?? false}
              onSelect={() => void startNew()}
            >
              <Plus className="size-3.5" aria-hidden="true" />
              New conversation
              {chat?.agentBusy && (
                <span className="ml-auto text-xs font-normal">after this turn</span>
              )}
            </DropdownMenu.Item>
            {shown && (
              <DropdownMenu.Item className={MENU_ITEM} onSelect={() => setRenaming(shown)}>
                <Pencil className="size-3.5" aria-hidden="true" />
                Rename “{shown.title.length > 24 ? `${shown.title.slice(0, 24)}…` : shown.title}”
              </DropdownMenu.Item>
            )}
            <DropdownMenu.Item asChild className={MENU_ITEM}>
              <Link to="/usage" search={{ agent: agentId }}>
                <BarChart3 className="size-3.5" aria-hidden="true" />
                This Agent's usage
              </Link>
            </DropdownMenu.Item>
            {requestsShown && (
              <DropdownMenu.Item asChild className={MENU_ITEM}>
                <Link to="/" search={to({ section: 'requests' })}>
                  <ScanSearch className="size-3.5" aria-hidden="true" />
                  Requests to the model
                </Link>
              </DropdownMenu.Item>
            )}
            <DropdownMenu.Separator className="my-1.5 h-px bg-border" />
            {/* The rail at the right of a conversation, for this browser. */}
            <DropdownMenu.CheckboxItem
              className={MENU_ITEM}
              checked={timeline}
              onCheckedChange={setTimeline}
            >
              <GitCommitVertical className="size-3.5" aria-hidden="true" />
              <span className="flex-1">Timeline</span>
              <DropdownMenu.ItemIndicator>
                <Check className="size-4 text-sapphire" aria-hidden="true" />
              </DropdownMenu.ItemIndicator>
            </DropdownMenu.CheckboxItem>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
      {renaming && (
        <RenameConversation
          base={base}
          conversation={renaming}
          onClose={() => setRenaming(null)}
          onRenamed={() => list.reload()}
        />
      )}
    </>
  )
}

function RenameConversation({
  base,
  conversation,
  onClose,
  onRenamed,
}: {
  base: string
  conversation: Conversation
  onClose: () => void
  onRenamed: () => Promise<void>
}) {
  const [title, setTitle] = useState(conversation.title)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const unchanged = !title.trim() || title.trim() === conversation.title

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    if (unchanged) return
    setBusy(true)
    setError('')
    try {
      await api(`${base}/${encodeURIComponent(conversation.id)}`, {
        method: 'PATCH',
        body: { title: title.trim() },
      })
      await onRenamed()
      onClose()
    } catch (cause) {
      setError(errorMessage(cause))
      setBusy(false)
    }
  }

  return (
    <Dialog title="Rename the conversation" busy={busy} onClose={onClose} className="max-w-md">
      <form onSubmit={(event) => void submit(event)}>
        <label>
          Title
          <input
            autoFocus
            value={title}
            maxLength={200}
            onChange={(event) => setTitle(event.target.value)}
          />
        </label>
        {error && (
          <p role="alert" className="mt-3 text-sm text-danger">
            {error}
          </p>
        )}
        <div className="mt-4">
          <DialogActions>
            <Button variant="ghost" disabled={busy} onClick={onClose}>
              Cancel
            </Button>
            <Button variant="primary" type="submit" disabled={busy || unchanged}>
              {busy ? 'Renaming…' : 'Rename'}
            </Button>
          </DialogActions>
        </div>
      </form>
    </Dialog>
  )
}

/** One conversation in the menu, drawn again only when what it shows changes. */
const ConversationItem = memo(
  function ConversationItem({
    conversation,
    search,
    active,
    reading,
    used,
    hydrated,
  }: {
    conversation: Conversation
    search: WorkspaceSearch
    active: boolean
    reading: boolean
    used: ConversationListResponse['usage'][string] | undefined
    hydrated: boolean
  }) {
    return (
      <DropdownMenu.Item asChild className={MENU_ITEM}>
        <WorkspaceLink
          search={search}
          aria-current={reading ? 'true' : undefined}
          className={reading ? 'bg-accent/70 text-accent-foreground' : ''}
        >
          <span className="min-w-0 flex-1">
            <span className="block truncate font-medium">{conversation.title}</span>
            {used && (
              <span className="block truncate text-xs text-muted-foreground">
                {usageSummary(used)}
              </span>
            )}
          </span>
          {active ? (
            <span className="flex shrink-0 items-center gap-1 text-xs font-semibold text-success">
              <Check className="size-3" aria-hidden="true" />
              Active
            </span>
          ) : (
            hydrated && (
              <span className="shrink-0 text-xs text-muted-foreground">
                {shortTime(conversation.createdAt)}
              </span>
            )
          )}
        </WorkspaceLink>
      </DropdownMenu.Item>
    )
  },
  (a, b) =>
    a.active === b.active &&
    a.reading === b.reading &&
    a.hydrated === b.hydrated &&
    JSON.stringify([a.conversation, a.search, a.used]) ===
      JSON.stringify([b.conversation, b.search, b.used]),
)
