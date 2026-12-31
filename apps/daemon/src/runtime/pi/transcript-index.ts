// Where a conversation's messages are in its transcript, kept between reads (BAZ-122). A page that
// shows a conversation reads it whole once, then asks only for what follows the messages it has,
// at each step of a turn and at its end. Kept here: where each message the page shows ends in the
// file, its time, the compactions and how full the window is. A read then reads what was appended
// since the last one, and what follows the page's messages; nothing before them. A compacted
// conversation opens with its latest part (what the latest compaction kept), and an earlier part
// is read alone when its reader asks for it.
//
// A transcript only grows, each entry the child of the one before. One that was replaced (Pi
// rewrites a transcript into a new file now and then), that shrank, or that went on from an
// earlier entry (a branch) is read again from its start, as is one never read before.

import type { CompactionMark, EarlierPart } from '@bazilion/api-types'
import type { AgentMessage } from '@earendil-works/pi-agent-core'
import {
  calculateContextTokens,
  type FileEntry,
  type SessionEntry,
} from '@earendil-works/pi-coding-agent'
import { growthWith, noGrowth, type TurnGrowth } from './compaction.ts'
import { isShownMessage, writtenTime } from './events.ts'
import { branchOf, conversationHistory, earlierParts, partsNotGiven } from './history.ts'
import {
  checkHeader,
  lineWithoutImages,
  sessionFileState,
  sessionLines,
  withImageRefs,
} from './session-file.ts'

/** A message the history shows: its entry, where its line ends, and when Pi wrote it. */
interface Shown {
  id: string
  end: number
  at: number | undefined
}

interface TranscriptIndex {
  /** The conversation, and the file it was read from. */
  id: string
  ino: number
  /** How much of the file was read: up to the end of a line. */
  size: number
  /** The last entry: the branch's end, which the next entry continues. */
  leaf: string | null
  shown: Shown[]
  /** Where the reader's last message is among `shown`; -1 when there is none. */
  lastOwn: number
  /** Each branch entry's place among the branch's messages, as `conversationHistory` counts. */
  positions: Map<string, number>
  messages: number
  compactions: CompactionMark[]
  /** What the model last reported reading since the latest compaction (`contextUse`). */
  tokens: number | null
  /** How its turns filled the window since then (`turnGrowth`). */
  growth: TurnGrowth
}

/**
 * One index per Agent (its sessions folder): the conversation its page reads. Another one read
 * takes its place.
 */
const indexes = new Map<string, TranscriptIndex>()

/** Bytes of transcripts read to keep the indexes, and to answer what follows: for tests. */
let bytesRead = 0

/** What follows the first messages of a conversation, read without the rest. */
export interface ShownAfter {
  /** The messages the history shows after the first `count`, oldest first. */
  messages: AgentMessage[]
  compactions: CompactionMark[]
  tokens: number | null
}

/**
 * The messages after the first `count` the history shows, when the `count`-th is still the one
 * written at `at`; null when it is not (the page must read the conversation whole). Reads what
 * was appended since the last read of this conversation, and what follows those messages.
 */
export function readShownAfter(
  directory: string,
  id: string,
  count: number,
  at: number,
): ShownAfter | null {
  try {
    const index = currentIndex(directory, id)
    const mark = index.shown[count - 1]
    if (!mark || mark.at !== at) return null
    const tail = new Map<string, SessionEntry>()
    for (const { line, end } of sessionLines(directory, id, mark.end)) {
      // Appended after the index was brought up to date: the next read has it.
      if (end > index.size) break
      bytesRead += line.length + 1
      if (!line.trim()) continue
      const entry = JSON.parse(lineWithoutImages(line)) as FileEntry
      if (entry.type !== 'session') tail.set(entry.id, entry)
    }
    // The branch from its end back to the page's last message; without it, it is not the branch's.
    const path: SessionEntry[] = []
    for (let at: string | null = index.leaf; at !== mark.id; ) {
      const entry = at === null ? undefined : tail.get(at)
      if (!entry) return null
      path.push(entry)
      at = entry.parentId
    }
    const messages: AgentMessage[] = []
    for (const read of path.reverse()) {
      const message = shownMessage(read)
      if (message) messages.push(message)
    }
    return { messages, compactions: [...index.compactions], tokens: index.tokens }
  } catch {
    return null
  }
}

/** The message of an entry, as the history shows it; null for an entry it does not show. */
function shownMessage(read: SessionEntry): AgentMessage | null {
  const entry = withImageRefs(read)
  if (entry.type !== 'message' || !isShownMessage(entry.message)) return null
  const message = entry.message
  // Session files are read without validation; a message without content still counts.
  return 'content' in message && message.content == null ? { ...message, content: [] } : message
}

/** A conversation as its reader is given it first. */
export interface LatestPart {
  /**
   * The messages from the latest compaction on, oldest first (from the one before when the
   * reader's last message is in the part between, `partsNotGiven`); all of them when there is
   * none.
   */
  messages: AgentMessage[]
  /** The parts before them, which were not read here; none when the conversation is whole. */
  earlier: EarlierPart[]
  compactions: CompactionMark[]
  tokens: number | null
}

/**
 * A conversation from its latest compaction on, and where its earlier parts are. With the index
 * of an earlier read, only that part of the transcript is read; the conversation's index is kept
 * from this read. Throws when the transcript cannot be read.
 */
export function readLatestPart(directory: string, id: string): LatestPart {
  const { index, entries } = upToDate(directory, id)
  const rest = { compactions: [...index.compactions], tokens: index.tokens }
  // A position counts every message, and the history shows these: with a message it does not
  // show among them, a position is not the reader's, and the conversation is given whole.
  if (index.shown.length !== index.messages) {
    const { messages } = conversationHistory(branchOf(entries ?? build(directory, id).entries))
    return { messages, earlier: [], ...rest }
  }
  const earlier = partsNotGiven(
    earlierParts(index.shown.length, index.compactions, (position) => index.shown[position]?.at),
    index.lastOwn,
  )
  const from = earlier.at(-1)?.to ?? 0
  const messages = entries
    ? conversationHistory(branchOf(entries)).messages.slice(from)
    : readRange(index, directory, id, from, index.shown.length)
  return { messages, earlier, ...rest }
}

/**
 * The messages of the conversation from position `from` up to `to`, read without the rest; null
 * when this conversation is not the one whose index is kept (it is then read whole elsewhere),
 * or does not hold those positions.
 */
export function readShownRange(
  directory: string,
  id: string,
  from: number,
  to: number,
): AgentMessage[] | null {
  if (indexes.get(directory)?.id !== id) return null
  try {
    const { index } = upToDate(directory, id)
    if (index.shown.length !== index.messages || to > index.shown.length) return null
    return readRange(index, directory, id, from, to)
  } catch {
    return null
  }
}

/** The branch's shown messages from position `from` up to `to`, read from where they are. */
function readRange(
  index: TranscriptIndex,
  directory: string,
  id: string,
  from: number,
  to: number,
): AgentMessage[] {
  const messages: AgentMessage[] = []
  const last = index.shown[to - 1]
  if (from >= to || !last) return messages
  const wanted = new Set(index.shown.slice(from, to).map((shown) => shown.id))
  // Between them a transcript may hold entries of a branch that was left: only theirs are taken.
  for (const { line, end } of sessionLines(directory, id, index.shown[from - 1]?.end ?? 0)) {
    if (end > last.end) break
    bytesRead += line.length + 1
    if (!line.trim()) continue
    const entry = JSON.parse(lineWithoutImages(line)) as FileEntry
    if (entry.type === 'session' || !wanted.has(entry.id)) continue
    const message = shownMessage(entry)
    if (message) messages.push(message)
  }
  return messages
}

/**
 * Every entry of a conversation's transcript, read whole (its pictures' bytes left out), as
 * `readSessionFile` gives them; the conversation's index is kept from this read.
 */
export function readIndexedTranscript(directory: string, id: string): FileEntry[] {
  const { index, entries } = build(directory, id)
  indexes.set(directory, index)
  return entries
}

/**
 * How the conversation's turns filled the window since its latest compaction, reading only what
 * was appended since its last read. Throws when the transcript cannot be read.
 */
export function readTurnGrowth(directory: string, id: string): TurnGrowth {
  // The index kept is the one its page reads again and again: a turn that ended in another
  // conversation of the Agent reads that one apart, once, and leaves the page's where it is.
  const kept = indexes.get(directory)
  if (kept && kept.id !== id) return { ...build(directory, id).index.growth }
  return { ...currentIndex(directory, id).growth }
}

/** The conversation's index, brought up to date with what was appended since it was read. */
function currentIndex(directory: string, id: string): TranscriptIndex {
  return upToDate(directory, id).index
}

/**
 * The conversation's index, up to date, and the transcript's entries when it had to be read from
 * its start for that.
 */
function upToDate(
  directory: string,
  id: string,
): { index: TranscriptIndex; entries: FileEntry[] | null } {
  const file = sessionFileState(directory, id)
  const kept = indexes.get(directory)
  if (kept && kept.id === id && kept.ino === file.ino && file.size >= kept.size) {
    if (extend(kept, directory, id)) return { index: kept, entries: null }
  }
  const read = build(directory, id)
  indexes.set(directory, read.index)
  return read
}

/** Read what was appended; false when it does not continue the branch the index holds. */
function extend(index: TranscriptIndex, directory: string, id: string): boolean {
  for (const { line, end } of sessionLines(directory, id, index.size)) {
    bytesRead += line.length + 1
    if (line.trim()) {
      let entry: FileEntry
      try {
        entry = JSON.parse(lineWithoutImages(line)) as FileEntry
      } catch {
        return false
      }
      if (entry.type === 'session' || entry.parentId !== index.leaf) return false
      take(index, entry, end)
    }
    index.size = end
  }
  return true
}

/** The transcript read from its start: its entries, and the index of its branch. */
function build(directory: string, id: string): { index: TranscriptIndex; entries: FileEntry[] } {
  const { ino } = sessionFileState(directory, id)
  const entries: FileEntry[] = []
  const ends = new Map<string, number>()
  let size = 0
  for (const { line, end } of sessionLines(directory, id)) {
    bytesRead += line.length + 1
    size = end
    if (!line.trim()) continue
    const entry = JSON.parse(lineWithoutImages(line)) as FileEntry
    entries.push(entry)
    if (entry.type !== 'session') ends.set(entry.id, end)
  }
  checkHeader(entries[0], id)
  const index: TranscriptIndex = {
    id,
    ino,
    size,
    leaf: null,
    shown: [],
    lastOwn: -1,
    positions: new Map(),
    messages: 0,
    compactions: [],
    tokens: null,
    growth: noGrowth(),
  }
  for (const entry of branchOf(entries)) take(index, entry, ends.get(entry.id) ?? size)
  return { index, entries }
}

/** One more entry of the branch, as `conversationHistory` and `contextUse` count them. */
function take(index: TranscriptIndex, entry: SessionEntry, end: number): void {
  index.positions.set(entry.id, index.messages)
  growthWith(index.growth, entry)
  if (entry.type === 'message' && entry.message.role !== 'system') {
    index.messages++
    const message = entry.message
    if (isShownMessage(message)) {
      if (message.role === 'user') index.lastOwn = index.shown.length
      index.shown.push({ id: entry.id, end, at: writtenTime(message) })
    }
    if (
      message.role === 'assistant' &&
      message.stopReason !== 'aborted' &&
      message.stopReason !== 'error'
    ) {
      const tokens = calculateContextTokens(message.usage)
      if (tokens > 0) index.tokens = tokens
    }
  } else if (entry.type === 'compaction') {
    index.compactions.push({
      // The part kept verbatim starts at firstKeptEntryId; the summary stands for what precedes.
      index: index.positions.get(entry.firstKeptEntryId) ?? index.messages,
      summary: entry.summary,
      tokensBefore: entry.tokensBefore,
      at: Date.parse(entry.timestamp) || 0,
    })
    index.tokens = null
  }
  index.leaf = entry.id
}

/** Test helper: how many bytes of transcripts were read to keep the indexes and answer reads. */
export function _transcriptBytesReadForTest(): number {
  return bytesRead
}
