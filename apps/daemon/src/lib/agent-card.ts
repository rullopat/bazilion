// An Agent's card (BAZ-152): what another Agent reads about it before asking it for something,
// and what its owner sees as that. Its name and look are the lines of its IDENTITY.md that are
// filled in; what it does is its ROLE.md, whole for its teammates and the role alone for Agents of
// other Teams, since the rules under it may be meant for its own Team. SOUL.md is never on it.

import type { Agent, AgentCardResponse } from '@bazilion/api-types'
import { roleForOtherTeams } from '../core/agent/role.ts'
import { agentRepo, type BazilionDb, messageReach } from '../core/index.ts'
import { parseIdentityMarkdown } from '../core/profile/identity.ts'
import { readHomeFile } from '../runtime/tools/home.ts'

/** The card of `agent`, as its teammates read it, with what other Teams read beside it. */
export function cardOf(db: BazilionDb, agent: Agent): AgentCardResponse {
  const parsed = parseIdentityMarkdown(readHomeFile(agent.dir, 'IDENTITY.md'))
  const identity: AgentCardResponse['identity'] = {}
  for (const key of ['name', 'creature', 'vibe', 'emoji'] as const) {
    const value = parsed[key]?.trim()
    if (value) identity[key] = value
  }
  const role = readHomeFile(agent.dir, 'ROLE.md').trim()
  return {
    agentId: agent.id,
    name: agent.name,
    teamId: agent.teamId,
    teamName:
      db.raw
        .query<{ name: string }, [string]>('SELECT name FROM teams WHERE id = ?')
        .get(agent.teamId)?.name ?? agent.teamId,
    identity,
    role,
    roleForOtherTeams: roleForOtherTeams(role),
  }
}

/**
 * The card `askerId` reads of `targetId`: refused where Team Policy lets it send that Agent
 * nothing, and the role alone for an Agent of another Team.
 */
export function cardFor(db: BazilionDb, askerId: string, targetId: string): AgentCardResponse {
  const reach = messageReach(db, askerId, targetId)
  if (reach.may === 'nothing') throw new Error(`agent_card: ${reach.reason}`)
  const target = agentRepo.get(db, targetId)
  if (!target) throw new Error(`agent_card: no Agent ${targetId}`)
  const card = cardOf(db, target)
  const asker = agentRepo.get(db, askerId)
  return asker?.teamId === target.teamId ? card : { ...card, role: card.roleForOtherTeams }
}

/** The card as the tool gives it to the Agent that asked. */
export function cardText(card: AgentCardResponse, teammate: boolean): string {
  const lines = [`${card.name} (id ${card.agentId}), Team ${card.teamName}`]
  const { name, creature, vibe, emoji } = card.identity
  if (name && name !== card.name) lines.push(`Calls itself: ${name}`)
  if (creature) lines.push(`Creature: ${creature}`)
  if (vibe) lines.push(`Vibe: ${vibe}`)
  if (emoji) lines.push(`Emoji: ${emoji}`)
  lines.push('')
  if (card.role) {
    lines.push(teammate ? 'Its ROLE.md:' : 'Its role (an Agent of another Team reads no more):')
    lines.push('', card.role)
  } else {
    lines.push(
      teammate
        ? 'It has written nothing about what it does yet (its ROLE.md is empty).'
        : 'It says nothing of its role to other Teams.',
    )
  }
  return lines.join('\n')
}
