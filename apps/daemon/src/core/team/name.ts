// What a Team may be called: one line of text (teamNameProblem), and no other Team's name,
// whatever its case. A name given is checked on making a Team, from a Team template too, and on
// renaming one; a Team made without one takes a free name instead, so that it is never refused
// for a name nobody chose (first run's Default Team, a Team template spawned from Telegram).

import { teamNameProblem } from '@bazilion/api-types'
import type { BazilionDb } from '../db/client.ts'
import { DomainError } from '../errors.ts'
import * as teamRepo from '../repos/teams.ts'

/** `name` as the Team is to be called (trimmed); refused when it cannot be, or is taken. */
export function checkedTeamName(db: BazilionDb, name: string, exceptId?: string): string {
  const problem = teamNameProblem(name)
  if (problem) throw new DomainError(400, problem)
  const trimmed = name.trim()
  if (teamRepo.nameTaken(db, trimmed, exceptId)) {
    throw new DomainError(409, `A Team is already named ${trimmed}: choose another name.`)
  }
  return trimmed
}

/** `base`, or `base 2`, `base 3`…: the first name no Team has, whatever its case. */
export function freeTeamName(db: BazilionDb, base: string): string {
  if (!teamRepo.nameTaken(db, base)) return base
  let suffix = 2
  while (teamRepo.nameTaken(db, `${base} ${suffix}`)) suffix++
  return `${base} ${suffix}`
}

/** Call the Team `name`. Its id, folder and everything that names it by id stay as they are. */
export function renameTeam(db: BazilionDb, id: string, name: string): void {
  teamRepo.setName(db, id, checkedTeamName(db, name, id))
}
