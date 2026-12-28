import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { ResolvedAgent } from '@bazilion/api-types'
import { expect, test, vi } from 'vitest'
import { resolvePaths } from '../../src/core/index.ts'
import type { MemoryBackend } from '../../src/runtime/memory/types.ts'
import { createBazilionSession } from '../../src/runtime/pi/session.ts'
import { refreshApiKeyForTurn } from '../../src/runtime/worker/api-key-refresh.ts'
import { createIpcClient } from '../../src/runtime/worker/ipc-client.ts'
import type {
  ApiKeyRefreshHost,
  IpcReply,
  IpcRequest,
} from '../../src/runtime/worker/ipc-protocol.ts'
import { spawnWorkerTurn } from '../../src/runtime/worker/spawn.ts'
import { seedConversationTarget } from '../fixtures/conversation.ts'

const request = { providerName: 'openai-codex' }

test('worker IPC disconnect rejects and clears a pending refresh request', async () => {
  let onMessage: ((message: unknown) => void) | undefined
  let onDisconnect: (() => void) | undefined
  const sent: IpcRequest[] = []
  const call = createIpcClient({
    send(message, done) {
      sent.push(message)
      done(null)
    },
    onMessage(listener) {
      onMessage = listener
    },
    onDisconnect(listener) {
      onDisconnect = listener
    },
  })
  const pending = call('refreshApiKey', request)
  const rejected = expect(pending).rejects.toThrow(/IPC channel disconnected/)

  expect(sent).toHaveLength(1)
  expect(sent[0]).toMatchObject({ type: 'rpc', method: 'refreshApiKey', args: request })
  onDisconnect?.()
  await rejected

  // A late credential-bearing reply after shutdown is ignored because the
  // pending correlation entry was cleared with the disconnect.
  const lateReply: IpcReply = {
    type: 'rpc-reply',
    id: sent[0]?.id ?? '',
    ok: true,
    result: 'late-access-token',
  }
  expect(() => onMessage?.(lateReply)).not.toThrow()
})

test('worker IPC refuses new requests after disconnect without calling send', async () => {
  let onDisconnect: (() => void) | undefined
  const send = vi.fn()
  const call = createIpcClient({
    send,
    onMessage() {},
    onDisconnect(listener) {
      onDisconnect = listener
    },
  })
  onDisconnect?.()

  await expect(call('refreshApiKey', request)).rejects.toThrow(/IPC channel disconnected/)
  expect(send).not.toHaveBeenCalled()
})

test('worker IPC cleans up and rejects when send throws synchronously', async () => {
  let onMessage: ((message: unknown) => void) | undefined
  let sent: IpcRequest | undefined
  const sendError = new Error('synthetic synchronous IPC send failure')
  const call = createIpcClient({
    send(message) {
      sent = message
      throw sendError
    },
    onMessage(listener) {
      onMessage = listener
    },
    onDisconnect() {},
  })

  await expect(call('refreshApiKey', request)).rejects.toBe(sendError)
  expect(sent).toBeDefined()
  expect(() =>
    onMessage?.({
      type: 'rpc-reply',
      id: sent?.id ?? '',
      ok: true,
      result: 'late-access-token',
    } satisfies IpcReply),
  ).not.toThrow()
})

test('spawned worker refreshes end-to-end without putting either token in ChatFrames', async () => {
  const home = mkdtempSync(join(tmpdir(), 'bazilion-worker-refresh-spawn-'))
  const paths = resolvePaths(home)
  const agent = resolvedOpenAICodexAgent(paths)
  mkdirSync(agent.agent.dir, { recursive: true })
  mkdirSync(agent.team.path, { recursive: true })
  const initialToken = 'initial-access-token-must-not-enter-frames'
  const refreshedToken = 'end-to-end-refreshed-token-must-not-enter-frames'
  const refresh = vi.fn(async () => refreshedToken)
  const frames: unknown[] = []

  try {
    for await (const frame of spawnWorkerTurn(
      {
        kind: 'agent_turn',
        memorySearch: 'keywords',
        repositoryInstructions: [],
        conversation: { id: '11111111-1111-4111-8111-111111111111' },
        agent,
        message: 'exercise refresh IPC',
        apiKey: initialToken,
        turnId: 'turn-spawn-integration',
        bashApprovalMode: 'auto_deny',
        contacts: [],
        withOperator: true,
      },
      {
        env: process.env,
        apiKeyRefreshHost: { refresh },
        workerEntryPath: fileURLToPath(
          new URL('../fixtures/worker-api-key-refresh-entry.ts', import.meta.url),
        ),
      },
    )) {
      frames.push(frame)
    }

    expect(refresh).toHaveBeenCalledOnce()
    expect(refresh).toHaveBeenCalledWith('openai-codex', expect.any(AbortSignal))
    expect(frames).toEqual([{ kind: 'done', messages: [] }])
    expect(JSON.stringify(frames)).not.toContain(initialToken)
    expect(JSON.stringify(frames)).not.toContain(refreshedToken)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('daemon refresh serves only the provider of this turn', async () => {
  const refresh = vi.fn(async () => 'fresh-access-token')
  const host: ApiKeyRefreshHost = { refresh }

  await expect(refreshApiKeyForTurn('openai-codex', 'openai-codex', host)).resolves.toBe(
    'fresh-access-token',
  )
  expect(refresh).toHaveBeenCalledOnce()
  expect(refresh).toHaveBeenCalledWith('openai-codex', undefined)

  await expect(refreshApiKeyForTurn('openai', 'openai-codex', host)).rejects.toThrow(
    /unexpected API key refresh provider/,
  )
  expect(refresh).toHaveBeenCalledOnce()
})

test('daemon rejects refresh before host invocation when the turn is already cancelled', async () => {
  const controller = new AbortController()
  controller.abort()
  const refresh = vi.fn(async () => 'must-not-return')

  await expect(
    refreshApiKeyForTurn('openai-codex', 'openai-codex', { refresh }, controller.signal),
  ).rejects.toThrow(/cancelled with the worker turn/)
  expect(refresh).not.toHaveBeenCalled()
})

test('daemon rejects a refresh request when this turn has no refresh host', async () => {
  await expect(refreshApiKeyForTurn('openai-codex', 'openai-codex', undefined)).rejects.toThrow(
    /refresh is unavailable for this worker turn/,
  )
})

test('daemon stops waiting when cancellation happens during refresh', async () => {
  const controller = new AbortController()
  let hostSignal: AbortSignal | undefined
  let resolveRefresh: ((token: string) => void) | undefined
  const pending = new Promise<string>((resolve) => {
    resolveRefresh = resolve
  })
  const refresh = vi.fn((_providerName: string, signal?: AbortSignal) => {
    hostSignal = signal
    return pending
  })

  const result = refreshApiKeyForTurn(
    'openai-codex',
    'openai-codex',
    { refresh },
    controller.signal,
  )
  controller.abort()

  await expect(result).rejects.toThrow(/cancelled with the worker turn/)
  expect(hostSignal?.aborted).toBe(true)
  resolveRefresh?.('late-access-token')
})

test('daemon redacts host errors and rejects empty host results', async () => {
  const tokenSentinel = 'secret-access-token-must-not-leak'
  let exposedError: unknown
  try {
    await refreshApiKeyForTurn('openai-codex', 'openai-codex', {
      refresh: async () => {
        throw new Error(`upstream rejected Authorization: Bearer ${tokenSentinel}`)
      },
    })
  } catch (error) {
    exposedError = error
  }
  expect(exposedError).toBeInstanceOf(Error)
  expect((exposedError as Error).message).toMatch(/provider credential refresh failed/)
  expect((exposedError as Error).message).not.toContain(tokenSentinel)
  expect(String(exposedError)).not.toContain(tokenSentinel)
  expect(JSON.stringify(exposedError)).not.toContain(tokenSentinel)

  await expect(
    refreshApiKeyForTurn('openai-codex', 'openai-codex', { refresh: async () => '' }),
  ).rejects.toThrow(/invalid token/)
})

test('Bazilion session gives pi the IPC-backed refresher for openai-codex', async () => {
  const home = mkdtempSync(join(tmpdir(), 'bazilion-worker-refresh-'))
  const paths = resolvePaths(home)
  const agentDir = paths.agentDir('agent-1')
  const teamDir = paths.teamDir('team-1')
  mkdirSync(agentDir, { recursive: true })
  mkdirSync(teamDir, { recursive: true })

  const agent = {
    agent: {
      id: 'agent-1',
      profileId: 'profile-1',
      name: 'Agent One',
      modelOverride: null,
      fallbackModel: null,
      reasoningLevel: 'medium',
      status: 'idle',
      dir: agentDir,
      teamId: 'team-1',
      telegramTopicId: null,
      telegramMirrorMode: 'minimal',
      telegramIconEmoji: null,
      createdAt: 0,
      archivedAt: null,
    },
    profile: {
      id: 'profile-1',
      name: 'Profile One',
      dir: paths.profileDir('profile-1'),
      defaultModel: 'openai-codex:gpt-5.6-sol',
      skillsMode: 'selected',
      reasoningLevel: 'medium',
      fallbackModel: null,
      abilityModels: {},
      createdAt: 0,
      updatedAt: 0,
    },
    model: 'openai-codex:gpt-5.6-sol',
    reasoningLevel: 'medium',
    team: {
      id: 'team-1',
      name: 'Team One',
      path: teamDir,
      memoryPath: join(teamDir, '..', 'memory'),
      userMd: '',
      telegramTopicNameFormat: null,
      policyMode: 'open',
      readsAboutYou: false,
      createdAt: 0,
    },
    aboutYou: null,
    abilityModels: {},
    skills: [],
    contextWindowSetting: null,
  } satisfies ResolvedAgent
  const memory: MemoryBackend = {
    init: async () => {},
    read: async () => {
      throw new Error('unused')
    },
    write: async () => {
      throw new Error('unused')
    },
    search: async () => [],
    folders: async () => [],
    describeFolder: async () => [],
    list: async () => [],
    remove: async () => {},
  }
  const refreshApiKey = vi.fn(async () => 'session-refreshed-token')

  try {
    const handle = await createBazilionSession({
      conversation: seedConversationTarget(
        join(paths.agentDir(agent.agent.id), 'sessions'),
        agent.team.path,
      ),
      agent,
      paths,
      env: { BAZILION_BASH_SANDBOX: 'off', BAZILION_BASH_APPROVAL: 'off' },
      memory,
      apiKey: 'initial-access-token',
      refreshApiKey,
    })
    try {
      await expect(handle.session.agent.getApiKey?.('openai-codex')).resolves.toBe(
        'session-refreshed-token',
      )
      expect(refreshApiKey).toHaveBeenCalledWith('openai-codex')
      // A token refreshed mid-turn joins the redaction set for later tool output.
      expect(handle.redactionSecrets).toContain('session-refreshed-token')
      await expect(handle.session.agent.getApiKey?.('openai')).resolves.toBeUndefined()
    } finally {
      handle.dispose()
    }
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

function resolvedOpenAICodexAgent(paths: ReturnType<typeof resolvePaths>): ResolvedAgent {
  const agentDir = paths.agentDir('agent-1')
  return {
    agent: {
      id: 'agent-1',
      profileId: 'profile-1',
      name: 'Agent One',
      modelOverride: null,
      fallbackModel: null,
      reasoningLevel: 'medium',
      status: 'idle',
      dir: agentDir,
      teamId: 'team-1',
      telegramTopicId: null,
      telegramMirrorMode: 'minimal',
      telegramIconEmoji: null,
      createdAt: 0,
      archivedAt: null,
    },
    profile: {
      id: 'profile-1',
      name: 'Profile One',
      dir: paths.profileDir('profile-1'),
      defaultModel: 'openai-codex:gpt-5.6-sol',
      skillsMode: 'selected',
      reasoningLevel: 'medium',
      fallbackModel: null,
      abilityModels: {},
      createdAt: 0,
      updatedAt: 0,
    },
    model: 'openai-codex:gpt-5.6-sol',
    reasoningLevel: 'medium',
    team: {
      id: 'team-1',
      name: 'Team One',
      path: paths.teamDir('team-1'),
      memoryPath: paths.teamMemoryDir('team-1'),
      userMd: '',
      telegramTopicNameFormat: null,
      policyMode: 'open',
      readsAboutYou: false,
      createdAt: 0,
    },
    aboutYou: null,
    abilityModels: {},
    skills: [],
    contextWindowSetting: null,
  }
}
