// A note cut into pieces: what the index embeds, gives to a reranker and shows of a note. A piece
// is some whole lines of the note, cut where the note itself breaks: at a heading, between
// paragraphs, between the items of a list or the rows of a table, and inside none of them unless
// one alone is longer than a piece. Every line of the note's text is in a piece, so a piece found
// is a place in the note (`memory_read` from its first line); only a line longer than a piece is
// in several, cut between its words.

/**
 * How long a piece gets, in characters, before the next break ends it: a paragraph or two, or a
 * dozen lines of a list. Measured with `pnpm eval:memory`: from 400 to 1,200 the right note came
 * first about as often, and with longer pieces the answer in a long note was found less often.
 */
export const PIECE_LENGTH = 800

export interface Piece {
  /** Its first and last line in the note, counted from 1. */
  firstLine: number
  lastLine: number
  /** The headings it stands under, outermost first (`Trips > Lisbon`); empty under none. */
  heading: string
  text: string
}

/** The opening line of front matter, and the line that closes it. */
const OPENING = /^\uFEFF?---[ \t]*\r?$/
const CLOSING = /^(?:---|\.\.\.)[ \t]*\r?$/
const HEADING = /^ {0,3}(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*\r?$/
const FENCE = /^ {0,3}(`{3,}|~{3,})/
const LIST_ITEM = /^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+\S/
const TABLE_ROW = /^[ \t]*\|/

/** What a heading line says, without its marks; nothing for a line that is no heading. */
export function headingOf(line: string): string | undefined {
  const heading = HEADING.exec(line)
  return heading ? (heading[2] ?? '').trim() : undefined
}

/** The index of the line that closes the note's front matter, when it opens with some. */
export function frontMatterEnd(lines: readonly string[]): number | undefined {
  if (!OPENING.test(lines[0] ?? '')) return undefined
  const end = lines.findIndex((line, index) => index > 0 && CLOSING.test(line))
  return end > 1 ? end : undefined
}

/** Some lines that belong together: a heading, a paragraph, a list item, a table row, a fence. */
interface Block {
  /** Indexes of its first line and of the line after its last. */
  from: number
  to: number
  length: number
  /** A heading's level and text. */
  level?: number
  title?: string
  /** A part of one line longer than a piece: its text, in place of the line's. */
  part?: string
}

function blocksOf(lines: readonly string[], start: number): Block[] {
  const blocks: Block[] = []
  let open: Block | undefined
  /** What the open block is, which decides whether the next line carries it on. */
  let kind: 'paragraph' | 'item' | 'row' | undefined
  const close = () => {
    if (open) blocks.push(open)
    open = undefined
    kind = undefined
  }
  const add = (index: number, as: typeof kind) => {
    const length = (lines[index]?.length ?? 0) + 1
    if (open) {
      open.to = index + 1
      open.length += length
    } else {
      open = { from: index, to: index + 1, length }
      kind = as
    }
  }
  for (let index = start; index < lines.length; index += 1) {
    const line = lines[index] ?? ''
    const fence = FENCE.exec(line)
    if (fence) {
      close()
      // A fence holds its lines together to the line that closes it, or to the note's end.
      const mark = fence[1] as string
      const closing = new RegExp(`^ {0,3}${mark[0]}{${mark.length},}[ \\t]*\\r?$`)
      let end = index + 1
      while (end < lines.length && !closing.test(lines[end] ?? '')) end += 1
      const to = Math.min(end + 1, lines.length)
      let length = 0
      for (let at = index; at < to; at += 1) length += (lines[at]?.length ?? 0) + 1
      blocks.push({ from: index, to, length })
      index = to - 1
      continue
    }
    const heading = HEADING.exec(line)
    if (heading) {
      close()
      blocks.push({
        from: index,
        to: index + 1,
        length: line.length + 1,
        level: (heading[1] as string).length,
        title: (heading[2] ?? '').trim(),
      })
      continue
    }
    if (line.trim() === '') {
      // A blank line ends what was open and goes with it, so that every line has a piece.
      if (open) add(index, kind)
      else {
        const last = blocks.at(-1)
        if (last) {
          last.to = index + 1
          last.length += 1
        } else blocks.push({ from: index, to: index + 1, length: 1 })
      }
      close()
      continue
    }
    if (LIST_ITEM.test(line)) {
      close()
      add(index, 'item')
      continue
    }
    if (TABLE_ROW.test(line)) {
      close()
      add(index, 'row')
      continue
    }
    // A line that goes on: of a paragraph, or of the list item above it.
    if (kind === 'row') close()
    add(index, kind ?? 'paragraph')
  }
  close()
  return blocks
}

/**
 * A line longer than a piece, in parts of about the same length that end between two words (a
 * line without a blank is cut where the part ends).
 */
function partsOf(line: string, limit: number): string[] {
  const parts: string[] = []
  let rest = line
  while (rest.length > limit) {
    const share = Math.ceil(rest.length / Math.ceil(rest.length / limit))
    const blank = rest.lastIndexOf(' ', share)
    const at = blank > share / 2 ? blank : share
    parts.push(rest.slice(0, at).trimEnd())
    rest = rest.slice(at).trimStart()
  }
  if (rest) parts.push(rest)
  return parts
}

/** A block longer than a piece, cut at its line ends; a line longer still is cut inside. */
function cutLong(lines: readonly string[], block: Block, limit: number): Block[] {
  if (block.length <= limit) return [block]
  const parts: Block[] = []
  let from = block.from
  let length = 0
  const close = (to: number) => {
    if (to > from) parts.push({ from, to, length })
    from = to
    length = 0
  }
  for (let index = block.from; index < block.to; index += 1) {
    const line = lines[index] ?? ''
    const own = line.length + 1
    if (own > limit) {
      close(index)
      for (const part of partsOf(line, limit)) {
        parts.push({ from: index, to: index + 1, length: part.length + 1, part })
      }
      from = index + 1
      continue
    }
    if (length + own > limit) close(index)
    length += own
  }
  close(block.to)
  return parts
}

/**
 * The pieces of a note. Front matter is in none of them: its fields are what a search filters
 * by, and say nothing of what the note is about.
 */
export function piecesOf(note: string, limit = PIECE_LENGTH): Piece[] {
  const lines = note.split('\n')
  const end = frontMatterEnd(lines)
  const blocks = blocksOf(lines, end === undefined ? 0 : end + 1).flatMap((block) =>
    block.level ? [block] : cutLong(lines, block, limit),
  )
  const pieces: Piece[] = []
  /** The headings in effect where the next block stands. */
  const above: { level: number; title: string }[] = []
  let current: { from: number; to: number; length: number; heading: string } | undefined
  /** Where the open piece could end instead, at a heading in its second half. */
  let boundary: { at: number; length: number; heading: string } | undefined
  const path = () =>
    above
      .map((heading) => heading.title)
      .filter(Boolean)
      .join(' > ')
  const push = (from: number, to: number, heading: string) => {
    // A piece starts at a line that says something.
    let first = from
    while (first < to && (lines[first] ?? '').trim() === '') first += 1
    if (first === to) return
    const text = lines.slice(first, to).join('\n').replace(/\s+$/, '')
    pieces.push({ firstLine: first + 1, lastLine: to, heading, text })
  }
  for (const block of blocks) {
    // A heading stands under the headings above its own level, not under the one it replaces.
    if (block.level) {
      while (above.length > 0 && (above.at(-1)?.level ?? 0) >= block.level) above.pop()
    }
    if (block.part !== undefined) {
      // A part of a long line is a piece by itself.
      if (current) push(current.from, current.to, current.heading)
      current = undefined
      boundary = undefined
      pieces.push({
        firstLine: block.from + 1,
        lastLine: block.to,
        heading: path(),
        text: block.part,
      })
      continue
    }
    if (current && current.length + block.length > limit) {
      if (boundary) {
        // Ended at the heading instead: what stands under it starts the next piece.
        push(current.from, boundary.at, current.heading)
        current = {
          from: boundary.at,
          to: current.to,
          length: current.length - boundary.length,
          heading: boundary.heading,
        }
        boundary = undefined
        if (current.length + block.length > limit) {
          push(current.from, current.to, current.heading)
          current = undefined
        }
      } else {
        push(current.from, current.to, current.heading)
        current = undefined
      }
    }
    if (block.level && current && current.length * 2 >= limit) {
      boundary = { at: block.from, length: current.length, heading: path() }
    }
    if (!current) {
      current = { from: block.from, to: block.to, length: block.length, heading: path() }
      boundary = undefined
    } else {
      current.to = block.to
      current.length += block.length
    }
    if (block.level) above.push({ level: block.level, title: block.title ?? '' })
  }
  if (current) push(current.from, current.to, current.heading)
  return pieces
}

/** A note's title: its first heading, else its file's name without the ending. */
export function titleOf(note: string, key: string): string {
  const lines = note.split('\n')
  const end = frontMatterEnd(lines)
  const heading = blocksOf(lines, end === undefined ? 0 : end + 1).find((block) => block.title)
  return heading?.title ?? (key.split('/').at(-1) ?? key).replace(/\.md$/i, '')
}
