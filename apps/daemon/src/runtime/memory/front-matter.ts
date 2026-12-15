// A note's front matter as fields to search by. People and Agents write it plain (`status: open`);
// qmd reads only the fields under `qmd: metadata:`. What qmd indexes of a note is the note with its
// plain fields also given in qmd's form, on the line of the first field, and every other line of
// the front matter kept as a comment: the same lines in the same places, so that a line qmd finds
// is the note's line. The file itself is never changed.
import type { DocumentProcessor, MetadataValue } from '@tobilu/qmd'
import { parse } from 'yaml'

/**
 * The name qmd gives the one document made of each note: qmd keeps it under the note's path,
 * `<note path>/<this>`.
 */
export const INDEXED_NOTE = 'note.md'

/** The opening line of front matter, and the line that closes it, as qmd reads them. */
const OPENING = /^﻿?---[ \t]*\r?$/
const CLOSING = /^(?:---|\.\.\.)[ \t]*\r?$/

/**
 * What qmd keeps of a note's fields: its `METADATA_LIMITS` (qmd 2.9.0's `dist/metadata.js`, which
 * the package does not export). Past any of them qmd keeps none of the note's fields; the memory
 * tests check these against qmd itself.
 */
const QMD_LIMITS = { keys: 64, keyBytes: 128, textLength: 1024, listLength: 128 }

/** A field's name qmd keeps. */
function storableKey(key: string): boolean {
  return (
    key.length > 0 &&
    Buffer.byteLength(key, 'utf-8') <= QMD_LIMITS.keyBytes &&
    // biome-ignore lint/suspicious/noControlCharactersInRegex: qmd refuses names holding them.
    !/[\u0000-\u001f\u007f]/.test(key)
  )
}

/** A value qmd keeps: a string, a finite number, a boolean, or a list of one kind of them. */
function storable(value: unknown): MetadataValue | undefined {
  if (typeof value === 'string') return value.length <= QMD_LIMITS.textLength ? value : undefined
  if (typeof value === 'boolean') return value
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
  if (!Array.isArray(value) || value.length === 0 || value.length > QMD_LIMITS.listLength) {
    return undefined
  }
  const kind = typeof value[0]
  if (!['string', 'number', 'boolean'].includes(kind)) return undefined
  if (!value.every((item) => typeof item === kind && storable(item) !== undefined)) return undefined
  return value as MetadataValue
}

/**
 * The fields of a note's front matter that can be searched by: its top-level ones, as many as qmd
 * keeps, with a name and a value qmd keeps. A field holding anything else (a mapping, nothing, a
 * mixed list, a text too long) is left out alone, since qmd refuses every field of a note when one
 * of them is one it does not keep.
 */
export function frontMatterFields(text: string): Record<string, MetadataValue> {
  const lines = text.split('\n')
  const end = closingLine(lines)
  if (end === undefined) return {}
  let parsed: unknown
  try {
    parsed = parse(lines.slice(1, end).join('\n'))
  } catch {
    return {}
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {}
  const fields: Record<string, MetadataValue> = {}
  let count = 0
  for (const [key, value] of Object.entries(parsed)) {
    if (count === QMD_LIMITS.keys) break
    const kept = storableKey(key) ? storable(value) : undefined
    if (kept === undefined) continue
    Object.defineProperty(fields, key, { value: kept, enumerable: true })
    count += 1
  }
  return fields
}

/** The index of the line that closes the note's front matter, when it opens with some. */
function closingLine(lines: readonly string[]): number | undefined {
  if (!OPENING.test(lines[0] ?? '')) return undefined
  const end = lines.findIndex((line, index) => index > 0 && CLOSING.test(line))
  return end > 1 ? end : undefined
}

/**
 * What an excerpt of a note is cut from, and the index of its first line in the note: the text
 * under the note's front matter, from its first line that holds something. The fields are what a
 * search filters by, and their lines say nothing of what the note is about (`--- status: open
 * ---`); a note that holds nothing else gives them alone, without the lines around them.
 */
export function excerptText(text: string): { text: string; from: number } {
  const lines = text.split('\n')
  const end = closingLine(lines)
  if (end === undefined) return { text, from: 0 }
  const from = lines.findIndex((line, index) => index > end && line.trim() !== '')
  return from < 0
    ? { text: lines.slice(1, end).join('\n'), from: 1 }
    : { text: lines.slice(from).join('\n'), from }
}

/** What qmd indexes of a note: see the top of this file. */
export function indexedNote(text: string): string {
  const lines = text.split('\n')
  const end = closingLine(lines)
  if (end === undefined) return text
  // A note that already speaks qmd's form is indexed as it is.
  if (/^qmd\s*:/m.test(lines.slice(1, end).join('\n'))) return text
  const fields = frontMatterFields(text)
  if (Object.keys(fields).length === 0) return text
  // JSON is YAML: one line holds every field, and the line it takes keeps its own text after #.
  const qmd = `qmd: ${JSON.stringify({ metadata: fields })}`
  const kept = lines.map((line, index) => {
    if (index === 1) return `${qmd} # ${line}`
    if (index > 1 && index < end) return `# ${line}`
    return line
  })
  return kept.join('\n')
}

/** qmd's step that turns each note into what it indexes. */
export const frontMatterProcessor: DocumentProcessor = {
  // Changes whenever what `indexedNote` makes changes, so that qmd makes every note again.
  fingerprint: 'bazilion-front-matter-1',
  async process(input) {
    const text = new TextDecoder().decode(input.bytes)
    return [{ key: INDEXED_NOTE, markdown: indexedNote(text) }]
  },
}
