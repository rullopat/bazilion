import { rmSync, writeFileSync } from 'node:fs'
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
  expect(download.headers.get('content-disposition')).toBe(
    'attachment; filename="download"; filename*=UTF-8\'\'report.html',
  )
  expect(download.headers.get('content-type')).toBe('application/octet-stream')
  expect(download.headers.get('x-content-type-options')).toBe('nosniff')
  expect(download.headers.get('content-security-policy')).toContain("default-src 'none'")
  expect(await download.text()).toBe('<script>alert(1)</script>')
  expect((await request('?limit=Infinity')).status).toBe(400)
  expect((await request('?offset=-1')).status).toBe(400)
})

test('a changed file ends its answer short, a missing one is gone, a deleted result is not found', async () => {
  const result = publish()
  writeFileSync(results.resultFile(env.db, result.id), Buffer.alloc(result.byteLength))
  // The digest is known only at the end: the answer breaks off rather than hand over other bytes.
  const changed = await request(`/${result.id}/download`)
  expect(changed.status).toBe(200)
  await expect(changed.text()).rejects.toThrow()
  rmSync(results.resultFile(env.db, result.id))
  expect((await request(`/${result.id}/file`)).status).toBe(410)
  expect((await request(`/${result.id}`, 'DELETE')).status).toBe(200)
  expect((await request(`/${result.id}/download`)).status).toBe(404)
  expect((await request(`/${result.id}`)).status).toBe(404)
  expect(await (await request('')).json()).toMatchObject({ results: [], total: 0 })
})

test('a HEAD says what the file is and sends nothing of it', async () => {
  const result = publish()
  for (const route of ['file', 'download']) {
    const head = await request(`/${result.id}/${route}`, 'HEAD')
    expect(head.status).toBe(200)
    expect(head.headers.get('content-length')).toBe(String(result.byteLength))
    expect(await head.text()).toBe('')
  }
  // The file was let go of: it can be removed and is gone at once.
  expect((await request(`/${result.id}`, 'DELETE')).status).toBe(200)
})

test('a file is shown as what it is: media as itself, text and pages as inert text, the rest never', async () => {
  const save = (name: string, mimeType: string, bytes: Buffer | string, toolCallId: string) =>
    results.publish(env.db, {
      teamId: env.teamId,
      agentId,
      conversationId: 'session',
      toolCallId,
      name,
      mimeType,
      bytes: Buffer.from(bytes),
    }).id
  const shown = async (id: string) => {
    const answer = await request(`/${id}/file`)
    expect(answer.status).toBe(200)
    expect(answer.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox")
    expect(answer.headers.get('x-content-type-options')).toBe('nosniff')
    expect(answer.headers.get('content-disposition')).toMatch(/^inline;/)
    expect(answer.headers.get('cache-control')).toBe('private, max-age=3600')
    // Named by its digest, which a browser needs to keep a part of it.
    const saved = results.get(env.db, id)
    expect(answer.headers.get('etag')).toBe(`"${saved?.sha256}"`)
    return answer.headers.get('content-type')
  }
  const text = 'text/plain; charset=utf-8'
  expect(await shown(save('report.md', 'text/markdown', '<script>1</script>', 'md'))).toBe(text)
  expect(await shown(save('page.html', 'text/html', '<b>active</b>', 'html'))).toBe(text)
  expect(await shown(save('build.py', 'application/octet-stream', 'print(1)', 'py'))).toBe(text)
  expect(await shown(save('data.json', 'application/json', '{}', 'json'))).toBe(text)
  // By what it was saved as, never by its bytes: a page in a .png is a picture that does not draw.
  expect(await shown(save('fake.png', 'image/png', '<svg onload="alert(1)"/>', 'png'))).toBe(
    'image/png',
  )
  expect(await shown(save('logo.svg', 'image/svg+xml', '<svg/>', 'svg'))).toBe('image/svg+xml')
  expect(await shown(save('q3.pdf', 'application/pdf', '%PDF-1.7', 'pdf'))).toBe('application/pdf')
  expect(await shown(save('clip.mp4', 'video/mp4', 'mp4', 'mp4'))).toBe('video/mp4')
  expect(await shown(save('files.zip', 'application/zip', 'PK', 'zip'))).toBe(
    'application/octet-stream',
  )
  const empty = save('empty.txt', 'text/plain', '', 'empty')
  expect(await (await request(`/${empty}/file`)).text()).toBe('')
})

test('a tile asks for the start of a file and gets that much, whatever its size', async () => {
  const bytes = Buffer.from('print("héllo")\n'.repeat(200))
  const id = results.publish(env.db, {
    teamId: env.teamId,
    agentId,
    conversationId: 'session',
    toolCallId: 'py',
    name: 'build.py',
    mimeType: 'text/x-python',
    bytes,
  }).id
  const ranged = (range: string) =>
    createApp().request(`/api/results/${id}/file`, {
      headers: { authorization: `Bearer ${token}`, range },
    })
  const start = await ranged('bytes=0-8')
  expect(start.status).toBe(206)
  expect(start.headers.get('content-range')).toBe(`bytes 0-8/${bytes.length}`)
  expect(start.headers.get('content-length')).toBe('9')
  expect(Buffer.from(await start.arrayBuffer())).toEqual(bytes.subarray(0, 9))
  // More than there is: what there is.
  expect((await ranged(`bytes=0-${bytes.length * 2}`)).headers.get('content-range')).toBe(
    `bytes 0-${bytes.length - 1}/${bytes.length}`,
  )
  // Several ranges at once: the whole file, as HTTP allows.
  expect((await ranged('bytes=0-1,4-5')).status).toBe(200)
  expect((await ranged(`bytes=${bytes.length}-`)).status).toBe(416)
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
