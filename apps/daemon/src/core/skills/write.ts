// A skill an Agent writes for itself (BAZ-104): one SKILL.md in the library, in the format of
// the imported ones and scanned as they are, recorded as that Agent's and attached to it, so
// its next turn's instructions hold it. Nobody is asked first: the owner reads, edits, detaches
// or deletes it afterwards (Manage → Skills).
//
// What it must never do is reach another Agent: a skill is its author's alone until the owner
// attaches it elsewhere. So an Agent writes only where nothing is, or over a skill it wrote,
// and never under a name another Agent or a template already points at.

import {
  lstatSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import type { SkillScanFinding } from '@bazilion/api-types'
import { stringify as stringifyYaml } from 'yaml'
import type { BazilionDb } from '../db/client.ts'
import { DomainError } from '../errors.ts'
import type { Paths } from '../paths.ts'
import * as agentRepo from '../repos/agents.ts'
import * as profileRepo from '../repos/profiles.ts'
import * as skillMetaRepo from '../repos/skillMeta.ts'
import { parseSkillContent } from './parse.ts'
import { scanSkillContent } from './scan.ts'

/** A name the library can keep as a folder, and an Agent can say back: `deploy-the-site`. */
const WRITTEN_SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

/** Characters no text has: they hide what a terminal or a page shows of a skill. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it finds.
const CONTROL_CHARACTER = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/

/** A SKILL.md being written, before it takes its place. */
const PARTIAL = /^SKILL\.md\.\d+\.partial$/

export interface WriteAgentSkillInput {
  name: string
  description: string
  body: string
}

export interface WrittenSkill {
  name: string
  /** False when the Agent rewrote a skill it had written before. */
  created: boolean
  /** Whether the Agent has it attached: a skill the owner detached stays detached. */
  attached: boolean
  bytes: number
}

/** The scan stopped the skill: nothing was saved. */
export class SkillScanRefusedError extends DomainError {
  readonly findings: SkillScanFinding[]
  constructor(name: string, findings: SkillScanFinding[]) {
    super(
      400,
      `The skill "${name}" was not saved: its text has what the skill scan stops. ${findings
        .map((finding) => `Line ${finding.line ?? '?'}: ${finding.message}`)
        .join(
          ' ',
        )} Write it without that, or tell the human, who can save it despite the findings.`,
    )
    this.findings = findings
  }
}

/**
 * SKILL.md as the library keeps it: the frontmatter imported skills have, then the body. A long
 * description stays on its line: folded, the scan would read it in pieces.
 */
export function composeSkill(input: WriteAgentSkillInput): string {
  const frontmatter = stringifyYaml(
    { name: input.name, description: input.description },
    { lineWidth: 0 },
  )
  return `---\n${frontmatter}---\n\n${input.body.trim()}\n`
}

const partialFile = (dir: string) => join(dir, `SKILL.md.${process.pid}.partial`)

/** Write `raw` beside the skill's SKILL.md, never through a link left there. */
function writePartial(dir: string, raw: string): string {
  const partial = partialFile(dir)
  rmSync(partial, { force: true })
  writeFileSync(partial, raw, { flag: 'wx', mode: 0o644 })
  return partial
}

/** Write `raw` as the skill's SKILL.md in one step, never through a link left at its place. */
export function writeSkillFile(dir: string, raw: string): void {
  const partial = writePartial(dir, raw)
  try {
    renameSync(partial, join(dir, 'SKILL.md'))
  } catch (error) {
    rmSync(partial, { force: true })
    throw error
  }
}

type Place = 'free' | 'own' | 'taken'

/** What is at the skill's place, for this Agent; `writtenBy` is who the library says wrote it. */
function placeOf(dir: string, writtenBy: string | null, authorId: string): Place {
  const there = lstatSync(dir, { throwIfNoEntry: false })
  if (!there) return 'free'
  // A link, a file: not a skill's folder, and nothing to write into or through.
  if (!there.isDirectory()) return 'taken'
  // A skill this Agent wrote, also one whose last write was cut short before its file was there.
  if (writtenBy === authorId) return 'own'
  // Another Agent's, also when its file is not there yet.
  if (writtenBy !== null) return 'taken'
  // A folder a cut-short first write left, with nothing of a skill in it yet.
  return readdirSync(dir).every((entry) => PARTIAL.test(entry)) ? 'free' : 'taken'
}

export function writeAgentSkill(
  db: BazilionDb,
  paths: Paths,
  author: { id: string; name: string },
  input: WriteAgentSkillInput,
): WrittenSkill {
  const name = input.name.trim()
  const description = input.description.trim()
  if (!WRITTEN_SKILL_NAME.test(name)) {
    throw new DomainError(
      400,
      'A skill name is lowercase letters and digits, with single hyphens between words: "deploy-the-site".',
    )
  }
  if (!description) throw new DomainError(400, 'A skill needs a description: when to use it.')
  if (!input.body.trim()) throw new DomainError(400, 'A skill needs a body: how to do it.')
  if (CONTROL_CHARACTER.test(description) || CONTROL_CHARACTER.test(input.body)) {
    throw new DomainError(
      400,
      'A skill is plain text: its description or body has a control character. Write it without.',
    )
  }

  const dir = join(paths.skillsDir, name)
  const place = placeOf(dir, skillMetaRepo.get(db, name)?.writtenBy ?? null, author.id)
  if (place === 'taken') {
    throw new DomainError(
      400,
      `There is already a skill named "${name}", and it is not one you wrote. Choose another name.`,
    )
  }
  const created = place === 'free'
  // A name that is nobody's skill can still be pointed at: left attached to an Agent after its
  // skill was removed, or named by a template. A skill written under it would be theirs too.
  if (
    created &&
    (agentRepo.skillAttachedToOthers(db, name, author.id) || profileRepo.choosesSkill(db, name))
  ) {
    throw new DomainError(
      400,
      `The name "${name}" is in use: another Agent or a template has a skill of that name attached, though it is not in the library now. Choose another name.`,
    )
  }

  const raw = composeSkill({ name, description, body: input.body })
  // What is saved must read back as a skill.
  parseSkillContent(raw)
  const findings = scanSkillContent(raw)
  if (findings.length > 0) throw new SkillScanRefusedError(name, findings)

  // The text beside its place, then the record of whose it is, then the text in its place: cut
  // short at any point, there is never a skill in the library that nobody is known to have
  // written, which a template that takes all skills would hand to new Agents.
  mkdirSync(dir, { recursive: true })
  let partial: string | null = null
  try {
    partial = writePartial(dir, raw)
    db.raw.transaction(() => {
      skillMetaRepo.recordWritten(db, { name, agentId: author.id, agentName: author.name })
      // A new skill is its author's from the next turn. One it rewrites stays as the owner left
      // it: detached, if they detached it.
      if (created) agentRepo.attachSkill(db, author.id, name)
    })()
    try {
      renameSync(partial, join(dir, 'SKILL.md'))
    } catch (error) {
      if (created) {
        db.raw.transaction(() => {
          agentRepo.detachSkill(db, author.id, name)
          skillMetaRepo.remove(db, name)
        })()
      }
      throw error
    }
  } catch (error) {
    if (partial) rmSync(partial, { force: true })
    // A folder made for a skill that was not saved goes again; one that holds anything stays.
    if (created) {
      try {
        rmdirSync(dir)
      } catch {}
    }
    throw error
  }
  const attached = agentRepo.listAttachedSkills(db, author.id).includes(name)
  return { name, created, attached, bytes: Buffer.byteLength(raw, 'utf8') }
}
