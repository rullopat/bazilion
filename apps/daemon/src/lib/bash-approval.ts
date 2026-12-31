import type { CommandApproval, CommandReview } from '@bazilion/api-types'
import { suggestRule } from '../core/command-rules.ts'
import { waitingAskRepo } from '../core/index.ts'
import type {
  BashApprovalArgs,
  BashApprovalHandle,
  BashApprovalHost,
} from '../runtime/worker/ipc-protocol.ts'
import { isStopping } from './agent-cancel.ts'
import { getCtx } from './ctx.ts'
import { signalLiveChange } from './live-signal.ts'

type SettledStatus = Exclude<CommandApproval['status'], 'pending'>

/** Where what waits for the owner is kept, so that a restart loses none of it. */
export interface AskStore<Ask> {
  save(ask: Ask): void
  remove(id: string): void
}

/**
 * The home's database (`waiting_asks`). What cannot be written there waits all the same, in this
 * daemon's memory, and ends with it, as everything that waited did before 0.104.0.
 */
export function asksInHome<Ask extends { id: string; agentId: string; createdAt: number }>(
  kind: 'approval' | 'question',
): AskStore<Ask> {
  const kept = (write: () => void) => {
    try {
      write()
    } catch (error) {
      console.warn(
        JSON.stringify({
          event: 'waiting_ask_not_kept',
          kind,
          errorName: error instanceof Error ? error.name : 'unknown',
        }),
      )
    }
  }
  return {
    save: (ask) => kept(() => waitingAskRepo.save(getCtx().db, kind, ask)),
    remove: (id) => kept(() => waitingAskRepo.remove(getCtx().db, id)),
  }
}

/** What a pass is for: a command, or a tool's call, of one turn of one Agent. */
type Passed = Pick<CommandApproval, 'agentId' | 'turnId' | 'command' | 'tool' | 'call'>

/**
 * What a one-time pass is kept by: the turn, and exactly what was allowed. A tool's call is
 * known by its digest, since `command` shows only the start of a long one.
 */
function passKey(input: Passed): string {
  return [input.agentId, input.turnId, input.tool ?? '', input.command, input.call ?? ''].join('\n')
}

/**
 * The dangerous commands and tools that wait for the owner. One waits until it is answered or its
 * turn is stopped, however long that takes (BAZ-161): it is kept in the home, and a start puts
 * back those whose turn a stop of the daemon cut short (`restore`), to be answered all the same.
 */
export class CommandApprovalRegistry implements BashApprovalHost {
  readonly #pending = new Map<
    string,
    {
      approval: CommandApproval
      settle: (status: SettledStatus, always?: boolean) => CommandApproval
      settled: Promise<CommandApproval>
      /** For one that was put back: stop waiting for it, and keep it in the home. */
      leave?: () => void
    }
  >()
  readonly #store: AskStore<CommandApproval> | undefined
  /** What the owner allowed while its turn was away, to run once without asking again. */
  readonly #passes = new Map<string, number>()

  constructor(store?: AskStore<CommandApproval>) {
    this.#store = store
  }

  begin(
    input: BashApprovalArgs,
    signal?: AbortSignal,
    extra: { review?: CommandReview } = {},
  ): BashApprovalHandle {
    const suggested = input.tool ? undefined : suggestRule(input.command)
    const approval: CommandApproval = {
      id: input.id,
      turnId: input.turnId,
      toolCallId: input.toolCallId,
      agentId: input.agentId,
      teamId: input.teamId,
      command: input.command,
      risks: input.risks,
      ...(input.tool ? { tool: input.tool } : {}),
      ...(input.mcpTool ? { mcpTool: input.mcpTool } : {}),
      ...(input.call ? { call: input.call } : {}),
      ...(suggested ? { suggestedRule: suggested } : {}),
      ...(extra.review ? { review: extra.review } : {}),
      status: 'pending',
      createdAt: Date.now(),
    }
    if (!signal?.aborted && this.takePass(input)) {
      const settled = logged({ ...approval, status: 'allowed' })
      return { approval: settled, settled: Promise.resolve(settled) }
    }
    const immediate =
      input.mode === 'auto_deny' ? 'auto_denied' : signal?.aborted ? 'cancelled' : undefined
    if (immediate) {
      const settled = logged({ ...approval, status: immediate })
      return { approval: settled, settled: Promise.resolve(settled) }
    }
    if (this.#pending.has(approval.id))
      throw new Error(`duplicate shell approval id: ${approval.id}`)

    const { promise: settled, resolve } = Promise.withResolvers<CommandApproval>()
    const settle = (status: SettledStatus, always?: boolean) => {
      this.#pending.delete(approval.id)
      signal?.removeEventListener('abort', onAbort)
      // A turn the daemon's stop cuts short leaves its approval waiting: the next start has it.
      if (!(status === 'cancelled' && isStopping())) this.#store?.remove(approval.id)
      const result = logged({ ...approval, status, ...(always ? { always } : {}) })
      resolve(result)
      signalLiveChange()
      return result
    }
    const onAbort = () => settle('cancelled')
    signal?.addEventListener('abort', onAbort, { once: true })
    this.#pending.set(approval.id, { approval, settle, settled })
    this.#store?.save(approval)
    signalLiveChange()
    return { approval, settled }
  }

  /**
   * Put back an approval whose turn is gone: it waits as before, and `answered` is told what the
   * owner decides, for the turn that goes on with that one.
   */
  restore(approval: CommandApproval, answered: (approval: CommandApproval) => void): void {
    if (this.#pending.has(approval.id)) return
    const { promise: settled, resolve } = Promise.withResolvers<CommandApproval>()
    const settle = (status: SettledStatus, always?: boolean) => {
      this.#pending.delete(approval.id)
      this.#store?.remove(approval.id)
      const result = logged({ ...approval, status, ...(always ? { always } : {}) })
      resolve(result)
      answered(result)
      signalLiveChange()
      return result
    }
    const leave = () => {
      this.#pending.delete(approval.id)
      resolve(logged({ ...approval, status: 'cancelled' }))
      signalLiveChange()
    }
    this.#pending.set(approval.id, { approval, settle, settled, leave })
    signalLiveChange()
  }

  /**
   * The daemon stops: one that was put back waits in the home alone, for the next start, and
   * whoever follows it is told it was not answered. The turn it is for is told nothing.
   */
  leave(id: string): void {
    this.#pending.get(id)?.leave?.()
  }

  /** Stop waiting for one that was put back, with nobody told: the owner stopped its turn. */
  drop(id: string): void {
    if (!this.#pending.delete(id)) return
    this.#store?.remove(id)
    signalLiveChange()
  }

  /**
   * What the owner allowed while its turn was away runs once without asking again: the turn that
   * goes on is told to run it as it was, and exactly that passes.
   */
  allowOnce(approval: CommandApproval): void {
    const key = passKey(approval)
    this.#passes.set(key, (this.#passes.get(key) ?? 0) + 1)
  }

  /** Use a pass for exactly this command or tool call of this turn, if there is one. */
  takePass(input: Passed): boolean {
    const key = passKey(input)
    const left = this.#passes.get(key) ?? 0
    if (left === 0) return false
    if (left === 1) this.#passes.delete(key)
    else this.#passes.set(key, left - 1)
    return true
  }

  /** The turn has ended: what it did not use of its passes goes. */
  forgetPasses(agentId: string, turnId: string): void {
    const prefix = `${agentId}\n${turnId}\n`
    for (const key of this.#passes.keys()) if (key.startsWith(prefix)) this.#passes.delete(key)
  }

  list(agentId?: string): CommandApproval[] {
    return Array.from(this.#pending.values(), (entry) => entry.approval)
      .filter((approval) => agentId === undefined || approval.agentId === agentId)
      .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
  }

  get(id: string): CommandApproval | undefined {
    return this.#pending.get(id)?.approval
  }

  /** The outcome of a pending approval; undefined once it has settled. */
  settled(id: string): Promise<CommandApproval> | undefined {
    return this.#pending.get(id)?.settled
  }

  /**
   * Answer a pending approval; undefined when there is none (unknown, or already settled).
   * `always` marks an MCP tool allowed with Always, which its caller has set to ask no more.
   */
  respond(
    id: string,
    decision: 'allow' | 'deny',
    options: { always?: boolean } = {},
  ): CommandApproval | undefined {
    // Nothing is answered while the daemon stops: what waits is the next start's to ask again.
    if (isStopping()) return undefined
    const allowed = decision === 'allow'
    return this.#pending
      .get(id)
      ?.settle(allowed ? 'allowed' : 'denied', allowed && options.always === true)
  }
}

function logged(approval: CommandApproval): CommandApproval {
  // The command text stays out of the log.
  console.info('bash approval decision', {
    approvalId: approval.id,
    agentId: approval.agentId,
    teamId: approval.teamId,
    riskCodes: [...new Set(approval.risks.map((risk) => risk.code))],
    status: approval.status,
  })
  return approval
}

export const commandApprovalRegistry = new CommandApprovalRegistry(
  asksInHome<CommandApproval>('approval'),
)

/** An approval decided at once, without asking anyone. */
function decided(
  input: BashApprovalArgs,
  status: 'allowed' | 'denied' | 'cancelled',
  extra: { rule?: string; review?: CommandReview },
): BashApprovalHandle {
  const approval = logged({
    id: input.id,
    turnId: input.turnId,
    toolCallId: input.toolCallId,
    agentId: input.agentId,
    teamId: input.teamId,
    command: input.command,
    risks: input.risks,
    status,
    ...extra,
    createdAt: Date.now(),
  })
  return { approval, settled: Promise.resolve(approval) }
}

/**
 * The approvals of one turn's shell commands: an Agent's rule allows a command at once; with a
 * review model, it answers next, and what it passes on goes to the owner (or, with nobody there,
 * is denied) through the registry.
 */
export function createTurnApprovalHost(options: {
  registry: CommandApprovalRegistry
  /** The prefix of the Agent's rule that allows the command, if any. */
  rule: (agentId: string, command: string) => string | null
  review?: (input: BashApprovalArgs, signal?: AbortSignal) => Promise<CommandReview>
}): BashApprovalHost {
  return {
    async begin(input, signal) {
      if (!input.tool) {
        // What the owner allowed while the turn was away is not asked of anyone again.
        if (!signal?.aborted && options.registry.takePass(input))
          return decided(input, 'allowed', {})
        const rule = options.rule(input.agentId, input.command)
        if (rule) return decided(input, 'allowed', { rule })
        if (options.review) {
          const review = await options.review(input, signal)
          if (signal?.aborted) return decided(input, 'cancelled', { review })
          if (review.decision === 'allow') return decided(input, 'allowed', { review })
          if (review.decision === 'deny') return decided(input, 'denied', { review })
          return options.registry.begin(input, signal, { review })
        }
      }
      return options.registry.begin(input, signal)
    },
  }
}
