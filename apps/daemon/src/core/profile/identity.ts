import { readFileSync } from 'node:fs'
import type { AgentIdentityFile } from '@bazilion/api-types'
import { DEFAULT_IDENTITY } from './templates.ts'

const IDENTITY_PLACEHOLDER_VALUES = new Set([
  'pick something you like',
  'ai? robot? familiar? ghost in the machine? something weirder?',
  'how do you come across? sharp? warm? chaotic? calm?',
  'your signature - pick one that feels right',
  'an http(s) url or data uri - optional',
])

function normalizeIdentityValue(value: string): string {
  let normalized = value.trim()
  normalized = normalized.replace(/^[*_]+|[*_]+$/g, '').trim()
  if (normalized.startsWith('(') && normalized.endsWith(')')) {
    normalized = normalized.slice(1, -1).trim()
  }
  normalized = normalized.replace(/[\u2013\u2014]/g, '-')
  normalized = normalized.replace(/\s+/g, ' ').toLowerCase()
  return normalized
}

function isIdentityPlaceholder(value: string): boolean {
  return IDENTITY_PLACEHOLDER_VALUES.has(normalizeIdentityValue(value))
}

const IDENTITY_FIELDS = ['name', 'emoji', 'creature', 'vibe', 'theme', 'avatar'] as const

/** The field a line of IDENTITY.md gives, such as `- **Name:** Ada`; null for any other line. */
function identityField(
  line: string,
): { field: (typeof IDENTITY_FIELDS)[number]; value: string } | null {
  const cleaned = line.trim().replace(/^\s*-\s*/, '')
  const colonIndex = cleaned.indexOf(':')
  if (colonIndex === -1) return null
  const label = cleaned.slice(0, colonIndex).replace(/[*_]/g, '').trim().toLowerCase()
  const field = IDENTITY_FIELDS.find((known) => known === label)
  if (!field) return null
  const value = cleaned
    .slice(colonIndex + 1)
    .replace(/^[*_]+|[*_]+$/g, '')
    .trim()
  return { field, value }
}

export function parseIdentityMarkdown(content: string): AgentIdentityFile {
  const identity: AgentIdentityFile = {}
  for (const line of content.split(/\r?\n/)) {
    const given = identityField(line)
    if (given?.value && !isIdentityPlaceholder(given.value)) identity[given.field] = given.value
  }
  return identity
}

const TEMPLATE_LINES = DEFAULT_IDENTITY.split('\n').filter(Boolean)
const TEMPLATE_TITLE = TEMPLATE_LINES[0]

/** What the template says about filling it in: its words, not its title or its fields. */
const TEMPLATE_INSTRUCTIONS = new Set([
  ...TEMPLATE_LINES.filter((line) => line !== TEMPLATE_TITLE && !identityField(line)),
  // The first releases' template said it in one line.
  'Fill this in during your first conversation. Make it yours.',
])

/**
 * What an IDENTITY.md says of its Agent: the file without the fields still at their placeholders
 * and without the template's words on filling it in. Null when that leaves nothing said: the
 * template's title, and fields with nothing after them.
 */
export function filledIdentity(content: string): string | null {
  const lines = content
    .split(/\r?\n/)
    .filter((line) => !TEMPLATE_INSTRUCTIONS.has(line.trimEnd()))
    .flatMap((line, at, all) => {
      if (!isIdentityPlaceholder(identityField(line)?.value ?? '')) return [line]
      // Words on the line below are the field's, and need its name.
      const below = all[at + 1] ?? ''
      return below.trim() && !identityField(below) ? [line.replace(/(:\**).*/, '$1')] : []
    })
  const says = (line: string) =>
    line.trim() !== '' && line.trimEnd() !== TEMPLATE_TITLE && identityField(line)?.value !== ''
  if (!lines.some(says)) return null
  return lines
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export function identityHasValues(identity: AgentIdentityFile): boolean {
  return Boolean(
    identity.name ||
      identity.emoji ||
      identity.theme ||
      identity.creature ||
      identity.vibe ||
      identity.avatar,
  )
}

export function loadIdentityFromFile(path: string): AgentIdentityFile | null {
  let content: string
  try {
    content = readFileSync(path, 'utf8')
  } catch {
    return null
  }
  const parsed = parseIdentityMarkdown(content)
  return identityHasValues(parsed) ? parsed : null
}

/** What an Agent that adds a teammate gives it to be (`agent_create`): IDENTITY.md's fields. */
export interface GivenIdentity {
  creature: string
  vibe: string
  emoji: string
}

/** One grapheme that is an emoji: a pictograph, a flag (two regional indicators) or a keycap. */
function isOneEmoji(text: string): boolean {
  const graphemes = [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)]
  return graphemes.length === 1 && /\p{Extended_Pictographic}|\p{Regional_Indicator}|⃣/u.test(text)
}

/** Why `identity` cannot be written into an IDENTITY.md, or null. Each field is one line. */
export function givenIdentityProblem(identity: GivenIdentity): string | null {
  for (const field of ['creature', 'vibe', 'emoji'] as const) {
    const value = identity[field].trim()
    if (!value) return `"${field}" is required`
    // A line of its own in IDENTITY.md: another line would be another field (a Name, say).
    if (/[\r\n]/.test(value)) return `"${field}" is one line`
  }
  if (!isOneEmoji(identity.emoji.trim())) return '"emoji" is one emoji, such as 🦉'
  return null
}

/** The IDENTITY.md of an Agent named `name` that was given `identity` when it was added. */
export function identityMarkdown(name: string, identity: GivenIdentity): string {
  return [
    '# IDENTITY.md — Who Am I?',
    '',
    `- **Name:** ${name}`,
    `- **Creature:** ${identity.creature.trim()}`,
    `- **Vibe:** ${identity.vibe.trim()}`,
    `- **Emoji:** ${identity.emoji.trim()}`,
    '',
  ].join('\n')
}

/** A Name line, as `parseIdentityMarkdown` reads one: the label with its marks, then the value. */
const NAME_LINE = /^(\s*(?:-\s*)?[*_]*\s*name\s*[*_]*\s*:[*_]*)(.*)$/i

/**
 * `content` with the Name it gives replaced by `name`: an Agent's name is its own, never the one
 * in its template's IDENTITY.md (a template saved from an Agent keeps that Agent's). A Name still
 * a placeholder is left for the first conversation to fill.
 */
export function withOwnName(content: string, name: string): string {
  return content.replace(/^.*$/gm, (line) => {
    const match = NAME_LINE.exec(line)
    if (!match) return line
    const value = (match[2] ?? '')
      .trim()
      .replace(/^[*_]+|[*_]+$/g, '')
      .trim()
    if (!value || isIdentityPlaceholder(value)) return line
    return `${match[1]} ${name}`
  })
}
