import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { createApp } from '../../src/app.ts'
import { spawnAgent } from '../../src/core/agent/spawn.ts'
import { createProfile } from '../../src/core/profile/create.ts'
import * as agentRepo from '../../src/core/repos/agents.ts'
import * as providerModels from '../../src/core/repos/providerModels.ts'
import * as providerState from '../../src/core/repos/providerState.ts'
import * as results from '../../src/core/repos/results.ts'
import * as webTokens from '../../src/core/repos/webTokens.ts'
import { makeTestEnv, type TestEnv } from '../core/helpers.ts'
import { readStoredZip } from '../fixtures/zip.ts'

let env: TestEnv
let token: string
let agentId: string
vi.mock('../../src/lib/ctx.ts', () => ({
  getCtx: () => ({ db: env.db, paths: env.paths, authToken: token }),
}))
beforeEach(() => {
  env = makeTestEnv()
  token = webTokens.create(env.db, 'test', { kind: 'bootstrap' }).token
  providerState.setEnabled(env.db, 'lmstudio', true)
  providerModels.replace(env.db, 'lmstudio', ['test'])
  createProfile(env.db, env.paths, { id: 'producer', defaultModel: 'lmstudio:test' })
  agentId = spawnAgent(env.db, env.paths, { profileId: 'producer', teamId: env.teamId }).id
})
afterEach(() => env.cleanup())
function publish(toolCallId = 'call') {
  return results.publish(env.db, {
    teamId: env.teamId,
    agentId,
    conversationId: 'session',
    toolCallId,
    name: 'report.html',
    mimeType: 'text/html',
    bytes: Buffer.from('<script>alert(1)</script>'),
  })
}
function request(path: string, method = 'GET') {
  return createApp().request(`/api/results${path}`, {
    method,
    headers: { authorization: `Bearer ${token}` },
  })
}

test('requires authentication and reports unknown results as missing', async () => {
  publish()
  expect((await createApp().request('/api/results')).status).toBe(401)
  expect((await request('/missing')).status).toBe(404)
  expect((await request('/missing/download')).status).toBe(404)
  expect((await request('/missing', 'DELETE')).status).toBe(404)
})

test('lists saved results and downloads active content only as an attachment', async () => {
  const result = publish()
  const listed = await request(`?teamId=${env.teamId}&agentId=${agentId}&limit=1`)
  expect(await listed.json()).toMatchObject({ results: [{ id: result.id }], total: 1 })
  const download = await request(`/${result.id}/download`)
  expect(download.status).toBe(200)
  expect(download.headers.get('content-disposition')).toContain('attachment;')
  expect(download.headers.get('content-type')).toBe('application/octet-stream')
  expect(download.headers.get('cache-control')).toBe('no-store')
  expect(download.headers.get('x-content-type-options')).toBe('nosniff')
  expect(download.headers.get('content-security-policy')).toContain("default-src 'none'")
  expect(await download.text()).toBe('<script>alert(1)</script>')
  expect((await request('?limit=Infinity')).status).toBe(400)
  expect((await request('?offset=-1')).status).toBe(400)
})

test('refuses corrupted bytes; a deleted result is gone', async () => {
  const result = publish()
  env.db.raw.run('UPDATE agent_results SET bytes = ? WHERE id = ?', [
    Buffer.alloc(result.byteLength),
    result.id,
  ])
  expect((await request(`/${result.id}/download`)).status).toBe(409)
  expect((await request(`/${result.id}`, 'DELETE')).status).toBe(200)
  expect((await request(`/${result.id}/download`)).status).toBe(404)
  expect((await request(`/${result.id}`)).status).toBe(404)
  expect(await (await request('')).json()).toMatchObject({ results: [], total: 0 })
})

test('previews allow bounded plain text and verified raster signatures, never active content', async () => {
  const publishFile = (name: string, mimeType: string, bytes: Buffer, toolCallId: string) => {
    const result = results.publish(env.db, {
      teamId: env.teamId,
      agentId,
      conversationId: 'session',
      toolCallId,
      name,
      mimeType,
      bytes,
    })
    return result.id
  }
  const text = publishFile(
    'report.md',
    'text/markdown',
    Buffer.from('<script>fetch("https://outside.invalid")</script>'),
    'text',
  )
  const preview = await request(`/${text}/preview`)
  expect(preview.status).toBe(200)
  expect(preview.headers.get('content-type')).toBe('text/plain; charset=utf-8')
  expect(preview.headers.get('content-security-policy')).toContain("default-src 'none'")
  const html = publishFile('report.html', 'text/html', Buffer.from('<b>active</b>'), 'html')
  expect((await request(`/${html}/preview`)).status).toBe(415)
  const forged = publishFile(
    'fake.png',
    'image/png',
    Buffer.from('<svg onload="alert(1)"/>'),
    'forged',
  )
  expect((await request(`/${forged}/preview`)).status).toBe(415)
  const big = publishFile('large.txt', 'text/plain', Buffer.alloc(256 * 1024 + 1), 'big')
  expect((await request(`/${big}/preview`)).status).toBe(415)
})

test('text of any kind is previewed, by its type or its name, and a tile gets its start', async () => {
  const publishFile = (name: string, mimeType: string, bytes: Buffer, toolCallId: string) =>
    results.publish(env.db, {
      teamId: env.teamId,
      agentId,
      conversationId: 'session',
      toolCallId,
      name,
      mimeType,
      bytes,
    }).id
  const json = publishFile('data.json', 'application/json', Buffer.from('{"a": 1}'), 'json')
  expect(await (await request(`/${json}/preview`)).text()).toBe('{"a": 1}')
  const script = publishFile(
    'build.py',
    'application/octet-stream',
    Buffer.from('print("héllo")\n'.repeat(200)),
    'py',
  )
  const whole = await request(`/${script}/preview`)
  expect(whole.status).toBe(200)
  expect(whole.headers.get('x-content-type-options')).toBe('nosniff')
  // Cut inside "é" (two bytes): the half character is dropped.
  const start = await (await request(`/${script}/preview?bytes=9`)).text()
  expect(start).toBe('print("h')
  const binary = publishFile(
    'blob.py',
    'application/octet-stream',
    Buffer.from([0, 159, 146, 150]),
    'bin',
  )
  expect((await request(`/${binary}/preview`)).status).toBe(415)
  const archive = publishFile('files.zip', 'application/zip', Buffer.from('PK'), 'zip')
  expect((await request(`/${archive}/preview`)).status).toBe(415)
  const svg = publishFile('logo.svg', 'image/svg+xml', Buffer.from('<svg/>'), 'svg')
  expect((await request(`/${svg}/preview`)).status).toBe(415)
})

test('an archive holds the saved files of a Team, an Agent or a conversation as one zip', async () => {
  publish('first')
  results.publish(env.db, {
    teamId: env.teamId,
    agentId,
    conversationId: 'other-session',
    toolCallId: 'second',
    name: 'report.html',
    mimeType: 'text/html',
    bytes: Buffer.from('<p>later</p>'),
  })
  const listed = await request('?conversationId=other-session')
  expect(await listed.json()).toMatchObject({ total: 1 })

  const whole = await request(`/archive?teamId=${env.teamId}`)
  expect(whole.status).toBe(200)
  expect(whole.headers.get('content-type')).toBe('application/zip')
  expect(whole.headers.get('content-disposition')).toBe(
    `attachment; filename="bazilion-${env.teamId}.zip"`,
  )
  const files = readStoredZip(Buffer.from(await whole.arrayBuffer()))
  // Two files share a name: the second is numbered, both keep their bytes.
  expect(files.map((file) => [file.name, file.bytes.toString()])).toEqual([
    ['report.html', '<script>alert(1)</script>'],
    ['report (2).html', '<p>later</p>'],
  ])

  const one = await request(`/archive?agentId=${agentId}&conversationId=other-session`)
  expect(readStoredZip(Buffer.from(await one.arrayBuffer()))).toHaveLength(1)
  expect((await request('/archive')).status).toBe(400)
  expect((await request('/archive?teamId=nobody')).status).toBe(404)
  expect((await createApp().request(`/api/results/archive?teamId=${env.teamId}`)).status).toBe(401)
})

test("an Agent's saved files are found by its name, and by its id once it is deleted", async () => {
  publish('kept')
  const agent = agentRepo.get(env.db, agentId)
  expect(
    (await (await request(`?agentId=${agent?.name}`)).json()) as { total: number },
  ).toMatchObject({ total: 1 })
  // A saved file outlives its Agent: the id of one deleted since still names it.
  const gone = '00000000-0000-4000-8000-000000000000'
  results.publish(env.db, {
    teamId: env.teamId,
    agentId: gone,
    conversationId: 'c',
    toolCallId: 'gone',
    name: 'left.txt',
    mimeType: 'text/plain',
    bytes: Buffer.from('still here'),
  })
  expect(await (await request(`?agentId=${gone}`)).json()).toMatchObject({ total: 1 })
  expect((await request(`/archive?agentId=${gone}`)).status).toBe(200)
})
