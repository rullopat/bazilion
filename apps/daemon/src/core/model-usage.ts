// Who runs on which chat model, and whose fallback each is: Setup shows it beside each model so
// that removing one is a decision made with the Agents it affects in view, and spreads the Agents
// over their models on the Chat and Fallback lines (BAZ-127).

import type { AgentRef, FallbackShare, ModelUsers } from '@bazilion/api-types'
import type { BazilionDb } from './db/client.ts'
import { agentFallback, NO_FALLBACK, setupFallback } from './fallback.ts'
import * as agentRepo from './repos/agents.ts'
import * as profileRepo from './repos/profiles.ts'

export type ModelUsage = ModelUsers

/** Usage by `provider:model`; a model nobody uses has no entry. */
export function modelUsage(db: BazilionDb): Map<string, ModelUsage> {
  const usage = new Map<string, ModelUsage>()
  const entry = (model: string): ModelUsage => {
    let found = usage.get(model)
    if (!found) {
      found = { agents: 0, agentList: [], templates: [] }
      usage.set(model, found)
    }
    return found
  }
  const defaults = new Map<string, string>()
  for (const profile of profileRepo.list(db)) {
    defaults.set(profile.id, profile.defaultModel)
    entry(profile.defaultModel).templates.push(profile.name)
  }
  for (const agent of agentRepo.list(db)) {
    const model = agent.modelOverride ?? defaults.get(agent.profileId)
    if (!model) continue
    const found = entry(model)
    found.agents += 1
    found.agentList.push({ id: agent.id, name: agent.name })
  }
  return usage
}

/** The usage of a model nobody runs on. */
export const UNUSED: ModelUsage = { agents: 0, agentList: [], templates: [] }

/**
 * How the Agents that are not archived get their fallbacks: Setup's share first, then the ones
 * Agents chose, the largest first; and, by model, the Agents it is the fallback of.
 */
export function fallbackUsage(
  db: BazilionDb,
  env: Readonly<Record<string, string | undefined>>,
): { spread: FallbackShare[]; byModel: Map<string, AgentRef[]> } {
  const setup = setupFallback(env)
  const shares = new Map<string, FallbackShare>()
  const byModel = new Map<string, AgentRef[]>()
  for (const agent of agentRepo.list(db)) {
    const own = agent.fallbackModel !== null
    const model = agentFallback(agent, env)
    const key = `${own ? 'own' : 'setup'}:${own ? (agent.fallbackModel ?? NO_FALLBACK) : ''}`
    const share = shares.get(key) ?? { model, own, agents: [] }
    const ref = { id: agent.id, name: agent.name }
    share.agents.push(ref)
    shares.set(key, share)
    if (model) byModel.set(model, [...(byModel.get(model) ?? []), ref])
  }
  const spread = [...shares.values()].sort(
    (a, b) => Number(a.own) - Number(b.own) || b.agents.length - a.agents.length,
  )
  // Setup's own choice is a share of its own even before any Agent takes it.
  if (!spread.some((share) => !share.own) && setup !== null) {
    spread.unshift({ model: setup, own: false, agents: [] })
  }
  return { spread, byModel }
}
