// Which tab group of the owner's Chrome an Agent's tabs go into (BAZILION_BROWSER_TAB_GROUPS):
// one group named "Bazilion", or one per Team, each in a colour of its own. The extension makes
// the group in the window the tab opens in, or moves the tab to the window that has it.

import { agentRepo, type BazilionDb, type Paths, teamRepo } from '../../core/index.ts'
import { getCtx } from '../ctx.ts'

export type TabGroups = 'bazilion' | 'team'

/** Chrome's colours for tab groups, without grey: its default, and the owner's groups are. */
const COLORS = ['blue', 'green', 'purple', 'cyan', 'orange', 'pink', 'red', 'yellow'] as const

export interface TabGroup {
  title: string
  color: (typeof COLORS)[number]
}

const BAZILION: TabGroup = { title: 'Bazilion', color: 'blue' }

/** A Team's colour: the same each time, whatever the order of the Teams. */
function colorOf(teamId: string): TabGroup['color'] {
  let hash = 0
  for (const char of teamId) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) >>> 0
  return COLORS[hash % COLORS.length] ?? BAZILION.color
}

/** The group of `agentId`'s tabs: Bazilion's, or its Team's when there is one to name it by. */
export function tabGroupFor(
  agentId: string,
  groups: TabGroups,
  home: () => { db: BazilionDb; paths: Paths } = getCtx,
): TabGroup {
  if (groups !== 'team') return BAZILION
  try {
    const { db, paths } = home()
    const agent = agentRepo.get(db, agentId)
    const team = agent ? teamRepo.get(db, agent.teamId, paths) : null
    return team ? { title: `Bazilion · ${team.name}`, color: colorOf(team.id) } : BAZILION
  } catch {
    return BAZILION
  }
}
