import type { IncomingMessage, ServerResponse } from 'node:http'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { PI_DEFAULT_MODELS } from '../../daemon/src/core/providers.ts'
import { selector, startSwap } from '../../daemon/test/lib/llama-swap-server.ts'
import { type MockLlm, reply, startLmStudioMock } from './fixtures/mock-lmstudio.ts'
import { startTestServer, type TestServer } from './server-fixture.ts'

// `bazilion provider connect` end to end on a home where nothing is set up yet: the same one
// call the web's "Connect and test" makes, against a model server that can be told to refuse.

let mock: MockLlm
let server: TestServer

beforeAll(async () => {
  mock = await startLmStudioMock()
  server = await startTestServer({}, { setupComplete: false })
})
afterAll(async () => {
  await server.stop()
  await mock.stop()
})

const rejectKey = (_req: IncomingMessage, res: ServerResponse) => {
  res.writeHead(401, { 'content-type': 'application/json' })
  res.end(
    JSON.stringify({ error: { message: 'Incorrect API key provided', code: 'invalid_api_key' } }),
  )
}

test('connect tests before it saves, switches the provider on and finishes first-run setup', async () => {
  const empty = await server.cli(['provider', 'list'])
  expect(empty.stdout).toContain('no provider is set up')
  // Until a provider works, the rest of the product is closed.
  expect((await server.cli(['agent', 'list'])).exitCode).not.toBe(0)

  mock.setFallback(rejectKey)
  const refused = await server.cli([
    'provider',
    'connect',
    'lmstudio',
    '--url',
    mock.url,
    '--models',
    'qwen3-coder-30b',
  ])
  expect(refused.exitCode).toBe(1)
  expect(refused.stderr).toContain('LM Studio asked for a key it did not get')
  expect(refused.stderr).toContain('details: 401')
  expect(refused.stderr).toContain('Nothing was saved.')
  expect((await server.cli(['provider', 'list'])).stdout).toContain('no provider is set up')

  mock.setFallback(reply('ready'))
  const connected = await server.cli([
    'provider',
    'connect',
    'lmstudio',
    '--url',
    mock.url,
    '--models',
    'qwen3-coder-30b, gemma-3-12b',
  ])
  expect(connected.exitCode).toBe(0)
  expect(connected.stdout).toContain('lmstudio: connected')
  expect(connected.stdout).toMatch(/qwen3-coder-30b answered in \d+\.\d s/)
  expect(connected.stdout).toContain('models: qwen3-coder-30b, gemma-3-12b')

  const listed = await server.cli(['provider', 'list'])
  expect(listed.stdout).toMatch(/lmstudio\s+working\s+2 models\s+chat\s+qwen3-coder-30b answered/)
  expect(listed.stdout).not.toContain('anthropic')
  expect((await server.cli(['provider', 'list', '--all'])).stdout).toMatch(/anthropic\s+not set up/)

  // One thing is left, and nobody answers it for the owner: where commands run (BAZ-114).
  expect(connected.stdout).toContain('One thing is left before the first Agent')
  // Suggested on the way, as at the end of first run in the web UI.
  expect(connected.stdout).toContain('bazilion chrome-extension')
  expect(connected.stdout).toContain('bazilion config set BAZILION_BASH_SANDBOX docker')
  expect(connected.stdout).toContain('bazilion config set BAZILION_BASH_SANDBOX off')
  const early = await server.cli(['agent', 'spawn', '--template', 'default'])
  expect(early.exitCode).not.toBe(0)
  expect(early.stderr).toContain('setup incomplete: say where Agents run commands first')
  // Docker is offered too, except on Windows.
  expect(early.stderr).toContain('bazilion config set BAZILION_BASH_SANDBOX off')
  const whoami = async () =>
    (await (
      await fetch(`${server.url}/api/auth/whoami`, {
        headers: { authorization: `Bearer ${server.token}` },
      })
    ).json()) as { setupComplete: boolean; setup: { model: boolean; commands: boolean } }
  expect(await whoami()).toMatchObject({
    setupComplete: false,
    setup: { model: true, commands: false },
  })
  // Nothing is shown as chosen, in the list of settings either.
  const settings = await server.cli(['config', 'list'])
  expect(settings.stdout).toMatch(/BAZILION_BASH_SANDBOX\s+config\s+\(not chosen yet\)/)
  expect(settings.stdout).toContain('Not chosen yet')
  // The Setup routes stay open, the setting among them, and what Setup lists.
  expect(
    (
      await fetch(`${server.url}/api/command-rules`, {
        headers: { authorization: `Bearer ${server.token}` },
      })
    ).status,
  ).toBe(200)
  expect(
    (await server.cli(['config', 'set', 'BAZILION_BASH_SANDBOX', 'nowhere'])).exitCode,
  ).not.toBe(0)
  expect((await server.cli(['config', 'set', 'BAZILION_BASH_SANDBOX', 'off'])).exitCode).toBe(0)
  expect(await whoami()).toMatchObject({
    setupComplete: true,
    setup: { model: true, commands: true },
  })

  // Setup is complete: the default template and Team exist, on the first model.
  const spawned = await server.cli(['agent', 'spawn', '--template', 'default'])
  expect(spawned.exitCode).toBe(0)
  expect((await server.cli(['agent-template', 'show', 'default'])).stdout).toContain(
    'lmstudio:qwen3-coder-30b',
  )

  // Said once, it cannot be taken away again: the fallback would be this computer.
  const removed = await server.cli(['config', 'rm', 'BAZILION_BASH_SANDBOX'])
  expect(removed.exitCode).not.toBe(0)
  expect(removed.stderr).toContain('has nothing to fall back on')
  expect(await whoami()).toMatchObject({ setupComplete: true })
  // Nothing is said twice.
  const again = await server.cli(['provider', 'connect', 'lmstudio', '--url', mock.url])
  expect(again.exitCode).toBe(0)
  expect(again.stdout).not.toContain('One thing is left')
})

test('provider test remembers the outcome; a paused provider says so', async () => {
  const ok = await server.cli(['provider', 'test', 'lmstudio'])
  expect(ok.exitCode).toBe(0)
  expect(ok.stdout).toMatch(/lmstudio: qwen3-coder-30b answered in/)

  mock.setFallback(rejectKey)
  const failed = await server.cli(['provider', 'test', 'lmstudio'])
  expect(failed.exitCode).toBe(1)
  expect(failed.stderr).toContain('LM Studio asked for a key it did not get')
  expect((await server.cli(['provider', 'list'])).stdout).toMatch(/lmstudio\s+failing/)

  mock.setFallback(reply('ready'))
  await server.cli(['provider', 'test', 'lmstudio'])
  expect((await server.cli(['provider', 'disable', 'lmstudio'])).stdout).toContain('disabled')
  expect((await server.cli(['provider', 'list'])).stdout).toMatch(/lmstudio\s+off/)
  expect((await server.cli(['provider', 'enable', 'lmstudio'])).stdout).toContain('enabled')
})

test('a local server that is off is not saved as connected', async () => {
  const address = 'http://127.0.0.1:1/v1'
  const off = await server.cli(['provider', 'connect', 'ollama', '--url', address])
  expect(off.exitCode).toBe(1)
  expect(off.stderr).toContain('Nothing answers at 127.0.0.1:1')
  expect(off.stderr).toContain('Nothing was saved.')
  expect((await server.cli(['provider', 'list'])).stdout).not.toContain('ollama')

  // Asked not to test, the address is saved for later.
  const later = await server.cli(['provider', 'connect', 'ollama', '--url', address, '--no-test'])
  expect(later.exitCode).toBe(0)
  expect(later.stdout).toContain('not tested')
  expect((await server.cli(['provider', 'list'])).stdout).toMatch(/ollama\s+not tested\s+0 models/)
  expect((await server.cli(['provider', 'disconnect', 'ollama', '--yes'])).exitCode).toBe(0)
})

test('llama-swap connects with the models it is told alone, and says which setting takes each of its other models', async () => {
  const swap = await startSwap()
  // Two more models, as a server may list them: a speech model that speaks every way, and one
  // of a server that does not say yet whether it takes a recording.
  const more: unknown[] = swap.listed.data
  const speech = (id: string, gufo: object) => ({
    id,
    architecture: { input_modalities: ['text'], output_modalities: ['audio'] },
    capabilities: { audio_speech: true },
    meta: {
      llamaswap: {
        type: 'model',
        aliases: [],
        multi_gufo: { modality: 'tts', route: '/v1/audio/speech', ...gufo },
      },
    },
    status: { value: 'unloaded' },
  })
  more.push(
    speech('voxcpm2', { voices: ['auto', 'voice-design'], reference_audio: 'optional' }),
    speech('older-cloner', { voices: ['voice-clone'] }),
  )
  try {
    // Told its chat models and to leave the rest, it takes nothing else (BAZ-168).
    const connected = await server.cli([
      'provider',
      'connect',
      'llama-swap',
      '--url',
      swap.url,
      '--models',
      'chat',
      '--no-abilities',
      '--no-test',
    ])
    expect(connected.exitCode).toBe(0)
    expect(connected.stdout).toContain('models: chat\n')
    expect(connected.stdout).not.toContain('also set')
    expect((await server.cli(['config', 'list'])).stdout).not.toContain('llama-swap:image')
    const shown = await server.cli(['provider', 'models', 'llama-swap'])
    // Its chat models only, each with its other names; its window from the server's listing, before
    // the model is loaded.
    expect(shown.stdout).toMatch(
      /## in use\n\s+chat\s+context: 524,288 tokens \(the server\)\s+sees images\s+reasoning: off, low, high, xhigh \(default high\)\s+now qwen4-35b; follows whichever model the server gives this name\n/,
    )
    expect(shown.stdout).toMatch(
      /## offered\n\s+chat\s+now qwen4-35b; follows whichever model the server gives this name\s+524k\s+sees images\s+reasoning: off, low, high, xhigh \(default high\)\s*\n\s+qwen4-35b\s+524k\s+sees images\s+reasoning: off, low, high, xhigh \(default high\)\s*\n/,
    )
    expect(shown.stdout).toMatch(
      /\n\s+qwen4-35b-1m\s+1M\s+sees images\s+reasoning: off, low, high, xhigh\s*\n\s+chat-1m\s+now qwen4-35b-1m;/,
    )
    expect(shown.stdout).toMatch(
      /## other models\n\s+qwen-image-2.1-turbo\s+images\s+bazilion config set BAZILION_IMAGE_MODEL llama-swap:qwen-image-2.1-turbo\n/,
    )
    // The models memory search runs on have their settings too; one Bazilion has no use for says so.
    expect(shown.stdout).toMatch(
      /\n\s+embeddinggemma-2\s+memory search by meaning\s+bazilion config set BAZILION_MEMORY_EMBEDDINGS llama-swap:embeddinggemma-2\n/,
    )
    expect(shown.stdout).toMatch(
      /\n\s+qwen3-reranker-0.6b\s+memory search, reranked\s+bazilion config set BAZILION_MEMORY_RERANKER llama-swap:qwen3-reranker-0.6b\n/,
    )
    // What only a model server of one's own does has its settings too (BAZ-167), and a speech
    // model has one for every way it speaks.
    for (const [model, kind, setting] of [
      ['qwen3-tts-voicedesign', 'speech', 'BAZILION_VOICE_DESIGN_MODEL'],
      ['qwen3-tts-base', 'speech', 'BAZILION_VOICE_CLONING_MODEL'],
      ['unlimited-svg', 'picture to SVG', 'BAZILION_SVG_MODEL'],
      ['pplx-decider-flash-v1.3', 'decisions', 'BAZILION_DECISIONS_MODEL'],
      ['qwen3guard-gen-4b', 'moderation', 'BAZILION_MODERATION_MODEL'],
      ['voxcpm2', 'speech', 'BAZILION_SPEECH_MODEL'],
      ['voxcpm2', 'speech', 'BAZILION_VOICE_DESIGN_MODEL'],
      ['voxcpm2', 'speech', 'BAZILION_VOICE_CLONING_MODEL'],
    ] as const) {
      const row = shown.stdout
        .split('\n')
        .find((line) => line.endsWith(`bazilion config set ${setting} llama-swap:${model}`))
      expect(row?.trim().split(/\s{2,}/), `${model} under ${setting}`).toEqual([
        model,
        kind,
        `bazilion config set ${setting} llama-swap:${model}`,
      ])
    }
    expect(shown.stdout).toMatch(/\n\s+older-cloner\s+speech\s+\(not used by Bazilion\)/)
    // What the server has that is not in use, and the one command that takes it all.
    expect(shown.stdout).toContain(
      [
        '## not in use yet',
        '  chat: qwen4-35b, qwen4, qwen4-35b-1m, chat-1m',
        '  BAZILION_IMAGE_MODEL llama-swap:image (now qwen-image-2.1-turbo)',
      ].join('\n'),
    )
    expect(shown.stdout).toContain('\n  BAZILION_MEMORY_SEARCH reranked\n')
    expect(shown.stdout.trimEnd().split('\n').at(-1)).toBe(
      '  take all of it: bazilion provider models llama-swap --all',
    )
    // The picture-to-SVG model is listed as a chat model is, and is not offered as one.
    expect(shown.stdout).not.toMatch(/## offered\n(?:.*\n)*?\s+unlimited-svg\s+33k/)

    // A selector (BAZ-158) is a chat model that says which models it stands for, with what all of
    // them have: the smaller window, and the reasoning levels they share.
    const models: unknown[] = swap.listed.data
    models.push({
      id: 'thinker',
      architecture: { input_modalities: ['text'], output_modalities: ['text'] },
      context_window: 65_536,
      reasoning: { mandatory: true, supported_efforts: ['medium'] },
      meta: { llamaswap: { type: 'model', aliases: [] } },
      status: { value: 'unloaded' },
    })
    swap.selectors = [
      selector('either-size', ['chat', 'qwen4-35b-1m'], {
        name: 'Either size',
        description: 'Whichever of the two is loaded.',
      }),
      selector('either-kind', ['thinker', 'chat']),
      selector('one-name', ['thinker']),
    ]
    const several = await server.cli(['provider', 'models', 'llama-swap'])
    expect(several.stdout).toMatch(
      /\n\s+either-size\s+Either size: one of 2 models, picked by the server at each request\s+524k\s+sees images\s+reasoning: off, low, high, xhigh\s*\n/,
    )
    // Models that reason and share no level are sent none.
    expect(several.stdout).toMatch(
      /\n\s+either-kind\s+one of 2 models, picked by the server at each request\s+66k\s+text only\s+reasoning: each model’s own\s*\n/,
    )
    // A name with one model behind it is that model.
    expect(several.stdout).toMatch(
      /\n\s+one-name\s+stands for thinker alone\s+66k\s+text only\s+reasoning: medium\s*\n/,
    )
    // Which models each stands for, in the server's order, below the list.
    expect(several.stdout).toContain(
      [
        '## names for several models',
        '  either-size: qwen4-35b, qwen4-35b-1m',
        '    Whichever of the two is loaded.',
        '  either-kind: thinker, qwen4-35b',
        '  one-name: thinker',
        '',
        '## other models',
      ].join('\n'),
    )
    const saved = await server.cli(['provider', 'models', 'llama-swap', 'chat,either-size'])
    expect(saved.exitCode).toBe(0)
    const used = await server.cli(['provider', 'models', 'llama-swap'])
    expect(used.stdout).toMatch(
      /\n\s+either-size\s+context: 524,288 tokens \(the server\)\s+sees images\s+reasoning: off, low, high, xhigh\s+Either size: one of 2 models, picked by the server at each request\n/,
    )
    const chosen = await server.cli(['config', 'set', 'BAZILION_SPEECH_MODEL', 'llama-swap:speech'])
    expect(chosen.exitCode).toBe(0)
    const fields = await server.cli(['config', 'list'])
    expect(fields.stdout).toContain('llama-swap:<model> (a model llama-swap lists)')
  } finally {
    await server.cli(['provider', 'disconnect', 'llama-swap', '--yes'])
    await swap.stop()
  }
})

test('llama-swap connects with everything it lists, and a connected one gives what it lists since (BAZ-168)', async () => {
  const swap = await startSwap()
  try {
    const connected = await server.cli(['provider', 'connect', 'llama-swap', '--url', swap.url])
    expect(connected.exitCode).toBe(0)
    // One short message, to the name its list starts with; every name it lists for chat is taken.
    expect(connected.stdout).toMatch(/chat answered in \d+\.\d s/)
    expect(connected.stdout).toContain('models: chat, qwen4-35b, qwen4, qwen4-35b-1m, chat-1m\n')
    expect(connected.stdout).toContain(
      [
        '  also set, for what had no model:',
        '    BAZILION_IMAGE_MODEL llama-swap:image (now qwen-image-2.1-turbo)',
        '    BAZILION_SVG_MODEL llama-swap:svg (now unlimited-svg)',
        '    BAZILION_VIDEO_MODEL llama-swap:video (now minimax-h3)',
        '    BAZILION_AUDIO_MODEL llama-swap:music (now yue2-3b)',
        '    BAZILION_TRANSCRIPTION_MODEL llama-swap:transcribe (now qwen3-asr)',
        '    BAZILION_SPEECH_MODEL llama-swap:speech (now qwen3-tts-customvoice)',
        '    BAZILION_VOICE_DESIGN_MODEL llama-swap:speech-design (now qwen3-tts-voicedesign)',
        '    BAZILION_VOICE_CLONING_MODEL llama-swap:speech-clone (now qwen3-tts-base)',
        '    BAZILION_DECISIONS_MODEL llama-swap:decide (now pplx-decider-flash-v1.3)',
        '    BAZILION_MODERATION_MODEL llama-swap:guard (now qwen3guard-gen-4b)',
        '    BAZILION_MEMORY_EMBEDDINGS llama-swap:embed (now embeddinggemma-2)',
        '    BAZILION_MEMORY_RERANKER llama-swap:rerank (now qwen3-reranker-0.6b)',
        '    BAZILION_MEMORY_SEARCH reranked',
      ].join('\n'),
    )
    const chats = swap.received.filter((request) => request.path === '/v1/chat/completions')
    expect(chats.map((request) => request.json?.model)).toEqual(['chat'])
    const status = await server.cli(['memory', 'status'])
    expect(status.stdout).toContain('llama-swap:embed')
    expect(status.stdout).toContain('llama-swap:rerank')
    const whole = await server.cli(['provider', 'models', 'llama-swap'])
    expect(whole.stdout).not.toContain('## not in use yet')
    expect((await server.cli(['provider', 'models', 'llama-swap', '--all'])).stdout).toBe(
      'everything llama-swap lists is in use\n',
    )

    // The server lists a model more, and a line has lost its model: both are said, and taken
    // together.
    const models: unknown[] = swap.listed.data
    models.push({
      id: 'newcomer',
      architecture: { input_modalities: ['text'], output_modalities: ['text'] },
      context_window: 131_072,
      meta: { llamaswap: { type: 'model', aliases: [] } },
      status: { value: 'unloaded' },
    })
    expect((await server.cli(['config', 'rm', 'BAZILION_VIDEO_MODEL'])).exitCode).toBe(0)
    const since = await server.cli(['provider', 'models', 'llama-swap'])
    expect(since.stdout).toContain(
      [
        '## not in use yet',
        '  chat: newcomer',
        '  BAZILION_VIDEO_MODEL llama-swap:video (now minimax-h3)',
        '  take all of it: bazilion provider models llama-swap --all',
      ].join('\n'),
    )
    const both = await server.cli(['provider', 'models', 'llama-swap', 'chat', '--all'])
    expect(both.exitCode).not.toBe(0)
    expect(both.stderr).toContain('give a list of models or --all, not both')
    const taken = await server.cli(['provider', 'models', 'llama-swap', '--all'])
    expect(taken.exitCode).toBe(0)
    expect(taken.stdout).toBe(
      [
        'added 1 chat model(s) to llama-swap',
        '  newcomer',
        'set, for what had no model:',
        '  BAZILION_VIDEO_MODEL llama-swap:video (now minimax-h3)',
        '',
      ].join('\n'),
    )
    const after = await server.cli(['provider', 'models', 'llama-swap'])
    expect(after.stdout).toMatch(
      /## in use\n\s+chat\s+context(?:.*\n)+?\s+newcomer\s+context: 131,072 tokens/,
    )
    expect(after.stdout).not.toContain('## not in use yet')

    // A model its list says nothing of may be one that embeds or transcribes: it is offered,
    // said to be so, and not taken with the rest.
    models.push({ id: 'plain-model', meta: { llamaswap: { type: 'model', aliases: [] } } })
    const plain = await server.cli(['provider', 'models', 'llama-swap'])
    expect(plain.stdout).toMatch(/\n\s+plain-model\s+the server does not say what it is for\n/)
    expect(plain.stdout).not.toContain('## not in use yet')
    const left = await server.cli(['provider', 'models', 'llama-swap', '--all'])
    expect(left.exitCode).toBe(0)
    expect(left.stdout).toBe(
      'not taken: plain-model (the server does not say what it is for; if it is a chat model, it is chosen by name: bazilion provider models llama-swap <list>)\n',
    )
    expect((await server.cli(['provider', 'models', 'llama-swap'])).stdout).not.toMatch(
      /## in use\n(?:.*\n)*?\s+plain-model\s+context/,
    )

    // A server that does not answer changes nothing, and says so.
    await swap.stop()
    const away = await server.cli(['provider', 'models', 'llama-swap', '--all'])
    expect(away.exitCode).not.toBe(0)
    expect(away.stderr).toMatch(/llama-swap does not answer: .+\. Nothing was changed\./)
    // A provider whose list says nothing of what its models are for is not taken whole: LM
    // Studio, connected here so that this does not count on another test.
    const studio = ['provider', 'connect', 'lmstudio', '--url', mock.url, '--no-test']
    expect((await server.cli([...studio, '--models', 'qwen3-coder-30b'])).exitCode).toBe(0)
    const other = await server.cli(['provider', 'models', 'lmstudio', '--all'])
    expect(other.exitCode).not.toBe(0)
    expect(other.stderr).toContain('--all is for a server that says what its models are for')
  } finally {
    await server.cli(['provider', 'disconnect', 'llama-swap', '--yes'])
    await swap.stop()
  }
})

test('a llama-swap that asks for a key connects with --key, and a list it refuses is said as refused', async () => {
  const swap = await startSwap()
  swap.key = 'the-key-it-asks-for'
  try {
    // Without its key nothing is connected: what the server answered is said, nothing is saved.
    const refused = await server.cli(['provider', 'connect', 'llama-swap', '--url', swap.url])
    expect(refused.exitCode).not.toBe(0)
    expect(refused.stderr).toContain('llama-swap asked for a key it did not get')
    expect(refused.stderr).toContain('details: 401 Unauthorized\nNothing was saved.')
    // With it, everything the server lists is taken, as from a server that asks for none.
    const keyed = ['provider', 'connect', 'llama-swap', '--url', swap.url]
    const connected = await server.cli([...keyed, '--key', 'the-key-it-asks-for'])
    expect(connected.exitCode).toBe(0)
    expect(connected.stdout).toMatch(/chat answered in \d+\.\d s/)
    expect(connected.stdout).toContain('models: chat, qwen4-35b, qwen4, qwen4-35b-1m, chat-1m\n')
    expect(connected.stdout).toContain('    BAZILION_IMAGE_MODEL llama-swap:image')
    // The key is never printed.
    expect(`${connected.stdout}${connected.stderr}`).not.toContain('the-key-it-asks-for')

    // The server is given another key: its list is refused, which is said as that, and not as
    // a server that does not answer.
    swap.key = 'another-key'
    const later = await server.cli(['provider', 'models', 'llama-swap', '--all'])
    expect(later.exitCode).not.toBe(0)
    expect(later.stderr).toContain(
      'llama-swap answers and does not list its models: 401 Unauthorized. It asks for an API key, or for another one than the one saved. Nothing was changed.',
    )
  } finally {
    await server.cli(['provider', 'disconnect', 'llama-swap', '--yes'])
    await swap.stop()
  }
})

test('llama-swap connected with --no-abilities takes its chat models and leaves every other setting (BAZ-168)', async () => {
  const swap = await startSwap()
  try {
    const connected = await server.cli([
      'provider',
      'connect',
      'llama-swap',
      '--url',
      swap.url,
      '--no-abilities',
      '--no-test',
    ])
    expect(connected.exitCode).toBe(0)
    expect(connected.stdout).toContain('models: chat, qwen4-35b, qwen4, qwen4-35b-1m, chat-1m\n')
    expect(connected.stdout).not.toContain('also set')
    // Every line is still without a model, and still offered.
    const listed = await server.cli(['provider', 'models', 'llama-swap'])
    expect(listed.stdout).toContain(
      [
        '## not in use yet',
        '  BAZILION_IMAGE_MODEL llama-swap:image (now qwen-image-2.1-turbo)',
      ].join('\n'),
    )
    expect(listed.stdout).toContain(
      '  BAZILION_MEMORY_EMBEDDINGS llama-swap:embed (now embeddinggemma-2)\n',
    )
    expect((await server.cli(['memory', 'status'])).stdout).toContain(
      'Missing: an embedding model is not chosen.',
    )
  } finally {
    await server.cli(['provider', 'disconnect', 'llama-swap', '--yes'])
    await swap.stop()
  }
})

test('a hosted provider connects with its suggested models; the key is never printed', async () => {
  const key = 'sk-ant-secret-0123456789'
  const connected = await server.cli([
    'provider',
    'connect',
    'anthropic',
    '--key',
    key,
    '--no-test',
  ])
  expect(connected.exitCode).toBe(0)
  expect(connected.stdout).toContain('anthropic: connected')
  expect(connected.stdout).toContain('not tested')
  // Pi's own default for the provider.
  expect(connected.stdout).toContain(`models: ${PI_DEFAULT_MODELS.anthropic}\n`)
  expect(connected.stdout + connected.stderr).not.toContain(key)
  expect((await server.cli(['provider', 'list'])).stdout).toMatch(
    /anthropic\s+not tested\s+1 model\b/,
  )

  const models = await server.cli(['provider', 'models', 'anthropic'])
  expect(models.stdout).toContain('## in use')
  // A window in the unit every token count uses: 1M, 200k (never K).
  expect(models.stdout).toMatch(
    /claude-fable-5-2\s+Claude Fable 5\.2\s+[\d.]+[kM]\s+sees images\s+\$[\d.]+ in/,
  )
  expect(models.stdout).toContain('suggested')

  // A media account has no chat models: its key alone is saved.
  const media = await server.cli(['provider', 'connect', 'elevenlabs', '--key', 'el-secret-1234'])
  expect(media.exitCode).toBe(0)
  expect(media.stdout).toContain('elevenlabs: connected')
  expect(media.stdout + media.stderr).not.toContain('el-secret-1234')

  // Switching on without credentials is refused, with the way out.
  const bare = await server.cli(['provider', 'enable', 'groq'])
  expect(bare.exitCode).not.toBe(0)
  expect(bare.stderr).toContain('bazilion provider connect groq')

  await server.cli(['provider', 'models', 'anthropic', 'claude-haiku-5-5'])
  expect((await server.cli(['provider', 'list'])).stdout).toMatch(
    /anthropic\s+not tested\s+1 model\s+chat\s*$/m,
  )
})

test('disconnect removes the key and the models', async () => {
  const gone = await server.cli(['provider', 'disconnect', 'anthropic', '--yes'])
  expect(gone.exitCode).toBe(0)
  expect(gone.stdout).toContain('anthropic: disconnected')
  expect((await server.cli(['provider', 'list'])).stdout).not.toContain('anthropic')
  const fields = await server.cli(['config', 'list'])
  expect(fields.stdout).toMatch(/anthropic\s+ANTHROPIC_API_KEY\s+secret\s+\(unset\)/)
  // The image model is a model function: still a setting `config` knows.
  expect(fields.stdout).toMatch(/image-generation\s+BAZILION_IMAGE_MODEL/)
})
