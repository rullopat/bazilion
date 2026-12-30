// A note's front matter as fields to search by. People and Agents write it plain, in the block
// between `---` lines at a note's top (`status: open`). The index keeps each field beside the
// note; the file itself is never changed.
import { parse } from 'yaml'
import { frontMatterEnd } from './pieces.ts'

/** A value a search can filter by: a text, a finite number or true/false. */
export type FieldValue = string | number | boolean
export type NoteFields = Record<string, FieldValue | FieldValue[]>

function plainValue(value: unknown): value is FieldValue {
  return (
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value))
  )
}

/**
 * The fields of a note's front matter that can be searched by: its top-level ones that hold a
 * text, a number, true or false, or a list of them. A field holding anything else (a mapping,
 * nothing) is left out alone.
 */
export function noteFields(text: string): NoteFields {
  const lines = text.split('\n')
  const end = frontMatterEnd(lines)
  if (end === undefined) return {}
  let parsed: unknown
  try {
    parsed = parse(lines.slice(1, end).join('\n'))
  } catch {
    return {}
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {}
  const fields: NoteFields = {}
  for (const [key, value] of Object.entries(parsed)) {
    if (key === '') continue
    const kept = plainValue(value)
      ? value
      : Array.isArray(value) && value.length > 0 && value.every(plainValue)
        ? value
        : undefined
    // Defined, not assigned: a field may be named `__proto__`.
    if (kept !== undefined) Object.defineProperty(fields, key, { value: kept, enumerable: true })
  }
  return fields
}

/**
 * What an excerpt of a note is cut from, and the index of its first line in the note: the text
 * under the note's front matter, from its first line that holds something. The fields are what a
 * search filters by, and their lines say nothing of what the note is about (`--- status: open
 * ---`); a note that holds nothing else gives them alone, without the lines around them.
 */
export function excerptText(text: string): { text: string; from: number } {
  const lines = text.split('\n')
  const end = frontMatterEnd(lines)
  if (end === undefined) return { text, from: 0 }
  const from = lines.findIndex((line, index) => index > end && line.trim() !== '')
  return from < 0
    ? { text: lines.slice(1, end).join('\n'), from: 1 }
    : { text: lines.slice(from).join('\n'), from }
}
