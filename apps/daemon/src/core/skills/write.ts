// A skill an Agent writes for itself (BAZ-104): one SKILL.md in the library, in the format of
// the imported ones and scanned as they are, recorded as that Agent's and attached to it, so
// its next turn's instructions hold it. Nobody is asked first: the owner reads, edits, detaches
// or deletes it afterwards (Manage → Skills).
//
// What it must never do is reach another Agent: a skill is its author's alone until the owner
// attaches it elsewhere, and from then on it is the owner's to change. So an Agent writes only
// where nothing is, or over a skill it wrote that nobody else has, and never under a name
// another Agent or a template points at.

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
import { windowsNameProblem } from '../windows-names.ts'
import { parseSkillContent } from './parse.ts'
import { scanSkillContent } from './scan.ts'

/** A name the library can keep as a folder, and an Agent can say back: `deploy-the-site`. */
const WRITTEN_SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

/** Characters no text has: they hide what a terminal or a page shows of a skill. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it finds.
const CONTROL_CHARACTER = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u2028\u2029]/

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
 * SKILL.md as the library keeps it: the frontmatter imported skills have, then the body. The
 * description is one line, however long: folded or broken, the scan would read it in pieces.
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

/**
 * What is at the skill's place, for this Agent. `writer` is the Agent the library says wrote
 * it, and whether that Agent is still there.
 */
function placeOf(
  paths: Paths,
  name: string,
  authorId: string,
  writer: { id: string; gone: boolean } | null,
): Place {
  const dir = join(paths.skillsDir, name)
  // A folder whose name differs only by case is another skill's, and on a disk that does not
  // tell the two apart (macOS) it is this very place.
  const sameButCase = readdirSync(paths.skillsDir, { withFileTypes: true }).some(
    (entry) => entry.name !== name && entry.name.toLowerCase() === name.toLowerCase(),
  )
  if (sameButCase) return 'taken'
  const there = lstatSync(dir, { throwIfNoEntry: false })
  if (!there) return 'free'
  // A link, a file: not a skill's folder, and nothing to write into or through.
  if (!there.isDirectory()) return 'taken'
  // A skill this Agent wrote, also one whose last write was cut short before its file was there.
  if (writer?.id === authorId) return 'own'
  const unfinished = readdirSync(dir).every((entry) => PARTIAL.test(entry))
  // Another Agent's. One whose first write was cut short stays its author's to finish, unless
  // that Agent is gone: nobody could then write or remove it.
  if (writer && !(unfinished && writer.gone)) return 'taken'
  // A folder a cut-short first write left, with nothing of a skill in it yet.
  return unfinished ? 'free' : 'taken'
}

export function writeAgentSkill(
  db: BazilionDb,
  paths: Paths,
  author: { id: string; name: string },
  input: WriteAgentSkillInput,
): WrittenSkill {
  const name = input.name.trim()
  // One line, whatever was given: a description is read by its line, in lists and by the scan.
  const description = input.description.trim().replace(/\s+/g, ' ')
  if (!WRITTEN_SKILL_NAME.test(name)) {
    throw new DomainError(
      400,
      'A skill name is lowercase letters and digits, with single hyphens between words: "deploy-the-site".',
    )
  }
  // It names a folder in the home.
  const problem = windowsNameProblem(name)
  if (problem) throw new DomainError(400, `A skill cannot be named ${name}: ${problem}.`)
  if (!description) throw new DomainError(400, 'A skill needs a description: when to use it.')
  if (!input.body.trim()) throw new DomainError(400, 'A skill needs a body: how to do it.')
  if (CONTROL_CHARACTER.test(input.description) || CONTROL_CHARACTER.test(input.body)) {
    throw new DomainError(
      400,
      'A skill is plain text: its description or body has a control character. Write it without.',
    )
  }

  const dir = join(paths.skillsDir, name)
  mkdirSync(paths.skillsDir, { recursive: true })
  const writtenBy = skillMetaRepo.get(db, name)?.writtenBy ?? null
  const place = placeOf(
    paths,
    name,
    author.id,
    writtenBy === null
      ? null
      : { id: writtenBy, gone: agentRepo.get(db, writtenBy)?.id !== writtenBy },
  )
  if (place === 'taken') {
    throw new DomainError(
      400,
      `There is already a skill named "${name}", and it is not one you wrote. Choose another name.`,
    )
  }
  const created = place === 'free'
  // Whoever else the name reaches would be told what this Agent writes. A name that is nobody's
  // skill can be pointed at all the same: left attached to an Agent after its skill was
  // removed, or named by a template. And a skill of its own that the owner gave to other
  // Agents is the owner's to change from then on.
  if (agentRepo.skillAttachedToOthers(db, name, author.id) || profileRepo.choosesSkill(db, name)) {
    throw new DomainError(
      400,
      created
        ? `The name "${name}" is in use: another Agent or a template has a skill of that name attached, though it is not in the library now. Choose another name.`
        : `Your skill "${name}" is attached to other Agents or named by a template now, so only the human changes it. Tell them what should change, or write your version under another name.`,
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
  const partial = partialFile(dir)
  try {
    writePartial(dir, raw)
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
    rmSync(partial, { force: true })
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
