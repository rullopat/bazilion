// One Agent's chat: the persisted history, the streaming turn, follow-ups, shell approvals and
// slash commands. The pane remounts per Agent, so the Agent never changes under this hook.
// Keeping level with the daemon is useSessionSync's; shell approvals are useCommandApprovals'.
// A turn started elsewhere (another page, a terminal, Telegram, a schedule) is joined while it
// runs (BAZ-160), and what is sent while the Agent works is told to it at once (BAZ-159).

import type {
  Attachment,
  ChatFrame,
  CompactionMark,
  ContextUse,
  EarlierPart,
  ProviderMessage,
  RunningTurn,
  SessionHeadResponse,
  TellResponse,
  TurnFrame,
} from '@bazilion/api-types'
import { useEffect, useMemo, useRef, useState } from 'react'
import { ApiError, api, apiFetch, errorMessage } from '../../lib/api'
import {
  applyEvent,
  cancelPendingApprovals,
  draftEntry,
  interactiveChatRequest,
  keepUnchanged,
  projectMessages,
  type RenderEntry,
  readFrames,
  waitsForModel,
} from './entries'
import { countOf, fits, type Held, lastOf, opened, taken } from './parts'
import { parseSlashCommand, runSlashCommand } from './slash-commands'
import type { TranscriptNote } from './Transcript'
import { useCommandApprovals } from './useCommandApprovals'
import { useSessionSync } from './useSessionSync'

export interface Draft {
  text: string
  attachments: Attachment[]
}

/** Slash-command output, shown after the entry that was last when it was produced. */
export type SystemNote = TranscriptNote

export function useChatSession({
  agentId,
  agentName,
  initialMessages,
  initialEarlier,
  initialCompactions = [],
  initialContext = null,
  initialSessionHead,
  onNewConversation,
  onConversation,
}: {
  agentId: string
  agentName: string
  /** The conversation, or its latest part when `initialEarlier` tells of parts before it. */
  initialMessages: ProviderMessage[]
  /** The parts of a compacted conversation before `initialMessages`, which were not sent. */
  initialEarlier?: EarlierPart[]
  /** Where compactions summarized the conversation; dividers in the transcript. */
  initialCompactions?: CompactionMark[]
  initialContext?: ContextUse | null
  /** The SSR head of the conversation file; the stale poll compares against it. */
  initialSessionHead?: SessionHeadResponse
  /** `/new`: start a new conversation, as the conversation menu does. */
  onNewConversation: () => void
  /** The conversation on screen changed: the first turn made one, or another was loaded. */
  onConversation?: (conversationId: string | null) => void
}) {
  const base = `/api/agents/${encodeURIComponent(agentId)}`
  // What the page holds of the conversation: its messages from `start` on.
  const [held, setHeld] = useState(() =>
    opened({ messages: initialMessages, ...(initialEarlier ? { earlier: initialEarlier } : {}) }),
  )
  const { messages } = held
  // What is held, for what is asked of the daemon between renders.
  const heldRef = useRef(held)
  heldRef.current = held
  const [compactions, setCompactions] = useState(initialCompactions)
  const [context, setContext] = useState(initialContext)
  const [live, setLive] = useState<RenderEntry[]>([])
  const [notes, setNotes] = useState<SystemNote[]>([])
  const [thinking, setThinking] = useState(false)
  const [streaming, setStreaming] = useState(false)
  // The conversation is being summarized at this tab's asking: no turn runs, though it is busy.
  const [compacting, setCompacting] = useState(false)
  const [editing, setEditing] = useState(false)
  const [questionsKey, setQuestionsKey] = useState(0)
  // Counts the loads that brought what another source added, so the pane can mark it.
  const [arrival, setArrival] = useState(0)

  const abortRef = useRef<AbortController | null>(null)
  // The message this tab sent stands in the turn already (`draftEntry`): the turn telling of
  // its own first message adds nothing.
  const ownMessageRef = useRef(false)
  const noteIdRef = useRef(0)
  // Notes are about the conversation they were made in: another one on screen starts without them.
  const conversationRef = useRef(initialSessionHead?.conversationId ?? null)
  const entryCountRef = useRef(0)
  const streamingRef = useRef(false)
  streamingRef.current = streaming

  function pushNote(content: string) {
    const note = { id: noteIdRef.current++, content, afterIndex: entryCountRef.current }
    setNotes((current) => [...current, note])
  }

  /** What the page holds from now on. */
  function hold(next: Held) {
    // A note stands after an entry of the part on the page: once that is another part (older
    // messages were summarized), the place it was made at is no longer here.
    if (next.start !== heldRef.current.start) setNotes([])
    heldRef.current = next
    setHeld(next)
  }

  // Abort the chat request when the pane goes away (another Agent, another page).
  useEffect(() => () => abortRef.current?.abort(), [])

  const sync = useSessionSync({
    agentId,
    base,
    initialSessionHead,
    onConversation: (conversationId) => {
      if (conversationRef.current !== null && conversationId !== conversationRef.current) {
        setNotes([])
      }
      conversationRef.current = conversationId
      onConversation?.(conversationId)
    },
    streamingRef,
    hold: editing,
    pushNote,
    onScreen: () => lastOf(heldRef.current),
    onHistory: (saved, arrived) => {
      // Only what came after the messages on screen, when the daemon says so: joined to them.
      const all = taken(heldRef.current, saved)
      // A note made before the next render (what /compact did) goes after what was just loaded.
      entryCountRef.current = projectMessages(
        all.messages,
        saved.compactions ?? [],
        all.start,
      ).length
      hold(all)
      setCompactions(saved.compactions ?? [])
      setContext(saved.context ?? null)
      // A turn from elsewhere still waiting on a command keeps its card.
      setLive((entries) => {
        const kept = entries.filter(
          (entry) => entry.type === 'command_approval' && entry.approval.status === 'pending',
        )
        // Nothing went: the same list, and nothing to draw again.
        return kept.length === entries.length ? entries : kept
      })
      setEditing(false)
      if (arrived) setArrival((count) => count + 1)
    },
  })
  const {
    recoveredTurn,
    setRecoveredTurn,
    approvalTurnRef,
    approvalBusy,
    approvalErrors,
    decide,
    resetApprovals,
  } = useCommandApprovals({ agentId, setLive, streamingRef })

  const turnBusy = streaming || recoveredTurn
  // A recovered turn (one this tab lost the stream of) ends elsewhere: the queue says no turn runs.
  useEffect(() => {
    if (recoveredTurn && !streaming && sync.queue && !sync.queue.turnActive) setRecoveredTurn(false)
  }, [recoveredTurn, streaming, sync.queue, setRecoveredTurn])
  // A turn from elsewhere (a follow-up, Telegram, a schedule) can be stopped from here too.
  const agentBusy = turnBusy || Boolean(sync.queue?.turnActive)
  // What it is busy with is no turn: its conversation is summarized ahead of time. A message
  // waits behind that as behind a turn; a change to the conversation takes its place.
  const summarizing = !turnBusy && Boolean(sync.queue?.summarizing)
  // What is sent while the Agent works is told to its turn when that is the conversation on
  // screen's: this tab holds its stream, or the daemon names it. A page that shows no
  // conversation shows no turn's: one of a conversation nobody selected is not this page's.
  const elsewhere = sync.queue?.turn
  const shownConversation = sync.conversationId
  const tellable =
    (streaming && !compacting) ||
    (agentBusy &&
      elsewhere !== undefined &&
      shownConversation !== null &&
      elsewhere.conversationId === shownConversation)

  function lastUserMessage(): number {
    return messages.findLastIndex((message) => message.role === 'user')
  }

  function handleFrame(frame: ChatFrame) {
    if (frame.kind === 'fatal') {
      approvalTurnRef.current = false
      setLive((entries) => [
        ...cancelPendingApprovals(entries),
        { type: 'error', content: `[fatal] ${frame.error}` },
      ])
      setRecoveredTurn(false)
      return
    }
    if (frame.kind === 'done') {
      approvalTurnRef.current = false
      // Only what followed the messages on screen, when the daemon says so: joined to them.
      hold(taken(heldRef.current, frame))
      if (frame.compactions) setCompactions(frame.compactions)
      if (frame.context) setContext(frame.context)
      setLive([])
      setRecoveredTurn(false)
      resetApprovals()
      return
    }
    const event = frame.event
    if (event.type === 'command_approval') {
      // Never offer controls for another Agent's command.
      if (event.approval.agentId !== agentId) return
      approvalTurnRef.current = true
      setThinking(event.approval.status !== 'pending' && event.approval.status !== 'cancelled')
    } else if (event.type === 'agent_question') {
      setQuestionsKey((key) => key + 1)
    } else if (
      event.type === 'assistant_delta' ||
      event.type === 'assistant_message' ||
      event.type === 'tool_call'
    ) {
      setThinking(false)
    } else if (event.type === 'tool_result' || event.type === 'tool_error') {
      setThinking(true)
    } else if (event.type === 'model') {
      // What the model is at is said under the conversation (BAZ-164), except while its reply is
      // written there: a call it writes after a few words shows nowhere until it is whole.
      setThinking(event.step.at !== 'writing')
    } else if (event.type === 'user_message' && !event.told) {
      if (ownMessageRef.current) {
        ownMessageRef.current = false
        return
      }
      // The message of a turn started elsewhere: marked for a moment, as what another source
      // adds to the conversation is.
      setArrival((count) => count + 1)
    }
    setLive((entries) => applyEvent(entries, event))
  }

  /**
   * Join a turn that runs without this tab: what it saved since the messages on screen, what is
   * on its way, then each of its frames, as the page that started it has them.
   */
  async function follow(turn: RunningTurn) {
    const abort = new AbortController()
    abortRef.current = abort
    // At once: the conversation is not loaded again under the turn from here on.
    streamingRef.current = true
    setStreaming(true)
    ownMessageRef.current = false
    let finished = false
    let joined = false
    try {
      const known = lastOf(heldRef.current)
      const after = known.count > 0 ? `&after=${known.count}&at=${known.at ?? ''}` : ''
      const response = await apiFetch(
        `${base}/turn?conversation=${encodeURIComponent(turn.conversationId)}${after}`,
        { signal: abort.signal },
      )
      // 204: it ended meanwhile, and the conversation says how.
      if (response.status === 200 && response.body) {
        for await (const frame of readFrames<TurnFrame>(response.body)) {
          if (frame.kind !== 'joined') {
            if (frame.kind !== 'event') finished = true
            handleFrame(frame)
            continue
          }
          joined = true
          hold(taken(heldRef.current, frame))
          // What it saved before this tab joined (the message it answers, as a rule) is marked
          // for a moment, as what another source adds is.
          if (frame.messages.length > 0) setArrival((count) => count + 1)
          setCompactions(frame.compactions ?? [])
          if (frame.context) setContext(frame.context)
          // A command of the turn that waits for an answer keeps its card.
          setLive((entries) =>
            frame.live.reduce(
              applyEvent,
              entries.filter(
                (entry) => entry.type === 'command_approval' && entry.approval.status === 'pending',
              ),
            ),
          )
          setThinking(waitsForModel(frame.live))
          setQuestionsKey((key) => key + 1)
        }
      }
    } catch {
      // The connection went: the queue says whether the turn still runs, and it is joined again.
    } finally {
      if (abortRef.current === abort) {
        setThinking(false)
        streamingRef.current = false
        setStreaming(false)
        abortRef.current = null
        if (!abort.signal.aborted) {
          // Not seen to its end: what it saved meanwhile is in the conversation.
          if (!finished) {
            if (joined)
              setLive((entries) => entries.filter((entry) => entry.type === 'command_approval'))
            await sync.refreshHistory(joined)
          } else await sync.refreshKnownHead()
          void sync.refreshQueue()
          setQuestionsKey((key) => key + 1)
        }
      }
    }
  }

  // A turn runs in the conversation on screen and this tab holds no stream of it: joined. The
  // queue is read again whenever the Agent starts or stops working, and after a stream that
  // broke, which is what asks again here.
  const runningElsewhere = sync.queue?.turn
  const followRef = useRef(follow)
  followRef.current = follow
  // biome-ignore lint/correctness/useExhaustiveDependencies: `sync.queue` and the conversation on screen are what ask; the rest is read from refs.
  useEffect(() => {
    if (!runningElsewhere || streamingRef.current || editing) return
    // A page that shows no conversation, or another one, has no turn of this one to show.
    if (runningElsewhere.conversationId !== sync.knownConversationId()) return
    void followRef.current(runningElsewhere)
  }, [sync.queue, editing, sync.conversationId])

  /**
   * Send a message (a slash command, a follow-up while the Agent is busy, or a new turn). Returns
   * the draft to give back to the composer when it was not accepted.
   */
  async function send(draft: Draft): Promise<Draft | null> {
    const slash = parseSlashCommand(draft.text)
    const ran =
      slash &&
      (await runSlashCommand(slash.command, slash.rest, {
        base,
        agentName,
        messageCount: countOf(held),
        pushNote,
        onNewConversation,
        setCompacting: (compacting) => {
          if (compacting) setEditing(false)
          // At once: the conversation is loaded again before the next render would say so.
          streamingRef.current = compacting
          setCompacting(compacting)
          setStreaming(compacting)
          setThinking(compacting)
        },
        reload: () => sync.refreshHistory(),
      }))
    if (ran) {
      // Commands are text-only: attachments stay in the composer, with what /new keeps there.
      return ran.keep || draft.attachments.length > 0
        ? { text: ran.keep, attachments: draft.attachments }
        : null
    }
    if (agentBusy && !(editing && summarizing)) {
      if (editing) {
        pushNote('Wait for the current turn to finish before replacing the last message.')
        return draft
      }
      // The turn on screen is told at once; a turn of another conversation is not this
      // message's, which waits for it to end.
      return tellable ? tell(draft) : sync.enqueue(draft)
    }
    if (editing && sync.behind) {
      // Messages came while the edit was open: replacing the last turn now would cut them off.
      // The edit ends, they show, and the text stays in the field to send or edit again.
      setEditing(false)
      pushNote(
        'New messages came in while you were editing, so nothing was replaced. They are shown now; your text is back in the field.',
      )
      return draft
    }
    if (editing) {
      // The messages kept: those before the last one of the reader's, counted over the
      // conversation, as the daemon counts them.
      const kept = lastUserMessage()
      const keepCount = heldRef.current.start + kept
      try {
        await api(`${base}/chat/truncate`, {
          body: { keepCount, conversationId: sync.knownConversationId() ?? undefined },
        })
      } catch (error) {
        pushNote(`Could not replace the last turn: ${errorMessage(error)}`)
        return draft
      }
      hold({ ...heldRef.current, messages: heldRef.current.messages.slice(0, kept) })
      setCompactions((current) => current.filter((mark) => mark.index < keepCount))
      setEditing(false)
    }
    // What is on screen before the turn: its last frame brings what follows.
    const known = lastOf(heldRef.current)

    setLive([draftEntry(draft.text, draft.attachments)])
    ownMessageRef.current = true
    setRecoveredTurn(false)
    resetApprovals()
    approvalTurnRef.current = false
    const abort = new AbortController()
    abortRef.current = abort
    setStreaming(true)
    setThinking(true)

    let finished = false
    let restore: Draft | null = null
    try {
      const response = await apiFetch(`${base}/chat`, {
        body: interactiveChatRequest(draft.text, draft.attachments, known),
        signal: abort.signal,
      })
      if (!response.body) throw new Error('the chat response has no body')
      for await (const frame of readFrames(response.body)) {
        if (frame.kind !== 'event') finished = true
        handleFrame(frame)
      }
      await sync.refreshKnownHead()
    } catch (error) {
      if (error instanceof ApiError) {
        // Refused before the turn started: nothing was sent.
        if (error.code === 'agent_turn_active') {
          // A turn from elsewhere is running: this message waits as a follow-up.
          setLive([])
          restore = await sync.enqueue(draft)
        } else {
          setLive([{ type: 'error', content: `[error] ${error.message}` }])
          restore = draft
        }
      } else if ((error as Error).name !== 'AbortError') {
        setLive((entries) => [
          ...entries,
          { type: 'error', content: `[network error] ${errorMessage(error)}` },
        ])
      }
    } finally {
      if (abortRef.current === abort) {
        // The stream ended early (a navigation, a dropped connection) while a shell approval was
        // open: the daemon still runs that turn.
        if (!finished && approvalTurnRef.current) setRecoveredTurn(true)
        setThinking(false)
        setStreaming(false)
        abortRef.current = null
        void sync.refreshQueue()
        setQuestionsKey((key) => key + 1)
      }
    }
    return restore
  }

  /**
   * Tell the working Agent now: it reads the message after the step it is at, and every page
   * that shows the turn shows it wait. A turn that takes no more leaves it a follow-up.
   */
  async function tell(draft: Draft): Promise<Draft | null> {
    try {
      const answer = await api<TellResponse>(`${base}/tell`, {
        body: {
          message: draft.text,
          attachments: draft.attachments,
          conversationId: sync.knownConversationId() ?? undefined,
        },
      })
      if (!answer.told) {
        pushNote('The turn was ending, so your message waits as a follow-up and is sent next.')
      }
      void sync.refreshQueue()
      return null
    } catch (error) {
      pushNote(`The message was not sent: ${errorMessage(error)}. Your draft is kept.`)
      return draft
    }
  }

  /** Stop the running turn, wherever it came from. */
  async function stop() {
    try {
      const stopped = await api<{ cancelled: boolean; queuePaused: boolean }>(`${base}/cancel`, {
        method: 'POST',
      })
      // Stop also holds the follow-ups waiting behind the turn: say so, and where to resume.
      if (stopped.queuePaused) {
        pushNote(
          'The follow-ups waiting behind this turn are paused too. Resume them under Follow-ups when you are ready.',
        )
      }
    } catch (error) {
      // 409: nothing was running any more.
      if (!(error instanceof ApiError && error.status === 409)) {
        pushNote('Stop was not confirmed; the response may still be running.')
      }
    }
    void sync.refreshQueue()
  }

  /**
   * Put the last user message back in the composer; sending it replaces the last turn. The files
   * it was sent with come back as the lines that told the Agent of them, so that the message sent
   * in its place still has them.
   */
  function startEdit(): string | null {
    if (live.length > 0 || turnBusy) return null
    const index = lastUserMessage()
    if (index < 0) return null
    setEditing(true)
    const message = messages[index]
    if (!message) return null
    const notes = (message.files ?? []).map((file) => file.note).join('\n')
    return [message.content, notes].filter(Boolean).join('\n\n')
  }

  // The parts the page was told of are no longer the conversation's (an edit took a compaction
  // away, and the next one starts elsewhere): it is opened again, once nothing is on its way.
  const outdated = !fits(held, compactions)
  const reopen = useRef(sync.refreshHistory)
  reopen.current = sync.refreshHistory
  useEffect(() => {
    if (outdated && !turnBusy && !editing) void reopen.current()
  }, [outdated, turnBusy, editing])

  // Kept while only something else changes (a key typed in the composer): a long conversation
  // takes a while to project, and a new list draws the whole transcript again.
  const shown = useRef<RenderEntry[]>([])
  const history = useMemo(() => {
    shown.current = keepUnchanged(shown.current, projectMessages(messages, compactions, held.start))
    return shown.current
  }, [messages, compactions, held.start])
  const entries = useMemo(() => [...history, ...live], [history, live])
  entryCountRef.current = entries.length
  const lastUserEntry = history.findLastIndex((entry) => entry.type === 'user')

  // The same object while no approval is being decided, so the transcript is not drawn again.
  const decideRef = useRef(decide)
  decideRef.current = decide
  const approvals = useMemo(
    () => ({
      busy: approvalBusy,
      errors: approvalErrors,
      decide: (...args: Parameters<typeof decide>) => decideRef.current(...args),
    }),
    [approvalBusy, approvalErrors],
  )

  return {
    /** The messages the page holds, as the transcript draws them, and the turn on its way. */
    entries,
    /** Where those messages start in the conversation, and the parts before them. */
    start: held.start,
    earlier: held.earlier,
    compactions,
    notes,
    /** While editing, history from this entry on is about to be replaced (-1 otherwise). */
    replacedFrom: editing ? lastUserEntry : -1,
    /** The entry that offers "edit" (-1 when editing is not possible now). */
    editableEntry: !editing && live.length === 0 && !turnBusy ? lastUserEntry : -1,
    thinking,
    turnBusy,
    agentBusy,
    /** Busy with a summary made ahead of time, which a change to the conversation ends. */
    summarizing,
    /** The Agent works on the conversation on screen: what is sent is told to it at once. */
    tellable,
    /** Queue a draft as a follow-up, which is sent once the turn is over. */
    enqueue: sync.enqueue,
    /** How full the model's window is; null before the daemon has said. */
    context,
    editing,
    /** Changes each time what another source added is loaded. */
    arrival,
    recoveredTurn,
    historyUnavailable: sync.historyUnavailable,
    queue: sync.queue,
    questionsKey,
    approvals,
    send,
    stop,
    startEdit,
    cancelEdit: () => setEditing(false),
    refreshHistory: sync.refreshHistory,
    refreshQueue: sync.refreshQueue,
    /** The conversation on screen; null before the Agent's first turn. */
    conversationId: sync.knownConversationId,
  }
}
