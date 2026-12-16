// Register a team: pick a slug, materialize `~/.bazilion/teams/<slug>/`
// (real dir or symlink), insert the row.
//
// Two modes:
//   - default: creates a real directory at `paths.teamDir(slug)`.
//   - `--link <target>`: creates a symlink at `paths.teamDir(slug)` →
//     `<target>`. The link target must exist and be a directory — that's
//     the "I want my agents working on my existing project tree" path.
//
// Slug = the row's id. Names are humanized labels separate from the slug;
// callers may pass `name` explicitly or let it default to the slug.

import { existsSync, mkdirSync, rmSync, statSync, symlinkSync } from 'node:fs'
import { resolve } from 'node:path'
import type { Team, TeamPolicyMode } from '@bazilion/api-types'
import type { BazilionDb } from '../db/client.ts'
import { DomainError } from '../errors.ts'
import type { Paths } from '../paths.ts'
import { validateSlug } from '../profile/validate.ts'
import * as teamRepo from '../repos/teams.ts'
import { checkedTeamName, freeTeamName } from './name.ts'
import { removeSlot } from './slot.ts'

export interface RegisterTeamInput {
  /** Slug. Becomes the row id AND the directory name under `teams/`. */
  id: string
  /**
   * What it is called: one line, no other Team's name (team/name.ts). Defaults to `id`, or
   * `id 2`… when another Team is called that.
   */
  name?: string
  /**
   * If set, materialize `paths.teamDir(id)` as a symlink to this absolute
   * path instead of as a real directory. Target must exist and be a dir.
   */
  link?: string
  /** The notes about the human the Team starts with; none by default. */
  userMd?: string
  policyMode?: TeamPolicyMode
  /** Whether its Agents are told About you; they are unless this says no. */
  readsAboutYou?: boolean
}

export function registerTeam(db: BazilionDb, input: RegisterTeamInput, paths: Paths): Team {
  validateSlug(input.id)

  if (teamRepo.get(db, input.id, paths)) {
    throw new DomainError(400, `team already registered: ${input.id}`)
  }
  // A name given is checked; one left out, or blank, is the id, numbered when another Team has it.
  const name = input.name?.trim() ? checkedTeamName(db, input.name) : freeTeamName(db, input.id)

  const slot = paths.teamDir(input.id)
  if (existsSync(slot)) {
    throw new DomainError(400, `team slot already on disk at ${slot} (move or remove it first)`)
  }
  // A new Team starts with a memory of its own, never with notes another Team left.
  const memory = paths.teamMemoryDir(input.id)
  if (existsSync(memory)) {
    throw new DomainError(400, `team memory already on disk at ${memory} (move or remove it first)`)
  }

  // Make sure the parent `teams/` dir exists — the daemon's bootstrap creates
  // it but tests sometimes resolve a custom $BAZILION_HOME without going
  // through bootstrap.
  mkdirSync(paths.teamsDir, { recursive: true })

  if (input.link) {
    const target = resolve(input.link)
    if (!existsSync(target)) {
      throw new DomainError(400, `--link target does not exist: ${target}`)
    }
    if (!statSync(target).isDirectory()) {
      throw new DomainError(400, `--link target is not a directory: ${target}`)
    }
    // A junction on Windows, which needs no administrator (Linux and macOS make a plain link).
    symlinkSync(target, slot, 'junction')
  } else {
    mkdirSync(slot, { recursive: true })
  }

  // Its memory is in the home, not in its folder (`Paths.memoryDir`).
  mkdirSync(memory, { recursive: true })

  try {
    return db.raw.transaction(() => {
      return teamRepo.insert(
        db,
        {
          id: input.id,
          name,
          ...(input.userMd ? { userMd: input.userMd } : {}),
          ...(input.policyMode ? { policyMode: input.policyMode } : {}),
          ...(input.readsAboutYou === false ? { readsAboutYou: false } : {}),
        },
        paths,
      )
    })()
  } catch (error) {
    // Remove only the canonical slot: for linked Teams the link itself, never its target.
    removeSlot(slot)
    rmSync(memory, { recursive: true, force: true })
    throw error
  }
}
