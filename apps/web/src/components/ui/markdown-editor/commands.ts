// What the Markdown editor's toolbar and keys do to the text (BAZ-130). Each is a CodeMirror
// command on the state alone, so tests run it without a page. They write plain Markdown, as a
// person would type it: `**bold**`, `*italic*`, `- ` and `1. ` lists, `> ` quotes, `#` headings.

import { syntaxTree } from '@codemirror/language'
import {
  type ChangeSpec,
  EditorSelection,
  type EditorState,
  type Line,
  type SelectionRange,
  type StateCommand,
} from '@codemirror/state'

/** The parts of a line, in the order Markdown reads them. */
interface LineParts {
  /** Block quote markers, with the spaces around them. */
  quote: string
  /** The indentation inside the quote. */
  indent: string
  /** `- `, `* `, `+ `, `1. ` or `1) `, with the spaces after it; empty when no list item. */
  marker: string
  /** `[ ] ` or `[x] ` after a list marker. */
  task: string
  /** `# ` to `###### `, after any list marker. */
  heading: string
  /** What follows. */
  body: string
}

const QUOTE = /^(?:[ \t]*>[ \t]?)*/
const INDENT = /^[ \t]*/
const LIST_MARKER = /^(?:[-*+]|\d{1,9}[.)])(?:[ \t]+|$)/
const TASK = /^\[[ xX]\](?:[ \t]+|$)/
const HEADING = /^#{1,6}(?:[ \t]+|$)/
const LINK_TARGET = /^(?:https?:\/\/|mailto:)\S+$/

function lineParts(text: string): LineParts {
  let rest = text
  const take = (pattern: RegExp) => {
    const found = pattern.exec(rest)?.[0] ?? ''
    rest = rest.slice(found.length)
    return found
  }
  const quote = take(QUOTE)
  const indent = take(INDENT)
  const marker = take(LIST_MARKER)
  const task = marker ? take(TASK) : ''
  const heading = take(HEADING)
  return { quote, indent, marker, task, heading, body: rest }
}

/** The width of indentation in columns, a tab counting as far as the next multiple of four. */
function columns(indent: string): number {
  let width = 0
  for (const char of indent) width = char === '\t' ? width + 4 - (width % 4) : width + 1
  return width
}

/** The lines a selection covers: a range that ends at a line's start leaves that line out. */
function selectedLines(state: EditorState): Line[] {
  const seen = new Map<number, Line>()
  for (const range of state.selection.ranges) {
    const first = state.doc.lineAt(range.from)
    let last = state.doc.lineAt(range.to)
    if (!range.empty && range.to === last.from && last.number > first.number) {
      last = state.doc.line(last.number - 1)
    }
    for (let number = first.number; number <= last.number; number++) {
      if (!seen.has(number)) seen.set(number, state.doc.line(number))
    }
  }
  return [...seen.values()].sort((a, b) => a.number - b.number)
}

const blank = (line: Line) => line.text.trim() === ''

/**
 * Replace the start of each line (its markers up to the body) and keep the selection where it
 * was in the words: a cursor at the line's start moves past what was put there.
 */
function rewriteStarts(
  state: EditorState,
  dispatch: Parameters<StateCommand>[0]['dispatch'],
  starts: { line: Line; from: number; to: number; insert: string }[],
): boolean {
  if (starts.length === 0) return false
  const changes = state.changes(
    starts.map(({ from, to, insert }): ChangeSpec => ({ from, to, insert })),
  )
  dispatch(
    state.update({
      changes,
      selection: EditorSelection.create(
        state.selection.ranges.map((range) => range.map(changes, 1)),
        state.selection.mainIndex,
      ),
      scrollIntoView: true,
      userEvent: 'input.format',
    }),
  )
  return true
}

export type ListKind = 'bullet' | 'number' | 'task'

function isKind(parts: LineParts, kind: ListKind): boolean {
  if (!parts.marker) return false
  if (kind === 'task') return parts.task !== ''
  if (parts.task) return false
  return kind === 'number' ? /^\d/.test(parts.marker) : /^[-*+]/.test(parts.marker)
}

/** A list item of the lines made a list, by where its text starts before and after. */
interface Made {
  /** Its indent, before and after. */
  was: number
  now: number
  /** The column its text starts at, before and after: lines under it start there. */
  wasText: number
  nowText: number
  number: number
  /** Whether it was a list item already, under which lines of words may go on. */
  listed: boolean
}

/**
 * Make the selected lines a list of `kind`, or plain lines when they all are one already. Items
 * under others stay under them: a marker of another width moves what is under it along. Each
 * level of a numbered list counts on its own, the first from a numbered item just above it.
 */
export function toggleList(kind: ListKind): StateCommand {
  return ({ state, dispatch }) => {
    const lines = selectedLines(state)
    const written = lines.filter((line) => !blank(line))
    const targets = written.length > 0 ? written : lines
    if (targets.every((line) => isKind(lineParts(line.text), kind))) {
      return rewriteStarts(
        state,
        dispatch,
        targets.map((line) => {
          const parts = lineParts(line.text)
          const from = line.from + parts.quote.length + parts.indent.length
          return { line, from, to: from + parts.marker.length + parts.task.length, insert: '' }
        }),
      )
    }
    const first = targets[0]
    let start = 1
    if (first && first.number > 1) {
      const above = lineParts(state.doc.line(first.number - 1).text)
      if (/^\d/.test(above.marker) && above.indent === lineParts(first.text).indent) {
        start = Number.parseInt(above.marker, 10) + 1
      }
    }
    const open: Made[] = []
    const starts = targets.flatMap((line) => {
      const parts = lineParts(line.text)
      const width = columns(parts.indent)
      const from = line.from + parts.quote.length
      const inner = open[open.length - 1]
      // A line of words under an item moves with it.
      if (!parts.marker && inner?.listed && width > inner.was && width >= inner.wasText) {
        const shift = inner.nowText - inner.wasText
        if (shift === 0) return []
        return [{ line, from, to: from + parts.indent.length, insert: ' '.repeat(width + shift) }]
      }
      let sibling: Made | undefined
      while (open.length > 0 && (open[open.length - 1]?.was ?? 0) >= width) sibling = open.pop()
      const parent = open[open.length - 1]
      const indent = parent ? parent.nowText + Math.max(0, width - parent.wasText) : width
      const number = sibling && sibling.was === width ? sibling.number + 1 : parent ? 1 : start
      const marker = kind === 'number' ? `${number}. ` : '- '
      // A checklist keeps what was ticked.
      const task = kind === 'task' ? parts.task || '[ ] ' : ''
      open.push({
        was: width,
        now: indent,
        wasText: width + parts.marker.length,
        nowText: indent + marker.length,
        number,
        listed: parts.marker !== '',
      })
      return [
        {
          line,
          from,
          to: from + parts.indent.length + parts.marker.length + parts.task.length,
          // An indent that stays keeps its own characters, tabs included.
          insert: (indent === width ? parts.indent : ' '.repeat(indent)) + marker + task,
        },
      ]
    })
    return rewriteStarts(state, dispatch, starts) || true
  }
}

/** Quote the selected lines, or unquote them when they all are quoted. */
export const toggleQuote: StateCommand = ({ state, dispatch }) => {
  const lines = selectedLines(state)
  const written = lines.filter((line) => !blank(line))
  const quoted = (line: Line) => /^[ \t]*>/.test(line.text)
  const off = (written.length > 0 ? written : lines).every(quoted)
  return rewriteStarts(
    state,
    dispatch,
    lines.map((line) => {
      if (off) {
        const marker = /^[ \t]*>[ \t]?/.exec(line.text)?.[0] ?? ''
        return { line, from: line.from, to: line.from + marker.length, insert: '' }
      }
      // A blank line inside the selection keeps the quote whole.
      return { line, from: line.from, to: line.from, insert: blank(line) ? '>' : '> ' }
    }),
  )
}

/** The deepest level the heading button reaches before it goes back to plain text. */
const DEEPEST_HEADING = 3

/** Plain text, then `#`, `##`, `###`, then plain again, on every selected line. */
export const cycleHeading: StateCommand = ({ state, dispatch }) => {
  const lines = selectedLines(state)
  const first = lines.find((line) => !blank(line)) ?? lines[0]
  if (!first) return false
  const level = lineParts(first.text).heading.trim().length
  const next = level >= DEEPEST_HEADING ? 0 : level + 1
  const insert = next === 0 ? '' : `${'#'.repeat(next)} `
  return rewriteStarts(
    state,
    dispatch,
    lines
      .filter((line) => lines.length === 1 || !blank(line))
      .map((line) => {
        const parts = lineParts(line.text)
        const from =
          line.from +
          parts.quote.length +
          parts.indent.length +
          parts.marker.length +
          parts.task.length
        return { line, from, to: from + parts.heading.length, insert }
      }),
  )
}

/** The kinds of words the toolbar marks, with what marks them and the node Markdown makes. */
const INLINE = {
  bold: { mark: '**', node: 'StrongEmphasis', marks: 'EmphasisMark' },
  italic: { mark: '*', node: 'Emphasis', marks: 'EmphasisMark' },
  code: { mark: '`', node: 'InlineCode', marks: 'CodeMark' },
} as const

export type InlineKind = keyof typeof INLINE

/** What opens and closes a block of code. */
const FENCE = '```'

/** The innermost `name` node around [from, to], and its first and last marks. */
function around(state: EditorState, from: number, to: number, name: string, marks: string) {
  let found: { from: number; to: number; open: number; close: number } | null = null
  syntaxTree(state).iterate({
    from,
    to,
    enter: (node) => {
      if (node.name !== name || node.from > from || node.to < to) return
      const first = node.node.firstChild
      const last = node.node.lastChild
      if (first?.name === marks && last?.name === marks && first.from !== last.from) {
        found = { from: node.from, to: node.to, open: first.to, close: last.from }
      }
    },
  })
  return found as { from: number; to: number; open: number; close: number } | null
}

/** Where a line's words start: after its quote, indent, list marker, checkbox and heading marks. */
function wordsStart(line: Line): number {
  const parts = lineParts(line.text)
  return (
    line.from +
    parts.quote.length +
    parts.indent.length +
    parts.marker.length +
    parts.task.length +
    parts.heading.length
  )
}

/** The words a range covers, line by line: past the marks a line starts with, spaces left out. */
function wordsIn(state: EditorState, range: SelectionRange): { from: number; to: number }[] {
  const first = state.doc.lineAt(range.from)
  let last = state.doc.lineAt(range.to)
  if (range.to === last.from && last.number > first.number) last = state.doc.line(last.number - 1)
  const found: { from: number; to: number }[] = []
  for (let number = first.number; number <= last.number; number++) {
    const line = state.doc.line(number)
    let from = Math.max(range.from, wordsStart(line))
    let to = Math.min(range.to, line.to)
    const text = state.doc.sliceString(from, to)
    from += text.length - text.trimStart().length
    to -= text.length - text.trimEnd().length
    if (to > from) found.push({ from, to })
  }
  return found
}

/**
 * Mark the selected words bold, italic or as code, or unmark them when they all are already.
 * With nothing selected the word at the cursor is marked; outside a word the marks go around the
 * cursor. Each line is marked on its own, after the marks it starts with (a list's, a quote's, a
 * heading's), and spaces at either end stay outside, where Markdown needs them. Code over several
 * lines becomes a block.
 */
export function toggleInline(kind: InlineKind): StateCommand {
  const { mark, node, marks } = INLINE[kind]
  return ({ state, dispatch }) => {
    const transaction = state.changeByRange((range) => {
      const block = kind === 'code' && around(state, range.from, range.to, 'FencedCode', 'CodeMark')
      if (block) {
        // The fence lines go, with the line breaks that end the first and start the last.
        const opened = Math.min(state.doc.lineAt(block.open).to + 1, block.close)
        const closed = Math.max(state.doc.lineAt(block.close).from - 1, opened)
        const changes = state.changes([
          { from: block.from, to: opened },
          { from: closed, to: block.to },
        ])
        return { changes, range: range.map(changes) }
      }
      if (range.empty) {
        const marked = around(state, range.head, range.head, node, marks)
        if (marked) {
          const changes = state.changes([
            { from: marked.from, to: marked.open },
            { from: marked.close, to: marked.to },
          ])
          return { changes, range: range.map(changes) }
        }
        const word = state.wordAt(range.head)
        if (!word) {
          return {
            changes: { from: range.head, insert: mark + mark },
            range: EditorSelection.cursor(range.head + mark.length),
          }
        }
        // A word taken at the cursor keeps the cursor where it was in it.
        return {
          changes: [
            { from: word.from, insert: mark },
            { from: word.to, insert: mark },
          ],
          range: EditorSelection.cursor(range.head + mark.length),
        }
      }
      const words = wordsIn(state, range)
      if (words.length === 0) return { range }
      if (kind === 'code' && words.length > 1) {
        const text = state.doc.sliceString(range.from, range.to)
        const open = `${FENCE}\n`
        const start = state.doc.lineAt(range.from)
        const end = state.doc.lineAt(range.to)
        const before = range.from > start.from ? '\n' : ''
        const after = range.to < end.to ? '\n' : ''
        const inside = range.from + before.length + open.length
        return {
          changes: {
            from: range.from,
            to: range.to,
            insert: `${before}${open}${text}\n${FENCE}${after}`,
          },
          range: EditorSelection.range(inside, inside + text.length),
        }
      }
      const marked = words.map((part) => around(state, part.from, part.to, node, marks))
      if (marked.every(Boolean)) {
        const seen = new Set<number>()
        const removed: ChangeSpec[] = []
        for (const found of marked) {
          if (!found || seen.has(found.from)) continue
          seen.add(found.from)
          removed.push({ from: found.from, to: found.open }, { from: found.close, to: found.to })
        }
        const changes = state.changes(removed)
        return {
          changes,
          range: EditorSelection.range(changes.mapPos(range.from, 1), changes.mapPos(range.to, -1)),
        }
      }
      const changes = state.changes(
        words.flatMap((part, index) =>
          marked[index]
            ? []
            : [
                { from: part.from, insert: mark },
                { from: part.to, insert: mark },
              ],
        ),
      )
      const only = words.length === 1 ? words[0] : undefined
      return {
        changes,
        range: only
          ? EditorSelection.range(only.from + mark.length, only.to + mark.length)
          : EditorSelection.range(changes.mapPos(range.from, -1), changes.mapPos(range.to, 1)),
      }
    })
    dispatch(state.update(transaction, { scrollIntoView: true, userEvent: 'input.format' }))
    return true
  }
}

/**
 * Make a link of the selection (`[words](|)`, the cursor where the address goes), or of a selected
 * address (`[|](address)`, the cursor where the words go); with nothing selected, of the word at
 * the cursor, or an empty `[|]()`.
 */
export const insertLink: StateCommand = ({ state, dispatch }) => {
  const transaction = state.changeByRange((range: SelectionRange) => {
    let { from, to } = range
    if (range.empty) {
      const word = state.wordAt(range.head)
      if (word) ({ from, to } = word)
    }
    const text = state.doc.sliceString(from, to)
    if (from === to) {
      return { changes: { from, insert: '[]()' }, range: EditorSelection.cursor(from + 1) }
    }
    if (LINK_TARGET.test(text.trim())) {
      return {
        changes: { from, to, insert: `[](${text.trim()})` },
        range: EditorSelection.cursor(from + 1),
      }
    }
    return {
      changes: { from, to, insert: `[${text}]()` },
      range: EditorSelection.cursor(from + text.length + 3),
    }
  })
  dispatch(state.update(transaction, { scrollIntoView: true, userEvent: 'input.format' }))
  return true
}

/** The nearest list item above `line`, in the same quote, for which `fits` says yes. */
function itemAbove(
  state: EditorState,
  line: Line,
  quote: string,
  fits: (parts: LineParts) => boolean,
): LineParts | null {
  for (let number = line.number - 1; number >= 1; number--) {
    const above = state.doc.line(number)
    if (blank(above)) continue
    const parts = lineParts(above.text)
    if (parts.quote !== quote) return null
    if (parts.marker && fits(parts)) return parts
    // A line of words at the left edge ends the list.
    if (!parts.marker && parts.indent === '') return null
  }
  return null
}

/**
 * Tab in a list: the selected items go one level deeper, under the item above them; a numbered
 * item that starts the deeper list counts from 1. Nothing happens off a list (`false`), so Tab
 * can do its other work there.
 */
export const indentListItem: StateCommand = ({ state, dispatch }) => {
  const items = selectedLines(state).filter((line) => lineParts(line.text).marker)
  if (items.length === 0) return false
  const moved = items.flatMap((line) => {
    const parts = lineParts(line.text)
    const width = columns(parts.indent)
    const parent = itemAbove(state, line, parts.quote, (above) => columns(above.indent) <= width)
    // The first item of a list has nothing to go under.
    if (!parent || columns(parent.indent) !== width) return []
    const deeper = width + parent.marker.length
    const marker = /^\d/.test(parts.marker)
      ? parts.marker.replace(/^\d+/, renumbered(state, line, parts.quote, deeper))
      : parts.marker
    const from = line.from + parts.quote.length
    return [
      {
        line,
        from,
        to: from + parts.indent.length + parts.marker.length,
        insert: ' '.repeat(deeper) + marker,
      },
    ]
  })
  // In a list Tab stays the list's, also where it can do nothing.
  return moved.length === 0 || rewriteStarts(state, dispatch, moved)
}

/** Shift-Tab in a list: the selected items go up a level, to the item they were under. */
export const outdentListItem: StateCommand = ({ state, dispatch }) => {
  const items = selectedLines(state).filter((line) => {
    const parts = lineParts(line.text)
    return parts.marker && parts.indent !== ''
  })
  if (items.length === 0) return selectedLines(state).some((line) => lineParts(line.text).marker)
  return rewriteStarts(
    state,
    dispatch,
    items.map((line) => {
      const parts = lineParts(line.text)
      const width = columns(parts.indent)
      const parent = itemAbove(state, line, parts.quote, (above) => columns(above.indent) < width)
      const shallower = parent ? columns(parent.indent) : 0
      const marker = /^\d/.test(parts.marker)
        ? parts.marker.replace(/^\d+/, renumbered(state, line, parts.quote, shallower))
        : parts.marker
      const from = line.from + parts.quote.length
      return {
        line,
        from,
        to: from + parts.indent.length + parts.marker.length,
        insert: ' '.repeat(shallower) + marker,
      }
    }),
  )
}

/** The number an item moved to `width` takes: one after a numbered item there, else 1. */
function renumbered(state: EditorState, line: Line, quote: string, width: number): string {
  const sibling = itemAbove(state, line, quote, (above) => columns(above.indent) <= width)
  if (sibling && columns(sibling.indent) === width && /^\d/.test(sibling.marker)) {
    return String(Number.parseInt(sibling.marker, 10) + 1)
  }
  return '1'
}

export interface Heading {
  level: number
  text: string
  /** Where its line starts in the text. */
  from: number
}

/** The headings of a parsed text, in order, nested ones (in a quote or a list) included. */
export function headingsOf(state: EditorState, tree = syntaxTree(state)): Heading[] {
  const found: Heading[] = []
  const after = frontMatterEnd(state)
  tree.iterate({
    from: after,
    enter: (node) => {
      const level = /^(?:ATXHeading|SetextHeading)(\d)$/.exec(node.name)?.[1]
      if (!level || node.from < after) return
      const text = state
        .sliceDoc(node.from, node.to)
        .replace(/^#{1,6}[ \t]*/, '')
        .replace(/[ \t]+#+[ \t]*$/, '')
        .replace(/\n[=-]+[ \t]*$/, '')
        .trim()
      found.push({ level: Number(level), text, from: state.doc.lineAt(node.from).from })
      return false
    },
  })
  return found
}

/**
 * Where front matter ends (a skill's `name` and `description` between `---` lines), or 0 without
 * any: Markdown reads its last lines as a heading, which the outline leaves out.
 */
function frontMatterEnd(state: EditorState): number {
  const { doc } = state
  if (doc.lines < 2 || doc.line(1).text.trimEnd() !== '---') return 0
  for (let number = 2; number <= doc.lines; number++) {
    const text = doc.line(number).text.trimEnd()
    if (text === '---' || text === '...') return doc.line(number).to
  }
  return 0
}
