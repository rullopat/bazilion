// The bar above a conversation: who it is with, in which Team, on which model, which of the
// Agent's conversations it is, and the switch for the side panel.

import {
  type ContextUse,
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
  MessageSquare,
  PanelRight,
  Pencil,
  Plus,
} from 'lucide-react'
import { DropdownMenu } from 'radix-ui'
import { useEffect, useRef, useState } from 'react'
import { shortTime, useActivity } from '../../lib/activity'
import { api, errorMessage } from '../../lib/api'
import { formatContext } from '../../lib/model-facts'
import { NEW_CONVERSATION_EVENT } from '../../lib/shortcuts'
import { useHydrated, useResource } from '../../lib/use-resource'
import { cn } from '../../lib/utils'
import type { PanelTab } from '../../lib/workspace'
import { AgentAvatar } from '../AgentAvatar'
import { Button } from '../Button'
import type { ChatControls } from '../chat/ChatPane'
import { Dialog, DialogActions } from '../Dialog'
import { useMenuFocus } from '../menu-focus'
import { useWorkspace } from './context'

// A chip gives way to a long name with an ellipsis, never pushing the controls out of the bar.
const CHIP =
  'inline-flex h-[26px] min-w-0 max-w-[11rem] shrink items-center gap-1 rounded-full border border-border bg-muted px-2.5 text-xs font-semibold text-mocha hover:border-sapphire-light hover:text-sapphire'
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
    // One line from a tablet up: the conversation's title gives way before anything wraps.
    <div className="@container flex flex-wrap items-center gap-x-2.5 gap-y-2 border-b border-frost px-3 py-2.5 sm:flex-nowrap sm:px-4">
      <Link
        to="/"
        search={{}}
        aria-label="Back to the list of agents"
        className="flex size-8 shrink-0 items-center justify-center rounded-[10px] border border-border text-mocha lg:hidden"
      >
        <ArrowLeft className="size-4" aria-hidden="true" />
      </Link>
      <AgentAvatar identity={agent.agent.identity} size={32} />
      {/* The Agent's name gives way last: the conversation's title shortens first, then a long
          Team or model name; the menu and the panel button always stay in the bar. */}
      <h1
        title={agent.agent.name}
        className="m-0 min-w-0 max-w-[14rem] shrink-0 truncate font-display text-xl leading-tight text-charcoal"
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
        className={cn(CHIP, agent.team.name.length <= 16 && 'shrink-0')}
      >
        <span className="min-w-0 truncate">{agent.team.name}</span>
      </Link>
      <Link
        to="/"
        search={to({ panel: 'agent', section: undefined })}
        title={`Model: ${agent.model}`}
        className={cn(
          CHIP,
          'hidden min-w-[4.5rem] shrink-[4] font-mono font-normal sm:inline-flex',
        )}
      >
        <span className="min-w-0 truncate">{shortModel(agent.model)}</span>
        <ChevronDown className="size-[11px] shrink-0" aria-hidden="true" />
      </Link>
      {chat && <WindowMeter context={chat.context} />}
      <div className="ml-auto flex min-w-[7.75rem] shrink-[20] items-center justify-end gap-1.5">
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

/** Tokens as a short figure: 812, 41K, 1.2M. */
function tokenFigure(tokens: number): string {
  return tokens < 1_000 ? String(tokens) : (formatContext(tokens) ?? String(tokens))
}

/**
 * How full the model's window is with this conversation: what the model read for its last reply.
 * Unknown after a compaction until the next reply; nothing when the model's window is unknown too.
 */
function WindowMeter({ context }: { context: ContextUse | null }) {
  if (!context) return null
  const { tokens, window } = context
  if (tokens === null && window === null) return null
  const share = tokens !== null && window ? Math.min(1, tokens / window) : null
  const label =
    tokens === null
      ? `${tokenFigure(window ?? 0)} window`
      : window
        ? `${tokenFigure(tokens)} / ${tokenFigure(window)}`
        : tokenFigure(tokens)
  const title =
    share === null
      ? 'The size of this conversation shows after the next reply. Near the end of the window, older messages are summarized to make room.'
      : `This conversation fills ${Math.round(share * 100)}% of the model's window. Near the end, older messages are summarized to make room.`
  return (
    <span
      title={title}
      // Only in a bar with room for it, and it gives way: the menu and the panel button always
      // stay in the bar.
      className="hidden h-[26px] min-w-0 shrink-[2] items-center gap-1.5 rounded-full border border-border bg-muted px-2.5 text-xs text-mocha @min-[36rem]:inline-flex"
      {...(share === null
        ? {}
        : {
            role: 'meter',
            'aria-label': 'Conversation size',
            'aria-valuemin': 0,
            'aria-valuemax': 100,
            'aria-valuenow': Math.round(share * 100),
            'aria-valuetext': `${label} tokens`,
          })}
    >
      {share !== null && (
        <span
          className="h-1.5 w-8 shrink-0 overflow-hidden rounded-full bg-frost"
          aria-hidden="true"
        >
          <span
            className={`block h-full rounded-full ${share >= 0.8 ? 'bg-warning' : 'bg-sapphire'}`}
            style={{ width: `${Math.max(4, share * 100)}%` }}
          />
        </span>
      )}
      <span className="min-w-0 truncate font-mono">{label}</span>
    </span>
  )
}

/** The Agent's conversations: read an earlier one, continue it, start a new one, rename. */
function ConversationMenu({ agentId, chat }: { agentId: string; chat?: ChatControls }) {
  const focus = useMenuFocus()
  const { search, to } = useWorkspace()
  const { turnsEnded } = useActivity()
  const router = useRouter()
  const hydrated = useHydrated()
  const base = `/api/agents/${encodeURIComponent(agentId)}/conversations`
  const [ownOpen, setOwnOpen] = useState(false)
  const [renaming, setRenaming] = useState<Conversation | null>(null)
  const [error, setError] = useState('')
  // A finished turn may have named the conversation after its first message.
  const list = useResource(
    (signal) => api<ConversationListResponse>(`${base}?limit=20`, { signal }),
    [base],
    { refreshOn: turnsEnded },
  )
  const open = chat ? chat.conversationsOpen : ownOpen
  const setOpen = chat ? chat.setConversationsOpen : setOwnOpen
  const conversations = list.data?.conversations ?? []
  const activeId = list.data?.selectedId ?? null
  const shownId = search.conversation ?? activeId
  const shown = conversations.find((conversation) => conversation.id === shownId)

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
            {conversations.map((conversation) => {
              const active = conversation.id === activeId
              const reading = conversation.id === shownId
              const used = list.data?.usage[conversation.id]
              return (
                <DropdownMenu.Item key={conversation.id} asChild className={MENU_ITEM}>
                  <Link
                    to="/"
                    search={to({ conversation: active ? undefined : conversation.id })}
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
                  </Link>
                </DropdownMenu.Item>
              )
            })}
            {list.data && list.data.total > conversations.length && (
              <p className="m-0 px-2.5 py-1.5 text-xs text-muted-foreground">
                The newest {conversations.length} of {list.data.total}.{' '}
                <code>bazilion conversation list</code> shows them all.
              </p>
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
