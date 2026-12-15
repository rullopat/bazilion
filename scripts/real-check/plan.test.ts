// `pnpm check:real`: which checks the variables of an environment select, how its options read,
// what its scratch daemon inherits, and that nothing shaped like a key is printed.

import { describe, expect, test } from 'vitest'
import { PI_DEFAULT_MODELS } from '../../apps/daemon/src/core/providers.ts'
import {
  allChecks,
  type Check,
  daemonEnvironment,
  formatLine,
  type Options,
  oneLine,
  parseOptions,
  planChecks,
  readTurn,
  redact,
  secretsOf,
  UsageError,
  unknownNames,
} from './plan.ts'

const none: Options = { only: [], list: false, help: false, models: new Map() }
const only = (...names: string[]): Options => ({ ...none, only: names })
const byId = (plan: readonly Check[]) => new Map(plan.map((check) => [check.id, check]))
const runs = (plan: readonly Check[]) => plan.filter((check) => !check.skip).map((c) => c.id)

describe('options', () => {
  test('names come comma-separated or repeated, models by provider', () => {
    const options = parseOptions([
      '--',
      '--only',
      'anthropic, speech',
      '--only=video:xai',
      '--model',
      'openai:gpt-test',
      '--model=openrouter:vendor/model:free',
      '--list',
    ])
    expect(options.only).toEqual(['anthropic', 'speech', 'video:xai'])
    expect(options.list).toBe(true)
    expect([...options.models]).toEqual([
      ['openai', 'gpt-test'],
      ['openrouter', 'vendor/model:free'],
    ])
    expect(parseOptions(['-h']).help).toBe(true)
  })

  test('what is not an option, or lacks its value, is refused', () => {
    for (const argv of [
      ['--bogus'],
      ['--only'],
      ['--only', '--list'],
      ['--only='],
      ['--model', 'no-colon'],
      ['--model', 'openai:'],
      ['--model', 'nobody:model'],
      ['--model', 'elevenlabs:eleven_v4'],
    ]) {
      expect(() => parseOptions(argv), argv.join(' ')).toThrow(UsageError)
    }
  })
})

describe('which checks run', () => {
  test('without keys nothing runs, and each says what it needs', () => {
    const plan = planChecks({}, none)
    expect(runs(plan)).toEqual([])
    const checks = byId(plan)
    expect(checks.get('anthropic')?.skip).toBe('no ANTHROPIC_API_KEY')
    expect(checks.get('anthropic-oauth')?.skip).toBe('no ANTHROPIC_OAUTH_TOKEN')
    expect(checks.get('google-vertex')?.skip).toBe(
      'needs GOOGLE_CLOUD_PROJECT and GOOGLE_CLOUD_LOCATION',
    )
    expect(checks.get('search:brave')?.skip).toBe('no BRAVE_API_KEY')
    expect(checks.get('video:xai')?.skip).toBe('no XAI_API_KEY')
    expect(checks.get('lmstudio')?.skip).toBe('nothing answers at http://127.0.0.1:1234/v1')
    // A media account has no chat models: its key is checked by its tools.
    expect(checks.has('elevenlabs')).toBe(false)
  })

  test('ChatGPT is never checked: no variable signs it in', () => {
    const plan = planChecks({ OPENAI_API_KEY: 'sk-test-openai-000000000000' }, none)
    for (const id of ['openai-codex', 'search:openai-codex', 'image:openai-codex'])
      expect(byId(plan).get(id)?.skip, id).toMatch(/needs a sign-in/)
    expect(runs(plan)).toEqual([
      'openai',
      'search:openai',
      'embeddings:openai',
      'image:openai',
      'transcription:openai',
    ])
  })

  test("a provider's key runs its turn on its suggested model, or the one named", () => {
    const env = { ANTHROPIC_API_KEY: 'sk-ant-test-0000000000000' }
    const anthropic = byId(planChecks(env, none)).get('anthropic')
    expect(anthropic?.skip).toBeUndefined()
    expect(anthropic?.model).toBe(PI_DEFAULT_MODELS.anthropic)
    // The OAuth token would win over the key: its daemon does not have it.
    expect(anthropic?.without).toEqual(['ANTHROPIC_OAUTH_TOKEN'])
    const named = { ...none, models: new Map([['anthropic', 'claude-test']]) }
    expect(byId(planChecks(env, named)).get('anthropic')?.model).toBe('claude-test')
  })

  test('the Anthropic OAuth token is checked on its own, without the API key', () => {
    const env = {
      ANTHROPIC_API_KEY: 'sk-ant-test-0000000000000',
      ANTHROPIC_OAUTH_TOKEN: 'sk-ant-oat-test-000000000',
    }
    const checks = byId(planChecks(env, only('anthropic')))
    expect([...checks.keys()]).toEqual(['anthropic', 'anthropic-oauth'])
    expect(checks.get('anthropic-oauth')?.skip).toBeUndefined()
    expect(checks.get('anthropic-oauth')?.without).toEqual(['ANTHROPIC_API_KEY'])
  })

  test('providers with credentials of their own say which are missing', () => {
    const plan = byId(planChecks({ CLOUDFLARE_API_KEY: 'cf-test-key-000000' }, none))
    expect(plan.get('cloudflare-workers-ai')?.skip).toBe(
      'needs CLOUDFLARE_API_KEY and CLOUDFLARE_ACCOUNT_ID',
    )
    const both = { CLOUDFLARE_API_KEY: 'cf-test-key-000000', CLOUDFLARE_ACCOUNT_ID: 'acct' }
    expect(byId(planChecks(both, none)).get('cloudflare-workers-ai')?.skip).toBeUndefined()
  })

  test('a local server is checked when it answers, on the first model it lists', () => {
    const plan = byId(
      planChecks({ OLLAMA_URL: 'http://127.0.0.1:9/v1' }, none, {
        lmstudio: { models: ['first-7b', 'second-7b'] },
        ollama: { error: 'ECONNREFUSED' },
        llamacpp: { error: '401 Unauthorized' },
      }),
    )
    expect(plan.get('lmstudio')).toMatchObject({ model: 'first-7b' })
    expect(plan.get('lmstudio')?.skip).toBeUndefined()
    expect(plan.get('ollama')?.skip).toBe('nothing answers at http://127.0.0.1:9/v1')
    expect(plan.get('llamacpp')?.skip).toBe('http://127.0.0.1:9931/v1 answers 401 Unauthorized')
    const empty = planChecks({}, none, { lmstudio: { models: [] } })
    expect(byId(empty).get('lmstudio')?.skip).toBe('http://127.0.0.1:1234/v1 lists no models')
  })

  test('--only narrows by name, kind or account', () => {
    const env = {
      BRAVE_API_KEY: 'BSA-test-000000000000',
      ELEVENLABS_API_KEY: 'sk_test_eleven_00000000',
      XAI_API_KEY: 'xai-test-0000000000000000',
    }
    expect(planChecks(env, only('brave')).map((check) => check.id)).toEqual(['search:brave'])
    expect(runs(planChecks(env, only('speech')))).toEqual(['speech:elevenlabs', 'speech:xai'])
    expect(runs(planChecks(env, only('elevenlabs')))).toEqual([
      'speech:elevenlabs',
      'transcription:elevenlabs',
      'sound:elevenlabs',
    ])
    expect(runs(planChecks(env, only('providers')))).toEqual(['xai'])
  })

  test('music and video run only when named by kind or name', () => {
    const env = { ELEVENLABS_API_KEY: 'sk_test_eleven_00000000', XAI_API_KEY: 'xai-test-0000000' }
    const all = byId(planChecks(env, none))
    expect(all.get('music:elevenlabs')?.skip).toMatch(/^costs more per call: run it with --only/)
    expect(all.get('video:xai')?.skip).toMatch(/--only video or --only video:xai$/)
    // Named by account only, they are listed with how to run them.
    expect(byId(planChecks(env, only('xai'))).get('video:xai')?.skip).toMatch(/^costs more/)
    expect(runs(planChecks(env, only('music')))).toEqual(['music:elevenlabs'])
    expect(runs(planChecks(env, only('video:xai')))).toEqual(['video:xai'])
  })

  test('names no check has are reported', () => {
    const checks = allChecks({}, none)
    expect(unknownNames(checks, ['anthropic', 'tools', 'video', 'antrhopic'])).toEqual([
      'antrhopic',
    ])
  })
})

test("the scratch daemon gets the providers' credentials and none of Bazilion's settings", () => {
  const env = {
    PATH: '/usr/bin',
    HOME: '/home/someone',
    ANTHROPIC_API_KEY: 'sk-ant-test',
    ANTHROPIC_OAUTH_TOKEN: 'sk-ant-oat-test',
    AWS_PROFILE: 'work',
    OLLAMA_URL: 'http://127.0.0.1:11434/v1',
    BAZILION_HOME: '/home/someone/.bazilion',
    BAZILION_SERVER: 'http://127.0.0.1:22946',
    BAZILION_TELEGRAM_BOT_TOKEN: '123:abc',
    BRAVE_API_KEY: 'BSA-test',
    FIRECRAWL_API_KEY: 'fc-test',
    BAZILION_BACKUP_DIR: '/backups',
    BAZILION_BROWSER: 'chrome',
    BAZILION_DAEMON_HOST: '0.0.0.0',
    BAZILION_DAEMON_PORT: '22946',
  }
  expect(daemonEnvironment(env, ['ANTHROPIC_OAUTH_TOKEN'])).toEqual({
    PATH: '/usr/bin',
    HOME: '/home/someone',
    ANTHROPIC_API_KEY: 'sk-ant-test',
    AWS_PROFILE: 'work',
    OLLAMA_URL: 'http://127.0.0.1:11434/v1',
  })
})

test("a turn's stream gives its reply, or why it failed", () => {
  const frame = (value: unknown) => JSON.stringify(value)
  const event = (value: unknown) => frame({ kind: 'event', event: value })
  const reply = [
    '',
    event({ type: 'user_message', text: 'Reply with one word' }),
    event({ type: 'assistant_delta', delta: 'rea' }),
    event({ type: 'assistant_message', text: ' Ready. ' }),
    frame({ kind: 'done', messages: [] }),
  ].join('\n')
  expect(readTurn(reply)).toEqual({ reply: 'Ready.' })
  expect(
    readTurn([event({ type: 'error', error: '401 invalid x-api-key' }), ''].join('\n')),
  ).toEqual({ error: '401 invalid x-api-key' })
  expect(readTurn(frame({ kind: 'fatal', error: 'worker crashed' }))).toEqual({
    error: 'worker crashed',
  })
  expect(readTurn(frame({ kind: 'done', messages: [] }))).toEqual({
    error: 'the turn ended without a reply',
  })
  // A refused request Pi made again, then answered: the provider works.
  const retried = [
    event({ type: 'error', error: '529 overloaded' }),
    event({ type: 'assistant_message', text: 'Ready.' }),
    frame({
      kind: 'done',
      messages: [
        { role: 'user', content: 'Reply with one word', at: 1 },
        { role: 'assistant', content: 'Ready.', at: 2 },
      ],
    }),
  ].join('\n')
  expect(readTurn(retried)).toEqual({ reply: 'Ready.' })
})

describe('what is printed', () => {
  const env = {
    OPENAI_API_KEY: 'sk-proj-abcdefghijklmnop',
    MY_SERVICE_TOKEN: 'tok/with+odd=chars',
    AWS_SECRET_ACCESS_KEY: 'aws/Secret+Key/123',
    GEMINI_API_KEY: 'short',
    OLLAMA_URL: 'http://127.0.0.1:11434/v1',
  }

  test('the values of keys, tokens and secrets are the ones kept out', () => {
    expect(secretsOf(env).sort()).toEqual(
      ['aws/Secret+Key/123', 'sk-proj-abcdefghijklmnop', 'tok/with+odd=chars'].sort(),
    )
  })

  test('a key is taken out as it is, as a URL and as JSON write it', () => {
    const secrets = secretsOf(env)
    const text = [
      'Incorrect API key provided: sk-proj-abcdefghijklmnop.',
      `GET /v1?token=${encodeURIComponent('tok/with+odd=chars')}`,
      JSON.stringify({ secret: 'aws/Secret+Key/123' }),
    ].join(' ')
    const out = redact(text, secrets)
    for (const secret of secrets) expect(out).not.toContain(secret)
    expect(out).not.toContain(encodeURIComponent('tok/with+odd=chars'))
    expect(out).toContain('Incorrect API key provided: [redacted].')
  })

  test('what is shaped like a key is taken out, whatever environment it came from', () => {
    const out = redact(
      [
        'authorization: Bearer abc.def-123456789',
        'https://generativelanguage.googleapis.com/v1beta/models?key=AIzaSomething123&alt=sse',
        'key sk-ant-api03-0123456789abcdefghij',
        'xai-0123456789abcdefghijklmn',
        'id 7f3c9a1b2d4e5f60718293a4b5c6d7e8f9',
      ].join('\n'),
      [],
    )
    expect(out).toBe(
      [
        'authorization: Bearer [redacted]',
        'https://generativelanguage.googleapis.com/v1beta/models?key=[redacted]&alt=sse',
        'key [redacted]',
        '[redacted]',
        'id [redacted]',
      ].join('\n'),
    )
  })

  test('model names and plain words are left as they are', () => {
    const text = 'claude-haiku-5-5 replied "ready"; gpt-6-luna at http://127.0.0.1:1234/v1'
    expect(redact(text, [])).toBe(text)
  })

  test('a reason is one line, cut short when long', () => {
    expect(oneLine('{"error":{\\n "message": "bad"\n}}')).toBe('{"error":{ "message": "bad" }}')
    const long = oneLine('x'.repeat(500), 20)
    expect(long).toHaveLength(20)
    expect(long.endsWith('…')).toBe(true)
  })

  test('each line says what happened, to what, and how long it took', () => {
    expect(formatLine('ok', 'anthropic', 12, 'claude replied "ready"', 2345)).toBe(
      'ok        anthropic     claude replied "ready" (2.3 s)',
    )
    expect(formatLine('skipped', 'search:brave', 12, 'no BRAVE_API_KEY')).toBe(
      'skipped   search:brave  no BRAVE_API_KEY',
    )
  })
})
