import { rmSync } from 'node:fs'
import { join } from 'node:path'
import type { ChatFrame } from '@bazilion/api-types'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { acknowledgeAttention, projectAttention } from '../../src/core/attention.ts'
import * as agentRepo from '../../src/core/repos/agents.ts'
import * as conversations from '../../src/core/repos/conversations.ts'
import * as messageRepo from '../../src/core/repos/messages.ts'
import * as profileRepo from '../../src/core/repos/profiles.ts'
import * as teamPolicyRepo from '../../src/core/repos/teamPolicies.ts'
import * as triggerDispatchRepo from '../../src/core/repos/triggerDispatches.ts'
import * as triggerRepo from '../../src/core/repos/triggers.ts'
import { forgetTurnFailures } from '../../src/core/turn-failures.ts'
import {
  _resetAgentTurnsForTest,
  isStopping,
  registerAgent,
  stopAgentTurns,
  unregisterAgent,
} from '../../src/lib/agent-cancel.ts'
import { recordExchangeStop } from '../../src/lib/agent-loop-guard.ts'
import { makeTestEnv, type TestEnv } from '../core/helpers.ts'
import { seedConversationTarget, seedRegisteredConversation } from '../fixtures/conversation.ts'

interface TurnPlan {
  frames?: ChatFrame[]
  error?: Error
  abort?: boolean
  /** Runs inside the turn, before it is aborted. */
  during?: () => void
}

interface PreparedTurnInput {
  agentId: string
  attemptId: string
  message: string
  conversationId: string
  claim?: { controller: AbortController }
  forOwner?: boolean
}

describe('scheduler', () => {
  let env: TestEnv
  let scheduler: typeof import('../../src/lib/scheduler.ts')
  let requestStates: typeof import('../../src/lib/request-states.ts')
  let targets: string[]
  let turnPlans: TurnPlan[]
  let turnCalls: Array<{ agentId: string; message: string }>
  /** For each turn started: whether its end is news for the owner's devices. */
  let ownerTurns: Array<boolean | undefined>
  let prepareError: Error | null
  let oldTickMs: string | undefined

  beforeEach(async () => {
    oldTickMs = process.env.BAZILION_SCHEDULER_TICK_MS
    process.env.BAZILION_SCHEDULER_TICK_MS = '1000'
    vi.useFakeTimers()
    vi.setSystemTime(1_700_000_000_000)
    env = makeTestEnv()
    profileRepo.insert(env.db, {
      id: 'p',
      name: 'p',
      defaultModel: 'lmstudio:x',
      skillsMode: 'selected',
    })
    agentRepo.insert(env.db, {
      id: 'a1',
      profileId: 'p',
      name: 'A',
      modelOverride: null,
      reasoningLevel: 'medium',
      status: 'idle',
      teamId: env.teamId,
    })
    seedRegisteredConversation(env.db, env.paths, 'a1')
    targets = []
    turnPlans = []
    turnCalls = []
    ownerTurns = []
    prepareError = null
    vi.resetModules()
    vi.doMock('../../src/lib/ctx.ts', () => ({
      getCtx: () => ({ db: env.db, paths: env.paths, authToken: 'test-token' }),
    }))
    vi.doMock('../../src/lib/agent-turn.ts', () => ({
      prepareAgentTurn: async (turn: PreparedTurnInput) => {
        if (prepareError) {
          // Like the real preparation: a scheduler turn gives back its registration.
          unregisterAgent(turn.agentId)
          throw prepareError
        }
        targets.push(turn.conversationId)
        turnCalls.push({ agentId: turn.agentId, message: turn.message })
        ownerTurns.push(turn.forOwner)
        // A prepared turn holds the controller its Agent is registered with.
        return { ...turn, controller: turn.claim?.controller ?? new AbortController() }
      },
      runAgentTurn: (turn: PreparedTurnInput) => {
        const plan = turnPlans.shift() ?? { frames: [{ kind: 'done', messages: [] }] }
        return (async function* () {
          try {
            plan.during?.()
            if (plan.abort) turn.claim?.controller.abort()
            for (const frame of plan.frames ?? []) yield frame
            if (plan.error) throw plan.error
          } finally {
            // As the real turn settles what it took.
            requestStates.endTurnMessages(
              env.db,
              turn.attemptId,
              turn.claim?.controller.signal.aborted
                ? isStopping()
                  ? { kind: 'cut' }
                  : { kind: 'stopped' }
                : plan.error
                  ? { kind: 'failed', reason: plan.error.message }
                  : { kind: 'done' },
            )
            unregisterAgent(turn.agentId)
          }
        })()
      },
    }))
    scheduler = await import('../../src/lib/scheduler.ts')
    requestStates = await import('../../src/lib/request-states.ts')
    scheduler._resetSchedulerForTest()
  })

  afterEach(() => {
    forgetTurnFailures()
    scheduler._resetSchedulerForTest()
    unregisterAgent('a1')
    env.cleanup()
    vi.doUnmock('../../src/lib/ctx.ts')
    vi.doUnmock('../../src/lib/agent-turn.ts')
    vi.resetModules()
    vi.restoreAllMocks()
    vi.useRealTimers()
    if (oldTickMs === undefined) delete process.env.BAZILION_SCHEDULER_TICK_MS
    else process.env.BAZILION_SCHEDULER_TICK_MS = oldTickMs
  })

  function materialize() {
    const now = Date.now()
    const trigger = triggerRepo.insert(env.db, {
      agentId: 'a1',
      kind: 'interval',
      intervalSec: 60,
      message: 'scheduled work',
    })
    const dispatch = triggerDispatchRepo.materialize(env.db, {
      conversationId: seedRegisteredConversation(env.db, env.paths, 'a1').id,
      triggerId: trigger.id,
      agentId: 'a1',
      scheduledAt: now,
    })
    return { trigger, dispatch }
  }

  test('delayed scheduled work keeps its materialized target after New conversation', async () => {
    const { dispatch } = materialize()
    const next = seedConversationTarget(join(env.paths.agentDir('a1'), 'sessions'), env.paths.home)
    conversations.create(env.db, 'a1', next.id)
    await scheduler._tickOnce()
    expect(targets).toEqual([dispatch.conversationId])
    expect(dispatch.conversationId).not.toBe(next.id)
    expect(conversations.selectedId(env.db, 'a1')).toBe(next.id)
    expect(triggerDispatchRepo.get(env.db, dispatch.id)?.conversationId).toBe(
      dispatch.conversationId,
    )
  })

  test('records a successful turn as a succeeded dispatch', async () => {
    const { trigger } = materialize()

    await scheduler._tickOnce()

    expect(turnCalls).toEqual([{ agentId: 'a1', message: 'scheduled work' }])
    expect(triggerDispatchRepo.listForTrigger(env.db, trigger.id)[0]).toMatchObject({
      status: 'succeeded',
      startedAt: Date.now(),
      finishedAt: Date.now(),
      error: null,
    })
  })

  test('a request opens a conversation of its own, where the rest of its exchange goes', async () => {
    agentRepo.insert(env.db, {
      id: 'a2',
      profileId: 'p',
      name: 'Sender',
      modelOverride: null,
      reasoningLevel: 'medium',
      status: 'idle',
      teamId: env.teamId,
    })
    const selected = conversations.selectedId(env.db, 'a1')
    const message = messageRepo.send(env.db, {
      from: 'a2',
      to: 'a1',
      payload: JSON.stringify({ text: 'inbox task\nwith the details below' }),
    })
    await scheduler._tickOnce()
    const opened = targets[0] ?? ''
    expect(opened).not.toBe(selected)
    expect(conversations.get(env.db, 'a1', opened)).toMatchObject({
      title: 'From Sender: inbox task',
      fromAgentId: 'a2',
      exchangeId: message.causalChainId,
    })
    // The owner's chat stays where they left it; the request was worked on and ended.
    expect(conversations.selectedId(env.db, 'a1')).toBe(selected)
    expect(messageRepo.get(env.db, message.id)?.state).toBe('ended')

    // The next message of that exchange goes there too; a new request opens another.
    messageRepo.send(env.db, {
      from: 'a2',
      to: 'a1',
      payload: JSON.stringify({ text: 'one more thing' }),
      causalChainId: message.causalChainId,
      causalHop: 2,
    })
    await scheduler._tickOnce()
    expect(targets[1]).toBe(opened)
    messageRepo.send(env.db, { from: 'a2', to: 'a1', payload: JSON.stringify({ text: 'new' }) })
    await scheduler._tickOnce()
    expect(targets[2]).not.toBe(opened)
    expect(targets[2]).not.toBe(selected)
  })

  test('a reply is handled in the conversation its question was sent from, a request in its own', async () => {
    agentRepo.insert(env.db, {
      id: 'a2',
      profileId: 'p',
      name: 'Producer',
      modelOverride: null,
      reasoningLevel: 'medium',
      status: 'idle',
      teamId: env.teamId,
    })
    const asking = seedRegisteredConversation(env.db, env.paths, 'a1').id
    const ask = (text: string, conversationId: string | null) => {
      const asked = messageRepo.send(env.db, {
        from: 'a1',
        to: 'a2',
        payload: JSON.stringify({ text }),
        conversationId,
      })
      messageRepo.markRead(env.db, asked.id)
      return asked.id
    }
    const cuts = ask('Review the cuts.', asking)
    // The owner moves on to another conversation before the answer comes.
    const later = seedConversationTarget(join(env.paths.agentDir('a1'), 'sessions'), env.paths.home)
    conversations.create(env.db, 'a1', later.id)
    expect(conversations.selectedId(env.db, 'a1')).toBe(later.id)
    const request = messageRepo.send(env.db, {
      from: 'a2',
      to: 'a1',
      payload: JSON.stringify({ text: 'Can you check the logo?' }),
    })
    const reply = messageRepo.send(env.db, {
      from: 'a2',
      to: 'a1',
      replyTo: cuts,
      payload: JSON.stringify({ text: 'Cuts reviewed.' }),
    })
    // Oldest first, one conversation's mail per turn: the request in a conversation of its own...
    await scheduler._tickOnce()
    const own = targets[0] ?? ''
    expect([later.id, asking]).not.toContain(own)
    expect(turnCalls[0]?.message).toContain('Can you check the logo?')
    expect(turnCalls[0]?.message).not.toContain('Cuts reviewed.')
    expect(messageRepo.get(env.db, reply.id)?.readAt).toBeNull()
    // ...then the reply, where the question was asked; what the owner has open stays open.
    await scheduler._tickOnce()
    expect(targets).toEqual([own, asking])
    expect(turnCalls[1]?.message).toContain('Cuts reviewed.')
    expect(messageRepo.get(env.db, request.id)?.readAt).not.toBeNull()
    expect(conversations.selectedId(env.db, 'a1')).toBe(later.id)

    // A question asked outside a turn, or from a conversation whose history is gone: the
    // reply goes to the selected conversation.
    const outside = ask('Any news?', null)
    messageRepo.send(env.db, {
      from: 'a2',
      to: 'a1',
      replyTo: outside,
      payload: JSON.stringify({ text: 'None.' }),
    })
    await scheduler._tickOnce()
    expect(targets.at(-1)).toBe(later.id)
    const lost = ask('And the music?', asking)
    rmSync(join(env.paths.agentDir('a1'), 'sessions', `${asking}.jsonl`))
    messageRepo.send(env.db, {
      from: 'a2',
      to: 'a1',
      replyTo: lost,
      payload: JSON.stringify({ text: 'Chosen.' }),
    })
    await scheduler._tickOnce()
    expect(targets.at(-1)).toBe(later.id)
    expect(turnCalls.at(-1)?.message).toContain('Chosen.')
  })

  test('mail that does not wake the Agent is left to its next turn; what wakes it goes where it belongs', async () => {
    agentRepo.insert(env.db, {
      id: 'a2',
      profileId: 'p',
      name: 'Producer',
      modelOverride: null,
      reasoningLevel: 'medium',
      status: 'idle',
      teamId: env.teamId,
    })
    const open = seedRegisteredConversation(env.db, env.paths, 'a1').id
    const asked = messageRepo.send(env.db, {
      from: 'a1',
      to: 'a2',
      payload: JSON.stringify({ text: 'Review the cuts.' }),
      conversationId: open,
    })
    messageRepo.markRead(env.db, asked.id)
    const quiet = messageRepo.send(env.db, {
      from: 'a2',
      to: 'a1',
      payload: JSON.stringify({ text: 'FYI: the API moved', wake: false }),
    })
    const request = messageRepo.send(env.db, {
      from: 'a2',
      to: 'a1',
      payload: JSON.stringify({ text: 'Can you check the logo?' }),
    })
    const reply = messageRepo.send(env.db, {
      from: 'a2',
      to: 'a1',
      replyTo: asked.id,
      payload: JSON.stringify({ text: 'Cuts reviewed.' }),
    })
    expect(messageRepo.unreadQuietCount(env.db, 'a1')).toBe(1)
    // The request in a conversation of its own, the reply where it was asked: two turns. Neither
    // takes the quiet message, which is the next turn's quiet mail, never told to answer it.
    await scheduler._tickOnce()
    await scheduler._tickOnce()
    expect(targets).toHaveLength(2)
    expect(targets[1]).toBe(open)
    expect(turnCalls[0]?.message).toContain('Can you check the logo?')
    expect(turnCalls[1]?.message).toContain('Cuts reviewed.')
    for (const call of turnCalls) expect(call.message).not.toContain('FYI: the API moved')
    for (const message of [request, reply]) {
      expect(messageRepo.get(env.db, message.id)?.readAt).not.toBeNull()
    }
    expect(messageRepo.get(env.db, quiet.id)?.state).toBe('waiting')

    // Alone, a quiet message starts nothing; it waits to be read.
    await scheduler._tickOnce()
    expect(turnCalls).toHaveLength(2)
    expect(messageRepo.nextInboxConversation(env.db, 'a1')).toBeUndefined()
  })

  test('a reply to what the Agent asked while working for the owner starts a turn that is theirs', async () => {
    const { noteAskedForOwner, _resetOwnerWorkForTest } = await import(
      '../../src/lib/owner-work.ts'
    )
    _resetOwnerWorkForTest()
    agentRepo.insert(env.db, {
      id: 'a2',
      profileId: 'p',
      name: 'Producer',
      modelOverride: null,
      reasoningLevel: 'medium',
      status: 'idle',
      teamId: env.teamId,
    })
    const reply = (to: string) =>
      messageRepo.send(env.db, {
        from: 'a2',
        to: 'a1',
        replyTo: to,
        payload: JSON.stringify({ text: 'Done.' }),
      })
    const ask = () => {
      const asked = messageRepo.send(env.db, {
        from: 'a1',
        to: 'a2',
        payload: JSON.stringify({ text: 'Review the cuts.' }),
      })
      messageRepo.markRead(env.db, asked.id)
      return asked.id
    }
    try {
      // Asked in a turn a schedule or another Agent started: the reply tells no device.
      reply(ask())
      await scheduler._tickOnce()
      expect(ownerTurns).toEqual([false])
      // Asked while working for the owner.
      const forOwner = ask()
      noteAskedForOwner(forOwner)
      reply(forOwner)
      await scheduler._tickOnce()
      expect(ownerTurns).toEqual([false, true])
      // A message that answers nothing is a request, not news for the owner.
      messageRepo.send(env.db, { from: 'a2', to: 'a1', payload: JSON.stringify({ text: 'Hi.' }) })
      await scheduler._tickOnce()
      expect(ownerTurns).toEqual([false, true, false])
    } finally {
      _resetOwnerWorkForTest()
    }
  })

  test('a reply is told to the user with the files it names, and is not answered back', async () => {
    agentRepo.insert(env.db, {
      id: 'a2',
      profileId: 'p',
      name: 'Producer',
      modelOverride: null,
      reasoningLevel: 'medium',
      status: 'idle',
      teamId: env.teamId,
    })
    const asked = messageRepo.send(env.db, {
      from: 'a1',
      to: 'a2',
      payload: JSON.stringify({ text: 'Review the LinkedIn cuts.' }),
    })
    messageRepo.markRead(env.db, asked.id)
    messageRepo.send(env.db, {
      from: 'a2',
      to: 'a1',
      replyTo: asked.id,
      payload: JSON.stringify({ text: 'Reviewed. Notes: `drafts/review/brand-qa.md`.' }),
    })
    await scheduler._tickOnce()
    const wake = turnCalls.at(-1)?.message ?? ''
    expect(wake).toContain(`--- from Producer (a2) (message `)
    expect(wake).toContain(`, reply to ${asked.id}) ---`)
    expect(wake).toContain('This message is a reply to something you sent.')
    expect(wake).toContain('Do not message the sender back')
    expect(wake).toContain('your answer here is for them')
    expect(wake).toContain('tell the user in a few lines what came back')
    expect(wake).toContain('`deliver_file` each file it names')
    expect(wake).not.toContain('You MUST reply')

    // Beside a new message of the same exchange, which must still be answered, the reply is "the
    // other" one: asked from the exchange's conversation, both are handled there.
    const exchange = seedConversationTarget(
      join(env.paths.agentDir('a1'), 'sessions'),
      env.paths.home,
    )
    conversations.create(env.db, 'a1', exchange.id, undefined, {
      select: false,
      from: { agentId: 'a2', exchangeId: 'exchange-k' },
    })
    const askedThere = messageRepo.send(env.db, {
      from: 'a1',
      to: 'a2',
      payload: JSON.stringify({ text: 'Fix the last frame.' }),
      conversationId: exchange.id,
      causalChainId: 'exchange-k',
      causalHop: 1,
    })
    messageRepo.markRead(env.db, askedThere.id)
    messageRepo.send(env.db, {
      from: 'a2',
      to: 'a1',
      replyTo: askedThere.id,
      payload: JSON.stringify({ text: 'One more frame fixed.' }),
      causalChainId: 'exchange-k',
      causalHop: 2,
    })
    messageRepo.send(env.db, {
      from: 'a2',
      to: 'a1',
      payload: JSON.stringify({ text: 'Which CTA for the Polish cut?' }),
      causalChainId: 'exchange-k',
      causalHop: 2,
    })
    await scheduler._tickOnce()
    const mixed = turnCalls.at(-1)?.message ?? ''
    expect(mixed).toContain('You MUST reply to the 1 new message above')
    expect(mixed).toContain('The other message is a reply to something you sent.')
  })

  test('a message that asks for no reply says so in its header, beside one that must be answered', async () => {
    agentRepo.insert(env.db, {
      id: 'a2',
      profileId: 'p',
      name: 'Trip Planner',
      modelOverride: null,
      reasoningLevel: 'medium',
      status: 'idle',
      teamId: env.teamId,
    })
    const passed = messageRepo.send(env.db, {
      from: 'a2',
      to: 'a1',
      payload: JSON.stringify({ text: 'The owner will write to you directly.', reply: false }),
    })
    await scheduler._tickOnce()
    const alone = turnCalls.at(-1)?.message ?? ''
    expect(alone).toContain(`--- from Trip Planner (a2) (message ${passed.id}, no reply asked) ---`)
    expect(alone).toContain('No reply was asked for the message marked "no reply asked"')
    expect(alone).toContain('do not send its sender anything back')
    expect(alone).not.toContain('You MUST reply')

    // Two messages of one exchange: one wake, in its conversation.
    const asked = messageRepo.send(env.db, {
      from: 'a2',
      to: 'a1',
      payload: JSON.stringify({ text: 'Which budget line?' }),
    })
    messageRepo.send(env.db, {
      from: 'a2',
      to: 'a1',
      payload: JSON.stringify({ text: 'FYI: the brief is moved to Monday.', reply: false }),
      causalChainId: asked.causalChainId,
      causalHop: 1,
    })
    await scheduler._tickOnce()
    const mixed = turnCalls.at(-1)?.message ?? ''
    expect(mixed).toContain(`--- from Trip Planner (a2) (message ${asked.id}) ---`)
    expect(mixed).toContain('You MUST reply to the 1 new message above')
    expect(mixed).toContain('No reply was asked for the message marked "no reply asked"')
  })

  test('a request whose turn fails tells its sender, in the conversation it asked from', async () => {
    agentRepo.insert(env.db, {
      id: 'a2',
      profileId: 'p',
      name: 'Producer',
      modelOverride: null,
      reasoningLevel: 'medium',
      status: 'idle',
      teamId: env.teamId,
    })
    seedRegisteredConversation(env.db, env.paths, 'a2')
    const asking = seedRegisteredConversation(env.db, env.paths, 'a1').id
    const request = messageRepo.send(env.db, {
      from: 'a1',
      to: 'a2',
      payload: JSON.stringify({ text: 'Cut the video to a minute.' }),
      conversationId: asking,
    })
    // What a2 was told only to know fails with it, and waits for a2's next turn instead.
    const fyi = messageRepo.send(env.db, {
      from: 'a1',
      to: 'a2',
      payload: JSON.stringify({ text: 'FYI', wake: false }),
    })
    // As the turn's quiet mail: taken by the turn the request wakes.
    messageRepo.take(env.db, [fyi.id], `inbox:${request.id}`)
    turnPlans.push({ error: new Error('the model is busy') })
    await scheduler._tickOnce()
    expect(turnCalls[0]?.agentId).toBe('a2')
    expect(messageRepo.get(env.db, request.id)).toMatchObject({
      state: 'failed',
      stateReason: 'the model is busy',
    })
    expect(messageRepo.get(env.db, fyi.id)?.state).toBe('waiting')
    // a1 wakes where it asked, told by Bazilion, not by Producer.
    await scheduler._tickOnce()
    expect(turnCalls[1]?.agentId).toBe('a1')
    expect(targets[1]).toBe(asking)
    expect(turnCalls[1]?.message).toMatch(
      new RegExp(`--- from Bazilion \\(message \\S+, notice about ${request.id}\\) ---`),
    )
    expect(turnCalls[1]?.message).toContain("Producer's turn on your message failed:")
    expect(turnCalls[1]?.message).toContain('tell them in a line what failed')
    // The user tries it again, so the sender is told not to send it again itself.
    expect(turnCalls[1]?.message).toContain('they can try it again')
    expect(turnCalls[1]?.message).toContain('Do not send it again yourself')
    expect(turnCalls[1]?.message).not.toContain('You MUST reply')
    // The notice answers nothing: the request stays failed.
    expect(messageRepo.get(env.db, request.id)?.state).toBe('failed')
  })

  test('a failed request tried again goes back to the conversation it opened', async () => {
    agentRepo.insert(env.db, {
      id: 'a2',
      profileId: 'p',
      name: 'Producer',
      modelOverride: null,
      reasoningLevel: 'medium',
      status: 'idle',
      teamId: env.teamId,
    })
    seedRegisteredConversation(env.db, env.paths, 'a2')
    const asking = seedRegisteredConversation(env.db, env.paths, 'a1').id
    const request = messageRepo.send(env.db, {
      from: 'a1',
      to: 'a2',
      payload: JSON.stringify({ text: 'Cut the video to a minute.' }),
      conversationId: asking,
    })
    turnPlans.push({ error: new Error('Request timed out.') })
    await scheduler._tickOnce()
    const opened = targets[0] ?? ''
    expect(messageRepo.get(env.db, request.id)?.state).toBe('failed')
    const [notice] = messageRepo.answersTo(env.db, 'a1', [request.id])
    expect(notice?.state).toBe('waiting')
    const failures = () =>
      projectAttention(env.db, { state: 'open', kind: 'turn_failure' }).items.filter(
        (item) => item.agentId === 'a2',
      )
    expect(failures()).toMatchObject([
      { title: 'Turn for new mail failed', href: expect.stringContaining('mailbox') },
    ])

    // Tried again before the sender read that it failed: Bazilion takes that word back.
    expect(requestStates.retryMessage(env.db, request.id)).toMatchObject({
      state: 'waiting',
      stateReason: null,
      readAt: null,
    })
    expect(messageRepo.get(env.db, notice?.id ?? '')?.state).toBe('withdrawn')
    // Tried again, the failure leaves Attention.
    expect(failures()).toEqual([])
    // Only a failed message is tried again.
    expect(() => requestStates.retryMessage(env.db, request.id)).toThrow(
      /is waiting: only a failed one is tried again/,
    )
    expect(() => requestStates.retryMessage(env.db, 'nope')).toThrow(/message not found/)

    // Producer takes it in the conversation of its first try, where what that turn did is.
    await scheduler._tickOnce()
    expect(turnCalls.map((call) => call.agentId)).toEqual(['a2', 'a2'])
    expect(targets[1]).toBe(opened)
    expect(turnCalls[1]?.message).toContain('Cut the video to a minute.')
    expect(messageRepo.get(env.db, request.id)?.state).toBe('ended')
  })

  test('a failed message in an exchange the user stopped is not tried again', async () => {
    const request = messageRepo.send(env.db, {
      from: 'a1',
      to: 'a1',
      payload: JSON.stringify({ text: 'Plan the picnic.' }),
    })
    messageRepo.take(env.db, [request.id], 'inbox:t')
    messageRepo.settle(env.db, [request.id], 'failed', 'Request timed out.')
    recordExchangeStop(env.db, request.causalChainId)
    expect(() => requestStates.retryMessage(env.db, request.id)).toThrow(
      /in an exchange you stopped/,
    )
    expect(messageRepo.get(env.db, request.id)?.state).toBe('failed')
  })

  test('a start gives back what the previous daemon was working on', () => {
    const message = messageRepo.send(env.db, { from: 'a1', to: 'a1', payload: 'x' })
    messageRepo.take(env.db, [message.id], 'inbox:gone')
    expect(messageRepo.releaseAllWorking(env.db)).toBe(1)
    expect(messageRepo.get(env.db, message.id)).toMatchObject({ state: 'waiting', readAt: null })
  })

  test('an Agent that can only answer its sender is told its reply is the one message it has', async () => {
    agentRepo.insert(env.db, {
      id: 'a2',
      profileId: 'p',
      name: 'Trip Planner',
      modelOverride: null,
      reasoningLevel: 'medium',
      status: 'idle',
      teamId: env.teamId,
    })
    messageRepo.send(env.db, { from: 'a2', to: 'a1', payload: 'Which budget line?' })
    await scheduler._tickOnce()
    expect(turnCalls.at(-1)?.message).not.toContain('lets you only answer')

    teamPolicyRepo.update(env.db, env.teamId, {
      edges: [{ from: 'a1', to: 'a2', answersOnly: true }],
    })
    messageRepo.send(env.db, { from: 'a2', to: 'a1', payload: 'Draft the budget and send it.' })
    await scheduler._tickOnce()
    const woken = turnCalls.at(-1)?.message ?? ''
    expect(woken).toContain('You MUST reply to the 1 new message above')
    expect(woken).toContain(
      'Team Policy lets you only answer Trip Planner: for each of these messages your reply is the one message you can send its sender.',
    )
    expect(woken).toContain('send the reply with the result, not an acknowledgement')
  })

  test('a woken Agent reads the exchange its messages continue, and when to end it', async () => {
    agentRepo.insert(env.db, {
      id: 'a2',
      profileId: 'p',
      name: 'Producer',
      modelOverride: null,
      reasoningLevel: 'medium',
      status: 'idle',
      teamId: env.teamId,
    })
    const asked = messageRepo.send(env.db, {
      from: 'a1',
      to: 'a2',
      payload: JSON.stringify({ text: 'Make the demo.' }),
    })
    messageRepo.markRead(env.db, asked.id)
    messageRepo.send(env.db, {
      from: 'a2',
      to: 'a1',
      replyTo: asked.id,
      causalChainId: asked.id,
      causalHop: 1,
      payload: JSON.stringify({ text: 'Done: demo.mp4' }),
    })
    await scheduler._tickOnce()
    const wake = turnCalls.at(-1)?.message ?? ''
    expect(wake).toContain(
      "These messages continue an exchange between Agents that began with A's message to Producer. Before them:\n- A → Producer: Make the demo.",
    )
    expect(wake).toContain(
      'Keep this exchange going only while it moves that first request forward.',
    )
    // It comes after the messages and what to do with them.
    expect(wake.indexOf('Done: demo.mp4')).toBeLessThan(wake.indexOf('These messages continue'))
  })

  test('mail an inbox turn had when the daemon stopped is unread again for the next start', async () => {
    agentRepo.insert(env.db, {
      id: 'a2',
      profileId: 'p',
      name: 'Sender',
      modelOverride: null,
      reasoningLevel: 'medium',
      status: 'idle',
      teamId: env.teamId,
    })
    const message = messageRepo.send(env.db, {
      from: 'a2',
      to: 'a1',
      payload: JSON.stringify({ text: 'Can you check the logo?' }),
    })
    const registry = () =>
      (globalThis as unknown as Record<symbol, { stopping?: boolean } | undefined>)[
        Symbol.for('bazilion.agent-cancel.registry')
      ]
    // The daemon begins to stop while the turn runs, and the turn is cut short.
    turnPlans.push({
      abort: true,
      during: () => {
        const state = registry()
        if (state) state.stopping = true
      },
    })
    try {
      await scheduler._tickOnce()
      expect(turnCalls).toHaveLength(1)
      expect(messageRepo.get(env.db, message.id)?.readAt).toBeNull()
    } finally {
      const state = registry()
      if (state) state.stopping = false
    }
    // Stopped by the owner instead, the mail was read.
    turnPlans.push({ abort: true })
    await scheduler._tickOnce()
    expect(messageRepo.get(env.db, message.id)?.readAt).not.toBeNull()
  })

  test('a failed inbox turn preparation leaves the messages unread and retries with backoff', async () => {
    agentRepo.insert(env.db, {
      id: 'a2',
      profileId: 'p',
      name: 'Sender',
      modelOverride: null,
      reasoningLevel: 'medium',
      status: 'idle',
      teamId: env.teamId,
    })
    const message = messageRepo.send(env.db, {
      from: 'a2',
      to: 'a1',
      payload: JSON.stringify({ text: 'inbox task' }),
    })
    prepareError = new Error('BAZILION_BASH_SANDBOX must be "off" or "docker", received: bogus')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const retryDelays = () =>
      warn.mock.calls
        .map(([line]) => String(line))
        .filter((line) => line.includes('"inbox_wake_unavailable"'))
        .map((line) => (JSON.parse(line) as { retryInMs?: number }).retryInMs)
    const failedAt = Date.now()
    await scheduler._tickOnce()
    expect(turnCalls).toEqual([])
    expect(messageRepo.get(env.db, message.id)?.readAt).toBeNull()
    expect(messageRepo.listRecipientsWithUnread(env.db)).toEqual(['a1'])
    expect(retryDelays()).toEqual([10_000])
    const failures = () =>
      projectAttention(env.db, { state: 'open', kind: 'turn_failure' }).items.filter(
        (item) => item.agentId === 'a1',
      )
    expect(failures()).toMatchObject([{ title: 'Turn for new mail failed' }])

    // A lasting failure backs off instead of retrying on every tick, doubling each time.
    vi.setSystemTime(failedAt + 9_999)
    await scheduler._tickOnce()
    expect(retryDelays()).toEqual([10_000])
    vi.setSystemTime(failedAt + 10_000)
    await scheduler._tickOnce()
    expect(retryDelays()).toEqual([10_000, 20_000])
    expect(messageRepo.get(env.db, message.id)?.readAt).toBeNull()

    prepareError = null
    vi.setSystemTime(failedAt + 29_999)
    await scheduler._tickOnce()
    expect(turnCalls).toEqual([])
    // Retried, it is still one item.
    expect(failures()).toHaveLength(1)
    vi.setSystemTime(failedAt + 30_000)
    await scheduler._tickOnce()
    expect(turnCalls).toHaveLength(1)
    expect(messageRepo.get(env.db, message.id)?.readAt).not.toBeNull()
    // Once the wake-up starts, the item that said it could not is gone.
    expect(failures()).toEqual([])

    // A started turn clears the backoff: the next message is delivered on the next tick.
    const next = messageRepo.send(env.db, {
      from: 'a2',
      to: 'a1',
      payload: JSON.stringify({ text: 'second inbox task' }),
    })
    await scheduler._tickOnce()
    expect(turnCalls).toHaveLength(2)
    expect(messageRepo.get(env.db, next.id)?.readAt).not.toBeNull()
  })

  test('an inbox turn that fails is listed in Attention: the mail was read', async () => {
    agentRepo.insert(env.db, {
      id: 'a2',
      profileId: 'p',
      name: 'Sender',
      modelOverride: null,
      reasoningLevel: 'medium',
      status: 'idle',
      teamId: env.teamId,
    })
    messageRepo.send(env.db, { from: 'a2', to: 'a1', payload: JSON.stringify({ text: 'go' }) })
    turnPlans.push({
      frames: [
        { kind: 'event', event: { type: 'error', error: '401 Unauthorized: invalid x-api-key' } },
        { kind: 'done', messages: [] },
      ] as ChatFrame[],
    })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    await scheduler._tickOnce()
    const items = projectAttention(env.db, { state: 'open', kind: 'turn_failure' }).items.filter(
      (item) => item.agentId === 'a1',
    )
    expect(items).toMatchObject([
      {
        title: 'Turn for new mail failed',
        diagnostic: 'The provider refused the credentials: 401 Unauthorized: invalid x-api-key',
        href: `/?agent=a1&section=mailbox`,
      },
    ])
  })

  test('an inbox or wake turn whose request was made again and then answered did not fail', async () => {
    agentRepo.insert(env.db, {
      id: 'a2',
      profileId: 'p',
      name: 'Sender',
      modelOverride: null,
      reasoningLevel: 'medium',
      status: 'idle',
      teamId: env.teamId,
    })
    messageRepo.send(env.db, { from: 'a2', to: 'a1', payload: JSON.stringify({ text: 'go' }) })
    turnPlans.push({ frames: recovered() })
    await scheduler._tickOnce()
    const { queueWake, _resetWakesForTest } = await import('../../src/lib/wakes.ts')
    _resetWakesForTest()
    queueWake({
      id: 'job:1',
      agentId: 'a1',
      conversationId: seedRegisteredConversation(env.db, env.paths, 'a1').id,
      summary: 'Background job job-1 ended',
      text: 'Background job job-1 ended with exit code 0.',
      at: Date.now(),
    })
    turnPlans.push({ frames: recovered() })
    await scheduler._tickOnce()
    expect(turnCalls).toHaveLength(2)
    expect(projectAttention(env.db, { state: 'open', kind: 'turn_failure' }).items).toEqual([])
  })

  test('an inbox turn stopped by the operator is not a failure; one that throws after it starts is', async () => {
    agentRepo.insert(env.db, {
      id: 'a2',
      profileId: 'p',
      name: 'Sender',
      modelOverride: null,
      reasoningLevel: 'medium',
      status: 'idle',
      teamId: env.teamId,
    })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const failures = () =>
      projectAttention(env.db, { state: 'open', kind: 'turn_failure' }).items.filter(
        (item) => item.agentId === 'a1',
      )
    messageRepo.send(env.db, { from: 'a2', to: 'a1', payload: JSON.stringify({ text: 'one' }) })
    turnPlans.push({
      abort: true,
      frames: [{ kind: 'event', event: { type: 'error', error: 'cancelled' } }] as ChatFrame[],
    })
    await scheduler._tickOnce()
    expect(failures()).toEqual([])

    messageRepo.send(env.db, { from: 'a2', to: 'a1', payload: JSON.stringify({ text: 'two' }) })
    turnPlans.push({ error: new Error('ChatGPT sign-in expired') })
    await scheduler._tickOnce()
    expect(failures()).toMatchObject([{ title: 'Turn for new mail failed' }])
    expect(failures()[0]?.diagnostic).toContain('ChatGPT sign-in expired')
  })

  test('an acknowledged wake-up that cannot start stays acknowledged while it is retried', async () => {
    agentRepo.insert(env.db, {
      id: 'a2',
      profileId: 'p',
      name: 'Sender',
      modelOverride: null,
      reasoningLevel: 'medium',
      status: 'idle',
      teamId: env.teamId,
    })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    messageRepo.send(env.db, { from: 'a2', to: 'a1', payload: JSON.stringify({ text: 'one' }) })
    prepareError = new Error('BAZILION_BASH_SANDBOX must be "off" or "docker", received: bogus')
    const failedAt = Date.now()
    await scheduler._tickOnce()
    const open = () =>
      projectAttention(env.db, { state: 'open', kind: 'turn_failure' }).items.filter(
        (item) => item.agentId === 'a1',
      )
    const key = open()[0]?.key ?? ''
    vi.setSystemTime(failedAt + 1_000)
    acknowledgeAttention(env.db, key, true)
    vi.setSystemTime(failedAt + 10_000)
    await scheduler._tickOnce()
    expect(open()).toEqual([])
  })

  test('archived Agents get no scheduled or inbox turns until they are unarchived', async () => {
    agentRepo.insert(env.db, {
      id: 'a2',
      profileId: 'p',
      name: 'Sender',
      modelOverride: null,
      reasoningLevel: 'medium',
      status: 'idle',
      teamId: env.teamId,
    })
    const message = messageRepo.send(env.db, {
      from: 'a2',
      to: 'a1',
      payload: JSON.stringify({ text: 'mail from before the archive' }),
    })
    // This dispatch was materialized before the archive: it is cancelled when it fires.
    const { trigger, dispatch } = materialize()
    agentRepo.archive(env.db, 'a1')
    expect(messageRepo.listRecipientsWithUnread(env.db)).toEqual([])
    expect(triggerRepo.listEnabled(env.db)).toEqual([])

    await scheduler._tickOnce()
    vi.setSystemTime(Date.now() + 120_000)
    await scheduler._tickOnce()
    expect(turnCalls).toEqual([])
    expect(messageRepo.get(env.db, message.id)?.readAt).toBeNull()
    expect(triggerDispatchRepo.listForTrigger(env.db, trigger.id)).toEqual([
      expect.objectContaining({
        id: dispatch.id,
        status: 'cancelled',
        error: 'agent is archived',
      }),
    ])

    // Once unarchived, the waiting mail is delivered and the trigger fires again.
    agentRepo.unarchive(env.db, 'a1')
    await scheduler._tickOnce()
    await scheduler._tickOnce()
    expect(messageRepo.get(env.db, message.id)?.readAt).not.toBeNull()
    expect(turnCalls.map((call) => call.message)).toEqual(
      expect.arrayContaining([
        'scheduled work',
        expect.stringContaining('mail from before the archive'),
      ]),
    )
    expect(triggerDispatchRepo.listForTrigger(env.db, trigger.id)).toHaveLength(2)
  })

  test('an Agent in a lifecycle mutation is skipped until it ends, without holding up the tick', async () => {
    const { runAgentLifecycleMutation } = await import('../../src/lib/agent-cancel.ts')
    const message = messageRepo.send(env.db, {
      from: 'a1',
      to: 'a1',
      payload: JSON.stringify({ text: 'waiting inbox work' }),
    })
    let finish: () => void = () => {}
    const mutation = runAgentLifecycleMutation(
      'a1',
      () => new Promise<void>((resolve) => (finish = resolve)),
    )
    await scheduler._tickOnce()
    expect(turnCalls).toEqual([])
    expect(messageRepo.get(env.db, message.id)?.readAt).toBeNull()
    finish()
    await mutation
    await scheduler._tickOnce()
    expect(messageRepo.get(env.db, message.id)?.readAt).not.toBeNull()
    expect(turnCalls.map((call) => call.message)).toEqual([
      expect.stringContaining('waiting inbox work'),
    ])
  })

  test('a failed turn is recorded once as failed, shows in Attention and is never retried', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    turnPlans.push({
      frames: [
        { kind: 'event', event: { type: 'error', error: 'provider unavailable' } },
        { kind: 'done', messages: [] },
      ],
    })
    const { dispatch } = materialize()

    await scheduler._tickOnce()
    // Well past the old retry delays, still before the trigger's next 60 s occurrence.
    vi.setSystemTime(Date.now() + 30_000)
    await scheduler._tickOnce()

    expect(turnCalls).toHaveLength(1)
    expect(triggerDispatchRepo.get(env.db, dispatch.id)).toMatchObject({
      status: 'failed',
      error: 'provider unavailable',
      finishedAt: expect.any(Number),
    })
    const failureItem = projectAttention(env.db, { state: 'open', limit: 100 }).items.find(
      (item) => item.kind === 'schedule_failure' && item.sourceId === dispatch.id,
    )
    expect(failureItem?.severity).toBe('error')
    expect(failureItem?.diagnostic).toBe('provider unavailable')
  })

  // Pi makes a refused request again by itself; the reply that follows is how the turn ended.
  const recovered = (): ChatFrame[] => [
    { kind: 'event', event: { type: 'error', error: '529 overloaded' } },
    {
      kind: 'done',
      messages: [
        { role: 'user', content: 'go', at: 1 },
        { role: 'assistant', content: 'Done after all.', at: 2 },
      ],
    },
  ]

  test('a run whose request was refused and made again succeeded, and Attention is quiet', async () => {
    turnPlans.push({ frames: recovered() })
    const { dispatch } = materialize()
    await scheduler._tickOnce()
    expect(triggerDispatchRepo.get(env.db, dispatch.id)).toMatchObject({
      status: 'succeeded',
      error: null,
    })
    expect(projectAttention(env.db, { state: 'open', limit: 100 }).items).toEqual([])

    // The last thing that went wrong is why a run failed, not the first.
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    turnPlans.push({
      frames: [
        { kind: 'event', event: { type: 'error', error: '529 overloaded' } },
        { kind: 'event', event: { type: 'error', error: 'the provider gave up' } },
        {
          kind: 'done',
          messages: [
            { role: 'user', content: 'go', at: 1 },
            { role: 'assistant', content: '', stopped: 'failed', at: 2 },
          ],
        },
      ],
    })
    const second = materialize().dispatch
    await scheduler._tickOnce()
    expect(triggerDispatchRepo.get(env.db, second.id)).toMatchObject({
      status: 'failed',
      error: 'the provider gave up',
    })
  })

  test("a schedule's runs are the owner's work, told to their devices, unless it is quiet", async () => {
    materialize()
    await scheduler._tickOnce()
    const quiet = triggerRepo.insert(env.db, {
      agentId: 'a1',
      kind: 'interval',
      intervalSec: 60,
      message: 'quiet work',
      notify: false,
    })
    triggerDispatchRepo.materialize(env.db, {
      conversationId: seedRegisteredConversation(env.db, env.paths, 'a1').id,
      triggerId: quiet.id,
      agentId: 'a1',
      scheduledAt: Date.now(),
    })
    await scheduler._tickOnce()
    expect(turnCalls.map((call) => call.message)).toEqual(['scheduled work', 'quiet work'])
    expect(ownerTurns).toEqual([true, false])
  })

  test('a busy Agent keeps the occurrence pending until it is free', async () => {
    const { dispatch } = materialize()
    registerAgent('a1', new AbortController())

    await scheduler._tickOnce()
    expect(triggerDispatchRepo.get(env.db, dispatch.id)).toMatchObject({
      status: 'pending',
      startedAt: null,
    })
    expect(turnCalls).toEqual([])

    unregisterAgent('a1')
    await scheduler._tickOnce()
    expect(turnCalls).toHaveLength(1)
    expect(triggerDispatchRepo.get(env.db, dispatch.id)?.status).toBe('succeeded')
  })

  test('coalesces later interval occurrences while one busy dispatch remains open', async () => {
    const baseline = Date.now()
    const trigger = triggerRepo.insert(env.db, {
      agentId: 'a1',
      kind: 'interval',
      intervalSec: 1,
      message: 'coalesced work',
    })
    registerAgent('a1', new AbortController())

    vi.setSystemTime(baseline + 1_000)
    await scheduler._tickOnce()
    vi.setSystemTime(baseline + 5_000)
    await scheduler._tickOnce()

    const dispatches = triggerDispatchRepo.listForTrigger(env.db, trigger.id)
    expect(dispatches).toHaveLength(1)
    expect(dispatches[0]).toMatchObject({ scheduledAt: baseline + 1_000, status: 'pending' })
    expect(triggerRepo.get(env.db, trigger.id)?.lastFiredAt).toBe(baseline + 5_000)

    unregisterAgent('a1')
    await scheduler._tickOnce()
    expect(turnCalls).toHaveLength(1)
    expect(triggerDispatchRepo.get(env.db, dispatches[0]?.id as string)?.status).toBe('succeeded')
  })

  test('a run interrupted by a daemon stop is failed at boot and never re-run', async () => {
    const { dispatch } = materialize()
    // The daemon died while this occurrence was running.
    expect(triggerDispatchRepo.start(env.db, dispatch.id)).toBe(true)

    triggerDispatchRepo.failInterrupted(env.db)
    await scheduler._tickOnce()

    expect(turnCalls).toEqual([])
    expect(triggerDispatchRepo.get(env.db, dispatch.id)).toMatchObject({
      status: 'failed',
      error: triggerDispatchRepo.INTERRUPTED,
    })
  })

  test('a run the daemon stop cut short still runs: the next start goes on with it, or fails it', async () => {
    // The daemon's stop: no new run starts, and every turn that runs is cut short.
    turnPlans.push({
      during: () => {
        void scheduler.stopScheduler()
        void stopAgentTurns()
      },
    })
    const { dispatch } = materialize()

    try {
      await scheduler._tickOnce()
    } finally {
      _resetAgentTurnsForTest()
    }

    // Nothing is said about it yet: the start that follows decides (lib/cut-turns.ts).
    expect(triggerDispatchRepo.get(env.db, dispatch.id)).toMatchObject({
      status: 'running',
      error: null,
    })
    // One whose turn that start goes on with is left running; any other is failed there.
    triggerDispatchRepo.failInterrupted(env.db, [dispatch.id])
    expect(triggerDispatchRepo.get(env.db, dispatch.id)?.status).toBe('running')
    triggerDispatchRepo.failInterrupted(env.db)
    expect(triggerDispatchRepo.get(env.db, dispatch.id)).toMatchObject({
      status: 'failed',
      error: triggerDispatchRepo.INTERRUPTED,
    })
  })

  test('an aborted turn is recorded as cancelled instead of succeeded', async () => {
    turnPlans.push({ abort: true, frames: [{ kind: 'done', messages: [] }] })
    const { dispatch } = materialize()

    await scheduler._tickOnce()

    expect(triggerDispatchRepo.get(env.db, dispatch.id)).toMatchObject({
      status: 'cancelled',
      error: 'agent turn cancelled',
    })
  })

  test('a cron minute missed while the daemon was down does not fire after restart', async () => {
    // Local wall-clock times: cron matches in the daemon's own timezone.
    const at = (day: number, hour: number, minute: number) =>
      new Date(2026, 0, day, hour, minute).getTime()
    vi.setSystemTime(at(14, 8, 0))
    const trigger = triggerRepo.insert(env.db, {
      agentId: 'a1',
      kind: 'cron',
      cronExpr: '0 9 * * *',
      message: 'daily work',
    })
    vi.setSystemTime(at(14, 8, 59))
    await scheduler._tickOnce()
    // Down across 09:00; the first tick after the restart is at 09:01.
    vi.setSystemTime(at(14, 9, 1))
    await scheduler._tickOnce()
    expect(triggerDispatchRepo.listForTrigger(env.db, trigger.id)).toEqual([])

    vi.setSystemTime(at(15, 9, 0))
    await scheduler._tickOnce()
    vi.setSystemTime(at(15, 9, 0) + 30_000)
    await scheduler._tickOnce()
    expect(triggerDispatchRepo.listForTrigger(env.db, trigger.id)).toEqual([
      expect.objectContaining({ scheduledAt: at(15, 9, 0), status: 'succeeded' }),
    ])
    expect(turnCalls).toHaveLength(1)
  })

  test('a one-time schedule runs once at its time, then is done; a missed one runs at start', async () => {
    const start = Date.now()
    const once = triggerRepo.insert(env.db, {
      agentId: 'a1',
      kind: 'once',
      runAt: start + 120_000,
      message: 'call the bank',
    })
    await scheduler._tickOnce()
    expect(turnCalls).toEqual([])
    // The daemon was down at its time: the first tick after it runs it, once.
    vi.setSystemTime(start + 600_000)
    await scheduler._tickOnce()
    await scheduler._tickOnce()
    expect(triggerDispatchRepo.listForTrigger(env.db, once.id)).toEqual([
      expect.objectContaining({ scheduledAt: start + 120_000, status: 'succeeded' }),
    ])
    expect(turnCalls).toEqual([{ agentId: 'a1', message: 'call the bank' }])
    const done = triggerRepo.get(env.db, once.id)
    expect(done && triggerRepo.onceDone(done)).toBe(true)
    const { nextRunAt } = await import('../../src/lib/trigger-timing.ts')
    expect(done && nextRunAt(done)).toBeNull()
    // Moved to a new time, it is due again.
    triggerRepo.setTiming(env.db, once.id, { kind: 'once', runAt: start + 900_000 })
    vi.setSystemTime(start + 900_000)
    await scheduler._tickOnce()
    expect(turnCalls).toHaveLength(2)
  })

  test('a one-time schedule whose run never started is due again, also when moved while one runs', async () => {
    const start = Date.now()
    const once = triggerRepo.insert(env.db, {
      agentId: 'a1',
      kind: 'once',
      runAt: start + 1000,
      message: 'once',
    })
    // Busy at its time: the run waits; paused and resumed, it has still not run.
    registerAgent('a1', new AbortController())
    vi.setSystemTime(start + 2000)
    await scheduler._tickOnce()
    expect(triggerDispatchRepo.listForTrigger(env.db, once.id)).toMatchObject([
      { status: 'pending' },
    ])
    triggerRepo.setEnabled(env.db, once.id, false)
    triggerRepo.setEnabled(env.db, once.id, true)
    const resumed = triggerRepo.get(env.db, once.id)
    expect(resumed && triggerRepo.onceDone(resumed)).toBe(false)
    unregisterAgent('a1')
    vi.setSystemTime(start + 3000)
    await scheduler._tickOnce()
    await scheduler._tickOnce()
    expect(turnCalls).toEqual([{ agentId: 'a1', message: 'once' }])

    // Moved while a run of it is open: it waits for that run, then runs at its new time.
    triggerRepo.setTiming(env.db, once.id, { kind: 'once', runAt: start + 5000 })
    const open = triggerDispatchRepo.materialize(env.db, {
      conversationId: seedRegisteredConversation(env.db, env.paths, 'a1').id,
      triggerId: once.id,
      agentId: 'a1',
      scheduledAt: start + 4000,
    })
    triggerDispatchRepo.start(env.db, open.id)
    vi.setSystemTime(start + 6000)
    await scheduler._tickOnce()
    const moved = triggerRepo.get(env.db, once.id)
    expect(moved && triggerRepo.onceDone(moved)).toBe(false)
    triggerDispatchRepo.finish(env.db, open.id, 'succeeded', null)
    await scheduler._tickOnce()
    await scheduler._tickOnce()
    expect(turnCalls).toHaveLength(2)
  })

  test("an Agent's own schedule runs in its conversation, told it is its own", async () => {
    const selected = seedRegisteredConversation(env.db, env.paths, 'a1').id
    const other = seedConversationTarget(join(env.paths.agentDir('a1'), 'sessions'), env.paths.home)
    conversations.create(env.db, 'a1', other.id)
    conversations.select(env.db, 'a1', selected)
    const own = triggerRepo.insert(env.db, {
      agentId: 'a1',
      kind: 'once',
      runAt: Date.now() + 1000,
      message: 'check the deploy',
      conversationId: other.id,
      setBy: 'agent',
    })
    vi.setSystemTime(Date.now() + 2000)
    await scheduler._tickOnce()
    expect(targets).toEqual([other.id])
    expect(turnCalls[0]?.message).toContain(`schedule ${own.id}`)
    expect(turnCalls[0]?.message).toMatch(/A schedule you set .* is due[\s\S]*check the deploy$/)

    // Its conversation gone, it runs in the selected one.
    const gone = triggerRepo.insert(env.db, {
      agentId: 'a1',
      kind: 'once',
      runAt: Date.now() + 1000,
      message: 'again',
      conversationId: 'deleted-conversation',
      setBy: 'agent',
    })
    vi.setSystemTime(Date.now() + 2000)
    await scheduler._tickOnce()
    expect(triggerDispatchRepo.listForTrigger(env.db, gone.id)).toEqual([
      expect.objectContaining({ conversationId: selected }),
    ])

    // Its conversation listed but its history unreadable: the selected one too, not never.
    const lost = seedConversationTarget(join(env.paths.agentDir('a1'), 'sessions'), env.paths.home)
    conversations.create(env.db, 'a1', lost.id)
    conversations.select(env.db, 'a1', selected)
    rmSync(join(env.paths.agentDir('a1'), 'sessions', `${lost.id}.jsonl`))
    const unreadable = triggerRepo.insert(env.db, {
      agentId: 'a1',
      kind: 'once',
      runAt: Date.now() + 1000,
      message: 'and again',
      conversationId: lost.id,
      setBy: 'agent',
    })
    vi.setSystemTime(Date.now() + 2000)
    await scheduler._tickOnce()
    expect(triggerDispatchRepo.listForTrigger(env.db, unreadable.id)).toEqual([
      expect.objectContaining({ conversationId: selected }),
    ])
  })

  describe('wakes', () => {
    async function wakes() {
      const module = await import('../../src/lib/wakes.ts')
      module._resetWakesForTest()
      return module
    }

    test('a wake starts a turn in its conversation once the Agent is free', async () => {
      const { queueWake } = await wakes()
      const conversation = seedRegisteredConversation(env.db, env.paths, 'a1').id
      const fired = vi.fn()
      queueWake({
        id: 'job:1',
        agentId: 'a1',
        conversationId: conversation,
        summary: 'Background job job-1 ended with exit code 0',
        text: 'Background job job-1 (`make`) ended with exit code 0.',
        at: Date.now(),
        onFired: fired,
      })
      const controller = new AbortController()
      registerAgent('a1', controller)
      await scheduler._tickOnce()
      expect(turnCalls).toHaveLength(0)
      unregisterAgent('a1')

      await scheduler._tickOnce()
      expect(turnCalls).toHaveLength(1)
      expect(targets).toEqual([conversation])
      expect(turnCalls[0]?.message).toMatch(
        /^\[\[bazilion:wake\]\]\nBackground job job-1 ended with exit code 0\n/,
      )
      expect(turnCalls[0]?.message).toContain('`make`')
      expect(fired).toHaveBeenCalledTimes(1)
      await scheduler._tickOnce()
      expect(turnCalls).toHaveLength(1)
    })

    test("a wake turn is the owner's when any of the work it reports was", async () => {
      const { queueWake } = await wakes()
      const conversation = seedRegisteredConversation(env.db, env.paths, 'a1').id
      const queue = (id: string, forOwner?: boolean) =>
        queueWake({
          id,
          agentId: 'a1',
          conversationId: conversation,
          summary: `update ${id}`,
          text: `text ${id}`,
          at: Date.now(),
          ...(forOwner === undefined ? {} : { forOwner }),
        })
      // What a schedule started: no device hears of its end.
      queue('job:night')
      await scheduler._tickOnce()
      expect(ownerTurns).toEqual([false])
      // Two updates in one turn, one of them the owner's work.
      queue('job:theirs', true)
      queue('job:other', false)
      await scheduler._tickOnce()
      expect(ownerTurns).toEqual([false, true])
    })

    test('wakes of one conversation share a turn; one no longer wanted is dropped', async () => {
      const { queueWake } = await wakes()
      const conversation = seedRegisteredConversation(env.db, env.paths, 'a1').id
      for (const [id, wanted] of [
        ['job:a', true],
        ['job:b', false],
        ['job:c', true],
      ] as const) {
        queueWake({
          id,
          agentId: 'a1',
          conversationId: conversation,
          summary: `update ${id}`,
          text: `text ${id}`,
          at: Date.now(),
          stillWanted: () => wanted,
        })
      }
      await scheduler._tickOnce()
      expect(turnCalls).toHaveLength(1)
      expect(turnCalls[0]?.message).toContain('2 updates')
      expect(turnCalls[0]?.message).toContain('text job:a')
      expect(turnCalls[0]?.message).toContain('text job:c')
      expect(turnCalls[0]?.message).not.toContain('text job:b')
    })

    test('a wake whose turn cannot start waits, and Attention says why', async () => {
      const { queueWake } = await wakes()
      const conversation = seedRegisteredConversation(env.db, env.paths, 'a1').id
      queueWake({
        id: 'image:1',
        agentId: 'a1',
        conversationId: conversation,
        summary: 'A picture is ready',
        text: 'It is saved.',
        at: Date.now(),
      })
      prepareError = new Error('The provider refused the credentials')
      await scheduler._tickOnce()
      expect(turnCalls).toHaveLength(0)
      expect(JSON.stringify(projectAttention(env.db).items)).toContain('Turn for an update failed')

      prepareError = null
      await scheduler._tickOnce()
      // Not yet: it waits out the pause first.
      expect(turnCalls).toHaveLength(0)
      vi.advanceTimersByTime(60_000)
      await scheduler._tickOnce()
      expect(turnCalls).toHaveLength(1)
      expect(turnCalls[0]?.message).toContain('A picture is ready')
    })

    test('a turn for an update that failed is given its updates again by Try again', async () => {
      const { queueWake } = await wakes()
      const { retryAttention } = await import('../../src/lib/attention-retry.ts')
      const conversation = seedRegisteredConversation(env.db, env.paths, 'a1').id
      queueWake({
        id: 'job:1',
        agentId: 'a1',
        conversationId: conversation,
        summary: 'Background job job-1 ended with exit code 0',
        text: 'It is done.',
        at: Date.now(),
        // As a job's end: no longer wanted once its turn has started.
        stillWanted: () => turnCalls.length === 0,
      })
      turnPlans.push({ error: new Error('The model server did not answer') })
      await scheduler._tickOnce()
      expect(turnCalls).toHaveLength(1)
      const [item] = projectAttention(env.db).items
      expect(item).toMatchObject({ title: 'Turn for an update failed', retry: 1 })

      expect(retryAttention(env.db, env.paths, item?.key ?? '')).toEqual({ retried: 1 })
      expect(projectAttention(env.db).items).toEqual([])
      await scheduler._tickOnce()
      expect(turnCalls).toHaveLength(2)
      expect(turnCalls[1]?.message).toContain('Background job job-1 ended with exit code 0')
    })

    test('a wake with no conversation left to read waits, and leaves the Agent free', async () => {
      const { queueWake } = await wakes()
      const { isActiveAgent } = await import('../../src/lib/agent-cancel.ts')
      const conversation = seedRegisteredConversation(env.db, env.paths, 'a1').id
      queueWake({
        id: 'job:1',
        agentId: 'a1',
        conversationId: conversation,
        summary: 'The job ended',
        text: 'It is done.',
        at: Date.now(),
      })
      // Neither its conversation nor the selected one (the same) can be read.
      rmSync(join(env.paths.agentDir('a1'), 'sessions', `${conversation}.jsonl`))
      await scheduler._tickOnce()
      expect(turnCalls).toHaveLength(0)
      expect(isActiveAgent('a1')).toBe(false)
    })
  })
})
