import {
  type ActivityNow,
  type ActivityResponse,
  type Agent,
  type AgentActivity,
  type ModelStep,
  modelStepLine,
} from '@bazilion/api-types'
import { defineCommand } from 'citty'
import { createClient } from '../client.ts'
import { jsonFlag, printJson, printRows, terminalSafe } from '../command-helpers.ts'

// `bazilion activity`: what every Agent is doing and what waits for you, as the web's rail shows it.

const called = (tool: string, target: string | null) => (target ? `${tool} ${target}` : tool)

/** What a turn's model is at, in the web's words; a call it writes by the tool's name. */
export function modelLine(step: ModelStep & { waited?: number }): string {
  return modelStepLine(step, (tool, target) => `writing a call of ${called(tool, target)}`)
}

/**
 * What a running turn is at (BAZ-164): its model in the web's words, a call by the tool's name
 * and what it works on, a script's own call after it.
 */
export function nowLine(now: ActivityNow): string {
  if (now.at === 'summary') return 'summarizing its conversation'
  if (now.at !== 'tool') return modelLine(now)
  // A call that asks a model of its own: that model, and its load while it is loaded first.
  if (now.asks?.loading)
    return `${called(now.tool, now.target)} > ${modelLine({ at: 'loading', model: now.asks.model, ...now.asks.loading })}`
  const step = `${called(now.tool, now.target)}${now.asks ? ` with ${now.asks.model}` : ''}`
  return now.inside ? `${step} > ${called(now.inside.tool, now.inside.target)}` : step
}

/** One line for an Agent's state; what needs the operator comes first. */
export function activityState(activity: AgentActivity): string {
  if (activity.questions > 0) {
    return `waiting for you: ${activity.questions} question${activity.questions === 1 ? '' : 's'}`
  }
  if (activity.approvals > 0) {
    return `waiting for you: ${activity.approvals} command${activity.approvals === 1 ? '' : 's'} to approve`
  }
  if (activity.working) {
    if (activity.summarizing) return 'working: summarizing its conversation'
    return activity.now ? `working: ${nowLine(activity.now)}` : 'working'
  }
  if (activity.queuePaused) return 'follow-ups paused'
  return 'idle'
}

export const activityCommand = defineCommand({
  meta: {
    name: 'activity',
    description: 'Show what every Agent is doing and what waits for you',
  },
  args: {
    team: { type: 'string', description: 'Only Agents of this Team' },
    json: jsonFlag,
  },
  async run({ args }) {
    const client = createClient()
    const [activity, agents] = await Promise.all([
      client.get<ActivityResponse>('/api/activity'),
      client.get<Agent[]>('/api/agents'),
    ])
    const shown = activity.agents.filter((entry) => !args.team || entry.teamId === args.team)
    if (args.json) return printJson({ agents: shown })
    const names = new Map(agents.map((agent) => [agent.id, agent.name]))
    printRows(
      shown.map((entry) => [
        names.get(entry.agentId) ?? entry.agentId.slice(0, 8),
        entry.teamId,
        terminalSafe(activityState(entry)),
        entry.lastActivityAt ? new Date(entry.lastActivityAt).toISOString() : '',
        entry.results ? `${entry.results} file${entry.results === 1 ? '' : 's'}` : '',
      ]),
      '(no agents)',
    )
  },
})
