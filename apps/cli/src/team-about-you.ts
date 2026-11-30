import type { SetTeamReadsAboutYouRequest, Team } from '@bazilion/api-types'
import { createClient } from './client.ts'
import { apiPath } from './command-helpers.ts'

/**
 * A daemon from before 0.70.1 makes a Team without hearing that it leaves About you out: say it
 * to that Team afterwards, as its card does. (One from before 0.70.0 has no About you to leave
 * out, and says nothing of it.)
 */
export async function leaveAboutYouOut(team: Team): Promise<void> {
  if (team.readsAboutYou !== true) return
  const body: SetTeamReadsAboutYouRequest = { reads: false }
  const now = await createClient().put<Team>(apiPath('teams', team.id, 'about-you'), body)
  if (now.readsAboutYou !== false) {
    throw new Error(
      `Team ${team.id} was made, but it reads About you: this server did not take the switch. Update Bazilion, or turn it off on the Team's card.`,
    )
  }
}
