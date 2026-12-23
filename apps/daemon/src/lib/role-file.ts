// From 0.99.0 (BAZ-152) what an Agent does and the rules it works by are in ROLE.md, beside SOUL.md
// (who it is) and IDENTITY.md (its name and look), so that its teammates can read what it does
// without reading who it is. At each start the daemon moves out of the SOUL.md of every Agent and
// template that has no ROLE.md yet the two parts Bazilion wrote there with fixed markers: the role
// at its top (`# Your role`, up to the `---` line after it) and each `## How you work` section. The
// rest stays. A SOUL.md that is a shipped default becomes today's; in one that is not, the
// default's own paragraphs that said the role was there are brought up to date, and nothing else.
// The files as they were are copied under upgrades/ first. ROLE.md is written before SOUL.md, so a
// start cut short between the two leaves the role in both files rather than in neither; a home
// that has a ROLE.md is not touched again.

import { createHash } from 'node:crypto'
import {
  copyFileSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { DEFAULT_SOUL, type Paths } from '../core/index.ts'
import { splitRole } from './soul-only.ts'

/** sha256 of every SOUL.md Bazilion shipped as the default until 0.98, trimmed. */
const SHIPPED_SOULS = new Set([
  'fadf0309e68ba79e1f7038e21df9b9553c21a37a6e78375bc4883dbcda007a73',
  '74147cc4e3f7bc618a3dc1caf03cf18f869c92dbcb6664b7d043f034b85f2b40',
  'c8094265be65d6bacd4dedc459616a20db8f705c9d14e5877f3cc383c9feb410',
  'ba075f4b9e1cf2b73b09419c7b31ec504b62afc4c0bdae9cdf6d185d9ace3706',
])

const RULES_HEADING = '## How you work'

/**
 * The paragraphs of the default SOUL.md of 0.67.0 to 0.98 that said it held the role and the
 * rules, and the heading that is now `## Voice`, each with what today's default says instead.
 */
const OUTDATED: Array<[string, string]> = [
  [
    `This is who you are and how you work: your personality, your boundaries and the
rules you keep. It doesn't change between sessions unless you or the human change
it. Edit it freely to make this agent yours.`,
    between('This is who you are', '\n\n## Core truths'),
  ],
  [
    '## Vibe\n- Concise when a sentence will do; thorough when the problem earns it.',
    between('## Voice\n', '\n- Not corporate.'),
  ],
  [
    `Each session you wake up fresh — no memory of the last one. These *are* your
memory: SOUL.md (this, who you are and how you work), IDENTITY.md (your name and
look), the Team's USER.md (who you help), plus the team memory store. Keep them
current and future-you will thank present-you.`,
    DEFAULT_SOUL.slice(DEFAULT_SOUL.indexOf('Each session you wake up fresh')).trim(),
  ],
]

/** Today's default SOUL.md from where `start` is to where `end` begins. */
function between(start: string, end: string): string {
  const from = DEFAULT_SOUL.indexOf(start)
  const to = DEFAULT_SOUL.indexOf(end, from)
  if (from < 0 || to < 0) throw new Error(`the default SOUL.md has no "${start.trim()}"`)
  return DEFAULT_SOUL.slice(from, to)
}

const normal = (text: string) => text.replace(/\r\n/g, '\n').trim()
const isShipped = (text: string) =>
  SHIPPED_SOULS.has(createHash('sha256').update(normal(text)).digest('hex'))

/**
 * `soulText` split in two: what stays in SOUL.md and what ROLE.md holds (the role it starts with,
 * then each `## How you work` section). A section runs to the next heading of its level or above;
 * a `#` line inside a fenced block is no heading.
 */
export function roleOutOfSoul(soulText: string): { soul: string; role: string } {
  const { role, rest } = splitRole(soulText)
  const rules: string[] = []
  const kept: string[] = []
  let inRules = false
  let fence: string | null = null
  for (const line of rest.split('\n')) {
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1]
    if (marker && (fence === null || marker.startsWith(fence))) {
      fence = fence === null ? marker : null
    } else if (fence === null && /^#{1,2} /.test(line)) {
      inRules = line.trimEnd() === RULES_HEADING
    }
    ;(inRules ? rules : kept).push(line)
  }
  const stays = normal(kept.join('\n'))
  const soul =
    !stays || isShipped(stays)
      ? DEFAULT_SOUL
      : `${OUTDATED.reduce((text, [old, now]) => text.replace(old, now), stays)}\n`
  const roleText = [role, normal(rules.join('\n'))].filter(Boolean).join('\n\n')
  return { soul, role: roleText ? `${roleText}\n` : '' }
}

/** What is at `path`, without following a link: null when nothing is. */
function entry(path: string): 'file' | 'other' | null {
  try {
    return lstatSync(path).isFile() ? 'file' : 'other'
  } catch {
    return null
  }
}

function replace(path: string, content: string): void {
  writeFileSync(`${path}.tmp`, content)
  renameSync(`${path}.tmp`, path)
}

/**
 * Give one home or template its ROLE.md, out of its SOUL.md; true when its SOUL.md changed, false
 * when it already had one or nothing moved.
 */
function splitIn(dir: string, keep: () => string): boolean {
  const rolePath = join(dir, 'ROLE.md')
  if (entry(rolePath) !== null) return false
  // Its AGENTS.md and TOOLS.md go into SOUL.md first (`soul-only.ts`), at a start that can move them.
  if (['AGENTS.md', 'TOOLS.md'].some((file) => entry(join(dir, file)) !== null)) return false
  const soulPath = join(dir, 'SOUL.md')
  const kind = entry(soulPath)
  if (kind === 'other') throw new Error(`${soulPath} is not a regular file`)
  const soul = kind === 'file' ? readFileSync(soulPath, 'utf8') : ''
  const next = soul ? roleOutOfSoul(soul) : { soul, role: '' }
  const changed = next.soul !== soul
  if (changed) {
    const copy = keep()
    mkdirSync(copy, { recursive: true })
    copyFileSync(soulPath, join(copy, 'SOUL.md'))
  }
  replace(rolePath, next.role)
  if (changed) replace(soulPath, next.soul)
  return changed
}

function directories(root: string): string[] {
  try {
    return readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
  } catch {
    return []
  }
}

/**
 * Give every Agent and template a ROLE.md out of its SOUL.md, keeping each SOUL.md that changes as
 * it was under `upgrades/role-files-<time>/`. One that cannot be split is reported and left as it
 * is, to be tried again at the next start.
 */
export function moveRoleOutOfSoul(paths: Paths): void {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const keptAt = join(paths.upgradesDir, `role-files-${stamp}`)
  const moved = { agents: 0, templates: 0 }
  for (const [kind, root, label] of [
    ['agents', paths.agentsDir, 'Agent'],
    ['templates', paths.profilesDir, 'Agent template'],
  ] as const) {
    for (const id of directories(root)) {
      try {
        if (
          splitIn(join(root, id), () => join(keptAt, kind === 'agents' ? 'agents' : 'profiles', id))
        ) {
          moved[kind] += 1
        }
      } catch (error) {
        console.warn(
          `bazilion could not move the ${label} ${id}'s role out of its SOUL.md: ` +
            `${(error as Error).message}. Its SOUL.md stays as it is, still in its instructions: ` +
            'replace a link among SOUL.md and ROLE.md with the file it points to, and restart ' +
            'Bazilion to move it.',
        )
      }
    }
  }
  if (moved.agents + moved.templates > 0) {
    console.log(
      `bazilion moved the role and rules out of SOUL.md into ROLE.md for ${moved.agents} Agent(s) ` +
        `and ${moved.templates} Agent template(s); each SOUL.md as it was is kept at ${keptAt}`,
    )
  }
}
