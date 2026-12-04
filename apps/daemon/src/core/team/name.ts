// What a Team may be called: one line of text (teamNameProblem), and no other Team's name,
// whatever its case. Checked on making a Team, from a Team template too, and on renaming one.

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

/** Call the Team `name`. Its id, folder and everything that names it by id stay as they are. */
export function renameTeam(db: BazilionDb, id: string, name: string): void {
  teamRepo.setName(db, id, checkedTeamName(db, name, id))
}
