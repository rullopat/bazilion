import { expect, test } from 'vitest'
import { PIECE_LENGTH, piecesOf, titleOf } from '../../src/runtime/memory/pieces.ts'

const lines = (count: number, text: (index: number) => string) =>
  Array.from({ length: count }, (_, index) => text(index))

test('a short note is one piece, with its lines counted from 1', () => {
  const note = '# Garden\n\nTomatoes need sun.\nBasil goes beside them.\n'
  expect(piecesOf(note)).toEqual([
    {
      firstLine: 1,
      lastLine: 5,
      heading: '',
      text: '# Garden\n\nTomatoes need sun.\nBasil goes beside them.',
    },
  ])
})

test('front matter is in no piece, and the lines keep the numbers they have in the note', () => {
  const note = ['---', 'status: open', '---', '', 'Mend the fence.'].join('\n')
  expect(piecesOf(note)).toEqual([
    { firstLine: 5, lastLine: 5, heading: '', text: 'Mend the fence.' },
  ])
  // Front matter that never closes is text.
  expect(piecesOf('---\nstatus: open\nBody')[0]?.firstLine).toBe(1)
  expect(piecesOf('')).toEqual([])
  expect(piecesOf('---\nstatus: open\n---\n')).toEqual([])
})

test('a long note is cut where it breaks, and every line is in one piece', () => {
  const note = [
    '# Trips',
    '',
    ...lines(30, (index) => `Paragraph ${index} of the first part says something of its own.\n`),
    '## Lisbon',
    '',
    ...lines(30, (index) => `- item ${index}: a street, a café and the tram that goes there`),
    '',
    '## Porto',
    '',
    ...lines(30, (index) => `| row ${index} | a bridge | a cellar | the river at dusk |`),
  ].join('\n')
  const pieces = piecesOf(note)
  expect(pieces.length).toBeGreaterThan(5)
  const all = note.split('\n')
  let next = 1
  for (const piece of pieces) {
    expect(piece.text.length).toBeLessThanOrEqual(PIECE_LENGTH)
    // Only blank lines stand between two pieces, and a piece is its lines as written.
    for (let line = next; line < piece.firstLine; line += 1) expect(all[line - 1]?.trim()).toBe('')
    expect(piece.text).toBe(
      all
        .slice(piece.firstLine - 1, piece.lastLine)
        .join('\n')
        .trimEnd(),
    )
    next = piece.lastLine + 1
  }
  expect(next).toBe(all.length + 1)
  // A piece says what its first line stands under: the headings above it, outermost first.
  const holding = (text: string) => pieces.find((piece) => piece.text.includes(text))
  expect(pieces[0]?.heading).toBe('')
  expect(holding('Paragraph 29 ')?.heading).toBe('Trips')
  expect(holding('item 29:')?.heading).toBe('Trips > Lisbon')
  expect(holding('row 29 ')?.heading).toBe('Trips > Porto')
  // A heading that comes when a piece is half full or more starts the next one, which stands
  // under what the heading itself does; one that comes earlier goes on in the piece it found.
  expect(holding('## Porto\n')).toMatchObject({ heading: 'Trips' })
  expect(holding('## Porto\n')?.text.startsWith('## Porto\n')).toBe(true)
  expect(holding('## Lisbon\n')?.text.startsWith('Paragraph')).toBe(true)
})

test('a heading stands under those above its level, not under the one it replaces', () => {
  const part = (heading: string, name: string) => [
    heading,
    '',
    ...lines(20, (index) => `${name} line ${index} ${'x'.repeat(70)}`),
  ]
  const note = [
    ...part('# Book', 'book'),
    ...part('## One', 'one'),
    ...part('### Detail', 'detail'),
    ...part('## Two', 'two'),
    ...part('# Other', 'other'),
  ].join('\n')
  const pieces = piecesOf(note)
  const heading = (name: string) =>
    pieces.find((piece) => piece.text.includes(`${name} line 19 `))?.heading
  expect(heading('book')).toBe('Book')
  expect(heading('one')).toBe('Book > One')
  expect(heading('detail')).toBe('Book > One > Detail')
  expect(heading('two')).toBe('Book > Two')
  expect(heading('other')).toBe('Other')
})

test('a fenced block stays whole, a heading inside it is none, and a long one is cut at its lines', () => {
  const fence = ['```sh', '# not a heading', 'make all', '```']
  const note = ['# Build', '', ...fence, '', 'Run it twice.'].join('\n')
  expect(piecesOf(note)).toHaveLength(1)
  expect(titleOf(note, 'build.md')).toBe('Build')
  const long = ['```', ...lines(60, (index) => `step ${index}: ${'y'.repeat(40)}`), '```'].join(
    '\n',
  )
  const pieces = piecesOf(long)
  expect(pieces.length).toBeGreaterThan(1)
  for (const piece of pieces) expect(piece.text.length).toBeLessThanOrEqual(PIECE_LENGTH)
  expect(pieces.every((piece) => piece.heading === '')).toBe(true)
})

test('a line longer than a piece is cut between its words into parts of about the same length', () => {
  const sentence = 'the harbour was quiet that morning and the boats stayed in '
  const line = sentence.repeat(60).trim()
  const pieces = piecesOf(`# Log\n\n${line}\n\nAfter it.`)
  const parts = pieces.filter((piece) => piece.firstLine === 3)
  expect(parts.length).toBe(Math.ceil(line.length / PIECE_LENGTH))
  for (const part of parts) {
    expect(part).toMatchObject({ firstLine: 3, lastLine: 3, heading: 'Log' })
    expect(part.text.length).toBeLessThanOrEqual(PIECE_LENGTH)
    expect(part.text).toBe(part.text.trim())
  }
  // Nothing of the line is lost, and no word is cut.
  expect(parts.map((part) => part.text).join(' ')).toBe(line)
  const lengths = parts.map((part) => part.text.length)
  expect(Math.max(...lengths) - Math.min(...lengths)).toBeLessThan(sentence.length)
  expect(pieces.at(-1)?.text).toBe('After it.')
  // A line without a blank is cut where a part ends.
  const unbroken = piecesOf('z'.repeat(2000))
  expect(unbroken.map((piece) => piece.text.length)).toEqual([667, 667, 666])
})

test("a note's title is its first heading, else its file's name", () => {
  expect(titleOf('Intro\n\n## Plans for spring ##\n', 'notes/a.md')).toBe('Plans for spring')
  expect(titleOf('---\ntitle: x\n---\nNo heading here.', 'people/Ada Lovelace.md')).toBe(
    'Ada Lovelace',
  )
})
