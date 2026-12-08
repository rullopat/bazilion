import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import type { ChatFrame } from '@bazilion/api-types'
import type { Api, InputFile } from 'grammy'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { resolveAgent } from '../../src/core/agent/resolve.ts'
import { spawnAgent } from '../../src/core/agent/spawn.ts'
import { createProfile } from '../../src/core/profile/create.ts'
import * as agentRepo from '../../src/core/repos/agents.ts'
import * as results from '../../src/core/repos/results.ts'
import { resolveConversationTarget } from '../../src/lib/conversation-target.ts'
import { createResultHost, removeDeliveriesLeftBy } from '../../src/lib/result-host.ts'
import { setTelegramLive } from '../../src/lib/telegram/live.ts'
import { _resetMirrorForTest, mirrorAgentTurnFrame } from '../../src/lib/telegram/mirror.ts'
import { _resetOutboundQueueForTest } from '../../src/lib/telegram/outbound-queue.ts'
import { makeTestEnv, type TestEnv } from '../core/helpers.ts'

let env: TestEnv
let agentId: string
let conversationId: string
vi.mock('../../src/lib/ctx.ts', () => ({
  getCtx: () => ({ db: env.db, paths: env.paths, authToken: 'test-only' }),
}))
beforeEach(() => {
  env = makeTestEnv()
  createProfile(env.db, env.paths, { id: 'producer', defaultModel: 'lmstudio:test' })
  agentId = spawnAgent(env.db, env.paths, { profileId: 'producer', teamId: env.teamId }).id
  conversationId = resolveConversationTarget(env.db, env.paths, agentId).id
})
afterEach(() => {
  env.cleanup()
})
function host(signal = new AbortController().signal) {
  return createResultHost(
    env.db,
    resolveAgent(env.db, env.paths, agentId),
    conversationId,
    signal,
    env.paths.resultsIncomingDir,
  )
}
/** A copy as deliver_file's tool makes one: alone in a folder of its own in the incoming folder. */
function copied(content = 'captured', name = 'report.txt'): string {
  mkdirSync(env.paths.resultsIncomingDir, { recursive: true })
  const folder = mkdtempSync(join(env.paths.resultsIncomingDir, `${process.pid}-`))
  writeFileSync(join(folder, name), content)
  return join(folder, name)
}
function delivery(toolCallId = 'call') {
  return { toolCallId, name: 'report.txt', mimeType: 'text/plain', file: copied() }
}

test('a delivered file is saved for the turn’s Agent, Team and conversation, once per tool call', async () => {
  const result = await host().publish(delivery())
  expect(results.get(env.db, result.resultId)).toMatchObject({
    agentId,
    teamId: env.teamId,
    conversationId: conversationId,
    toolCallId: 'call',
    name: 'report.txt',
  })
  expect(results.read(env.db, result.resultId).toString()).toBe('captured')
  expect(await host().publish(delivery())).toEqual(result)
  await expect(host().publish(delivery('bad id'))).rejects.toThrow('tool call')
  await expect(host(AbortSignal.abort()).publish(delivery('other'))).rejects.toThrow()
  expect(results.list(env.db).total).toBe(1)
})

test('only a copy the tool made in the incoming folder is saved, never a path the Agent can change', async () => {
  const workspace = join(env.paths.home, 'elsewhere')
  mkdirSync(workspace)
  writeFileSync(join(workspace, 'report.txt'), 'the Agent’s own file')
  const inIncoming = join(env.paths.resultsIncomingDir, 'report.txt')
  mkdirSync(env.paths.resultsIncomingDir, { recursive: true })
  writeFileSync(inIncoming, 'not in a folder of its own')
  const folder = mkdtempSync(join(env.paths.resultsIncomingDir, `${process.pid}-`))
  symlinkSync(join(workspace, 'report.txt'), join(folder, 'link.txt'))
  for (const file of [join(workspace, 'report.txt'), inIncoming, join(folder, 'link.txt'), 42]) {
    await expect(
      host().publish({
        toolCallId: 'call',
        name: 'report.txt',
        mimeType: 'text/plain',
        file,
      } as never),
    ).rejects.toThrow('the copy its own tool made')
  }
  expect(readFileSync(join(workspace, 'report.txt'), 'utf8')).toBe('the Agent’s own file')
  expect(results.list(env.db).total).toBe(0)
})

test('what a worker left in the incoming folder goes when it is gone, and only its own', () => {
  const mine = copied()
  mkdirSync(join(env.paths.resultsIncomingDir, '1-other'), { recursive: true })
  removeDeliveriesLeftBy(process.pid, env.paths.resultsIncomingDir)
  expect(existsSync(dirname(mine))).toBe(false)
  expect(readdirSync(env.paths.resultsIncomingDir)).toEqual(['1-other'])
})

test('Telegram sends the saved bytes and keeps the result after a failed document send', async () => {
  const result = await host().publish(delivery())
  const event: ChatFrame = {
    kind: 'event',
    event: { type: 'file', result, name: 'report.txt', mimeType: 'text/plain' },
  }
  agentRepo.setTelegramTopicId(env.db, agentId, 42)
  let captured = ''
  const api = {
    sendMessage: vi.fn(),
    sendChatAction: vi.fn(),
    sendPhoto: vi.fn(),
    async sendDocument(_chat: number, input: InputFile) {
      const raw = await input.toRaw()
      if (!(raw instanceof Uint8Array)) throw new Error('Expected captured buffer')
      captured = Buffer.from(raw).toString()
      throw new Error('transport unavailable')
    },
  }
  setTelegramLive({ api: api as unknown as Api, chatId: -100123, db: env.db, paths: env.paths })
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    await mirrorAgentTurnFrame(agentId, event)
    expect(captured).toBe('captured')
    expect(results.list(env.db).total).toBe(1)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('telegram_mirror_file_failed'))
  } finally {
    warn.mockRestore()
    setTelegramLive(null)
    _resetMirrorForTest()
    _resetOutboundQueueForTest()
  }
})
