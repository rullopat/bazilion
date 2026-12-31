// The conversation with one Agent: the transcript, what waits for an answer, and the composer.
// The state lives in useChatSession; this file lays it out. The bar above it comes from the
// workspace, which knows about Teams, panels and other conversations.

import type {
  Attachment,
  CompactionMark,
  ContextUse,
  EarlierPart,
  ProviderMessage,
  SessionHeadResponse,
} from '@bazilion/api-types'
import { useNavigate } from '@tanstack/react-router'
import {
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { useActivityRefresh, useAgentState } from '../../lib/activity'
import { useFindInTranscript } from '../../lib/find-in-transcript'
import { NEW_CONVERSATION_EVENT } from '../../lib/shortcuts'
import {
  markArrived,
  placeKey,
  TAIL_MESSAGE,
  useFollowTheEnd,
  useTranscriptPlace,
} from '../../lib/transcript-scroll'
import { useWorkspaceOptional } from '../workspace/context'
import { AgentQuestions } from './AgentQuestions'
import { Composer, encodeFiles, MAX_ATTACHMENTS } from './Composer'
import { FollowUps } from './FollowUps'
import { useEarlierParts } from './parts'
import { Timeline } from './Timeline'
import { ToTheEnd, type ToTheEndHandle } from './ToTheEnd'
import { EarlierParts, TranscriptBlocks, useMarkdownReady } from './Transcript'
import { type Draft, useChatSession } from './useChatSession'

/** What the bar above the conversation can do to it. */
export interface ChatControls {
  /** A turn runs, started here or elsewhere. */
  agentBusy: boolean
  /** Load the selected conversation again, e.g. after switching to another one. */
  reload: () => Promise<void>
  /** `/new` asks for the list of conversations. */
  conversationsOpen: boolean
  setConversationsOpen: (open: boolean) => void
}

export interface ChatPaneProps {
  agentId: string
  agentName: string
  /** The conversation, or its latest part when `initialEarlier` tells of parts before it. */
  initialMessages: ProviderMessage[]
  /** The parts of a compacted conversation before `initialMessages`: read when asked for. */
  initialEarlier?: EarlierPart[]
  /** Where compactions summarized the conversation. */
  initialCompactions?: CompactionMark[]
  initialContext?: ContextUse | null
  /** SSR snapshot of the conversation file; what moved since is loaded when the page opens. */
  initialSessionHead?: SessionHeadResponse
  /** The bar above the conversation; the Agent's name alone without it. */
  header?: (chat: ChatControls) => ReactNode
  /** Open another conversation of this Agent to read (a queued follow-up's). */
  onViewConversation?: (conversationId: string) => void
  /** The conversation on screen changed: the first turn made one, or another was loaded. */
  onConversationChange?: (conversationId: string | null) => void
}

/** Unsent text per Agent, kept for the tab: across other Agents and a reload. */
const drafts = {
  key: (agentId: string) => `bz_draft:${agentId}`,
  /** Kept for the tab, so a reload (after an upgrade, say) does not lose it. */
  get(agentId: string): string | undefined {
    try {
      return window.sessionStorage.getItem(this.key(agentId)) ?? undefined
    } catch {
      return undefined
    }
  },
  set(agentId: string, text: string) {
    try {
      window.sessionStorage.setItem(this.key(agentId), text)
    } catch {
      // Storage refused (private mode, full): the draft lasts as long as the field.
    }
  },
  delete(agentId: string) {
    try {
      window.sessionStorage.removeItem(this.key(agentId))
    } catch {}
  },
}

export const CHAT_FRAME =
  'relative flex h-full flex-col overflow-hidden rounded-lg border border-frost bg-snow shadow-baziu-sm lg:rounded-none lg:border-0 lg:shadow-none'

/** One pane per Agent: switching Agents starts a fresh one. */
export function ChatPane(props: ChatPaneProps) {
  return <AgentChat key={props.agentId} {...props} />
}

function AgentChat({
  agentId,
  agentName,
  initialMessages,
  initialEarlier,
  initialCompactions,
  initialContext,
  initialSessionHead,
  header,
  onViewConversation,
  onConversationChange,
}: ChatPaneProps) {
  const markdownReady = useMarkdownReady()
  // This Agent's state alone: another Agent at work draws nothing here.
  const agentState = useAgentState(agentId)
  const refreshActivity = useActivityRefresh()
  const [conversationsOpen, setConversationsOpen] = useState(false)
  const chat = useChatSession({
    agentId,
    agentName,
    initialMessages,
    ...(initialEarlier ? { initialEarlier } : {}),
    ...(initialCompactions ? { initialCompactions } : {}),
    ...(initialContext !== undefined ? { initialContext } : {}),
    initialSessionHead,
    // As the conversation menu's own New conversation does, and with its checks.
    onNewConversation: () =>
      window.dispatchEvent(new CustomEvent(NEW_CONVERSATION_EVENT, { detail: { agentId } })),
    onConversation: onConversationChange,
  })
  // What was typed and not sent waits here while another Agent is open (for this page only).
  const [input, setInputState] = useState('')
  // Read after the first paint: the server renders the field empty, so the page matches it.
  useEffect(() => {
    const kept = drafts.get(agentId)
    if (kept) setInputState((current) => current || kept)
  }, [agentId])
  // Editing the last message borrows the composer; cancelling gives back what was in it. While
  // editing, the draft kept for this Agent is what was there before, never the edited message.
  const beforeEdit = useRef('')
  const editingRef = useRef(false)
  // An edit can also end on its own (another turn began): the composer is no longer borrowed.
  useEffect(() => {
    if (!chat.editing) editingRef.current = false
  }, [chat.editing])
  const setInput = (next: string | ((current: string) => string)) =>
    setInputState((current) => {
      const value = typeof next === 'function' ? next(current) : next
      const kept = editingRef.current ? beforeEdit.current : value
      if (kept) drafts.set(agentId, kept)
      else drafts.delete(agentId)
      return value
    })
  const [attachments, setAttachments] = useState<Attachment[]>([])
  const [dragging, setDragging] = useState(false)
  const inputRef = useRef<HTMLTextAreaElement | null>(null)
  const logRef = useRef<HTMLDivElement | null>(null)
  const nearBottomRef = useRef(true)

  // The parts of a compacted conversation before the one it opened with, shown when asked for,
  // and all of them for a search: it counts over the whole conversation.
  const workspace = useWorkspaceOptional()
  const finding = Boolean(workspace?.search.find)
  const latest = useRef({ chat, onViewConversation })
  latest.current = { chat, onViewConversation }
  const reload = useCallback(() => latest.current.chat.refreshHistory(), [])
  const conversationId = chat.conversationId()
  const earlier = useEarlierParts(
    conversationId
      ? `/api/agents/${encodeURIComponent(agentId)}/conversations/${encodeURIComponent(conversationId)}`
      : null,
    chat.earlier,
    reload,
    finding,
  )
  const { show: showPart } = earlier
  const showEarlier = useCallback(
    (part: EarlierPart) => {
      // They read from that line down: the end is not followed while they do.
      nearBottomRef.current = false
      void showPart(part)
    },
    [showPart],
  )

  // Opened from a search: go to the message found, once the earlier parts are shown, and stop
  // following the end.
  const navigate = useNavigate()
  useFindInTranscript(
    logRef,
    workspace?.search.find,
    workspace?.search.match,
    () => {
      nearBottomRef.current = false
      if (workspace)
        void navigate({
          to: '/',
          search: workspace.to({ find: undefined, match: undefined }),
          replace: true,
        })
    },
    earlier.whole,
  )

  // Back at this Agent: where the reader was. Before the effect below, so it does not jump to the end.
  useTranscriptPlace(logRef, () => placeKey(agentId, chat.conversationId()), {
    ready: true,
    skip: finding,
    onRestored: () => {
      nearBottomRef.current = false
    },
  })

  // Follow new output while the reader is at the end; leave them alone once they go up.
  const { moved: transcriptMoved, join: joinTheEnd } = useFollowTheEnd(logRef, nearBottomRef)

  // What another source added is marked for a moment. A reader who had scrolled up stays where
  // they are, with a way down to it (ToTheEnd), which hears how many messages there are. Those
  // are the messages of the part the conversation opened with: an earlier part that is shown
  // adds none below.
  const toTheEnd = useRef<ToTheEndHandle>(null)
  const messageCount = useRef(-1)
  const arrivalSeen = useRef(chat.arrival)
  // biome-ignore lint/correctness/useExhaustiveDependencies: counted when the messages change, not at every key typed.
  useLayoutEffect(() => {
    const log = logRef.current
    if (!log) return
    const messages = log.querySelectorAll<HTMLElement>(TAIL_MESSAGE)
    if (chat.arrival !== arrivalSeen.current && messageCount.current >= 0) {
      const fresh = Array.from(messages).slice(messageCount.current)
      markArrived(fresh)
    }
    arrivalSeen.current = chat.arrival
    messageCount.current = messages.length
    toTheEnd.current?.counted(messages.length)
  }, [chat.entries, chat.notes, chat.arrival])

  async function addFiles(files: FileList | File[]) {
    // Encoding takes a while for a large file; a removal, another add or a send may happen
    // meanwhile, so the new files join the list as it is once they are ready.
    const added = await encodeFiles(files)
    setAttachments((current) => [...current, ...added].slice(0, MAX_ATTACHMENTS))
  }

  async function submit() {
    const draft: Draft = { text: input, attachments }
    if (!draft.text.trim() && draft.attachments.length === 0) return
    // What you send goes to the end, and you with it: it is not a message that came in below.
    joinTheEnd()
    // An edit sent gives the composer back what was typed before it.
    const earlier = editingRef.current ? beforeEdit.current : ''
    editingRef.current = false
    beforeEdit.current = ''
    setInput(earlier)
    setAttachments([])
    const restore = await chat.send(draft)
    refreshActivity()
    if (restore) {
      setInput((current) => (current && current !== earlier ? current : restore.text))
      setAttachments((current) => (current.length > 0 ? current : restore.attachments))
    }
  }

  /** What is typed waits for the turn to end, when its writer would rather not tell it now. */
  async function queue() {
    const draft: Draft = { text: input, attachments }
    if (!draft.text.trim() && draft.attachments.length === 0) return
    setInput('')
    setAttachments([])
    const restore = await chat.enqueue(draft)
    refreshActivity()
    if (restore) {
      setInput((current) => current || restore.text)
      setAttachments((current) => (current.length > 0 ? current : restore.attachments))
    }
  }

  function edit() {
    const text = chat.startEdit()
    if (text === null) return
    beforeEdit.current = input
    editingRef.current = true
    setInput(text)
    inputRef.current?.focus()
  }

  // The transcript is drawn again only when it changes, not for each key typed in the composer:
  // a long conversation takes longer to draw than a key may take to show.
  const editRef = useRef(edit)
  editRef.current = edit
  const onEdit = useCallback(() => editRef.current(), [])
  const transcript = useMemo(
    () => (
      <TranscriptBlocks
        entries={chat.entries}
        notes={chat.notes}
        markdownReady={markdownReady}
        editableEntry={chat.editableEntry}
        replacedFrom={chat.replacedFrom}
        onEdit={onEdit}
        approvals={chat.approvals}
        // Also a turn this tab does not stream (a follow-up, Telegram): its steps arrive as saved.
        working={chat.agentBusy}
      />
    ),
    [
      chat.entries,
      chat.notes,
      markdownReady,
      chat.editableEntry,
      chat.replacedFrom,
      chat.approvals,
      chat.agentBusy,
      onEdit,
    ],
  )

  // What the parts around the transcript are given stays the same while a key is typed: the bar,
  // the follow-ups and the questions are drawn again only when what they show changes.
  const refreshQueue = useCallback(() => void latest.current.chat.refreshQueue(), [])
  const viewConversation = useCallback((id: string) => latest.current.onViewConversation?.(id), [])
  const bar = useMemo(
    () =>
      header?.({
        // A summary made ahead of time holds nothing back: a new conversation takes its place.
        agentBusy: chat.agentBusy && !chat.summarizing,
        reload,
        conversationsOpen,
        setConversationsOpen,
      }),
    [header, chat.agentBusy, chat.summarizing, reload, conversationsOpen],
  )

  const empty =
    !chat.historyUnavailable &&
    chat.entries.length === 0 &&
    chat.notes.length === 0 &&
    chat.earlier.length === 0
  const timeline = workspace?.timeline ?? true
  // A turn this tab does not stream (a follow-up, Telegram, a schedule) still shows as work.
  const elsewhere = chat.agentBusy && !chat.turnBusy
  const state = agentState
  const working = state?.kind === 'working' ? state.text.replace(/^Working:?\s*/, '') : ''
  // A turn blocked on a question or a command to approve is not working: it waits for you.
  const waiting = state?.kind === 'needs'

  return (
    <section
      aria-label={`Chat with ${agentName}`}
      className={CHAT_FRAME}
      onDragOver={(event) => {
        if (!Array.from(event.dataTransfer.types).includes('Files')) return
        event.preventDefault()
        setDragging(true)
      }}
      onDragLeave={(event) => {
        // Only when the pointer leaves the pane itself, not a child.
        if (event.currentTarget === event.target) setDragging(false)
      }}
      onDrop={(event) => {
        if (event.dataTransfer.files.length === 0) return
        event.preventDefault()
        setDragging(false)
        void addFiles(event.dataTransfer.files)
      }}
    >
      {dragging && (
        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-md border-2 border-dashed border-sapphire bg-sapphire-glow/80 text-[0.95em] font-medium text-sapphire-deep">
          drop images or files to attach
        </div>
      )}
      {header ? (
        bar
      ) : (
        <div className="border-b border-frost px-4 py-2.5">
          <h1 className="m-0 truncate font-display text-xl text-charcoal">{agentName}</h1>
        </div>
      )}
      {chat.historyUnavailable && (
        <p role="alert" className="mx-5 mt-2 text-sm">
          This conversation's history is unavailable. Start a new conversation from the list above;
          earlier conversations and their files stay listed.
        </p>
      )}
      <div className="flex min-h-0 flex-1">
        <div
          ref={logRef}
          onScroll={transcriptMoved}
          role="log"
          aria-label={`Conversation with ${agentName}`}
          // The viewer steps through the files the conversation shows (BAZ-139).
          data-viewer-group=""
          aria-live="polite"
          aria-relevant="additions"
          aria-busy={chat.turnBusy}
          // The timeline stands in the margin at the right, where there is one, and is the scroll
          // bar there: the browser's own is not drawn beside it. Positioned, so that what is placed
          // inside it (a message's hidden "Agent") stays inside it: placed by the frame around it,
          // it would hang below the frame, which would then scroll when anything is brought into
          // view, and stay so.
          className={`relative min-h-0 min-w-0 flex-1 overflow-y-auto px-5 py-3 ${timeline ? 'sm:scrollbar-none sm:pr-2' : ''}`}
        >
          <div className="mx-auto max-w-[50rem]">
            {empty && (
              <p className="py-12 text-center italic text-mocha-light">
                Say what you need. {agentName} keeps this conversation between turns.
              </p>
            )}
            {chat.earlier.length > 0 && (
              <EarlierParts
                parts={chat.earlier}
                shown={earlier.shown}
                start={chat.start}
                compactions={chat.compactions}
                onShow={showEarlier}
                onHide={earlier.hide}
              />
            )}
            {/* The part the conversation opened with, and where it starts in it. */}
            <div data-tail={chat.start}>{transcript}</div>
            {(chat.thinking || elsewhere) && (
              <div
                role="status"
                className={`flex items-center gap-2 px-1 py-1.5 text-[0.85em] ${waiting ? 'text-warning' : 'text-success'}`}
              >
                <span
                  className={`size-[7px] rounded-full ${waiting ? 'bg-warning' : 'animate-pulse bg-success'}`}
                  aria-hidden="true"
                />
                <span>
                  {waiting
                    ? `${agentName} is waiting for you`
                    : `${agentName} is working${working ? `: ${working}` : ''}`}
                </span>
              </div>
            )}
          </div>
        </div>
        {timeline && <Timeline log={logRef} following={nearBottomRef} />}
      </div>
      <ToTheEnd ref={toTheEnd} log={logRef} atEnd={nearBottomRef} join={joinTheEnd} />
      <p className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {chat.turnBusy ? `${agentName} is responding.` : 'Conversation ready.'}
      </p>

      <FollowUps
        agentId={agentId}
        queue={chat.queue}
        onChanged={refreshQueue}
        onViewConversation={viewConversation}
        conversationId={conversationId}
      />
      <AgentQuestions agentId={agentId} agentName={agentName} refreshKey={chat.questionsKey} />
      <Composer
        agentName={agentName}
        agentId={agentId}
        value={input}
        onChange={setInput}
        onSubmit={() => void submit()}
        attachments={attachments}
        onAddFiles={(files) => void addFiles(files)}
        onRemoveAttachment={(index) =>
          setAttachments((current) => current.filter((_, i) => i !== index))
        }
        editing={chat.editing}
        onCancelEdit={() => {
          chat.cancelEdit()
          editingRef.current = false
          setInput(beforeEdit.current)
          beforeEdit.current = ''
        }}
        agentBusy={chat.agentBusy}
        tellable={chat.tellable && !chat.editing}
        onQueue={() => void queue()}
        onStop={() => void chat.stop()}
        inputRef={inputRef}
        dictation={workspace?.speech.transcription ?? false}
        context={chat.context}
      />
    </section>
  )
}
