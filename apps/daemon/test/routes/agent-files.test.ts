import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AgentFileResponse } from '@bazilion/api-types'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { createApp } from '../../src/app.ts'
import { resolveAgent } from '../../src/core/agent/resolve.ts'
import { spawnAgent } from '../../src/core/agent/spawn.ts'
import { createProfile } from '../../src/core/profile/create.ts'
import * as providerModels from '../../src/core/repos/providerModels.ts'
import * as providerState from '../../src/core/repos/providerState.ts'
import * as webTokens from '../../src/core/repos/webTokens.ts'
import { makeTestEnv, type TestEnv } from '../core/helpers.ts'

// BAZ-129: a path an Agent names opens in the viewer: its workspace and uploads only.

let env: TestEnv
let token: string
let agentId: string
let workspace: string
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
  workspace = resolveAgent(env.db, env.paths, agentId).team.path
  mkdirSync(join(workspace, 'out'), { recursive: true })
  writeFileSync(join(workspace, 'out', 'chart.svg'), '<svg onload="alert(1)"/>')
  writeFileSync(join(workspace, 'page.html'), '<script>alert(1)</script>')
})
afterEach(() => env.cleanup())

function request(path: string, headers: Record<string, string> = {}) {
  return createApp().request(`/api/agents/${agentId}/files${path}`, {
    headers: { authorization: `Bearer ${token}`, ...headers },
  })
}
const named = (path: string) => `?path=${encodeURIComponent(path)}`

test('what a named file is, the file to show, and the file to save', async () => {
  expect(
    (await createApp().request(`/api/agents/${agentId}/files${named('page.html')}`)).status,
  ).toBe(401)
  const about = await request(named('out/chart.svg'))
  expect(about.status).toBe(200)
  expect(((await about.json()) as AgentFileResponse).file).toEqual({
    path: 'out/chart.svg',
    name: 'chart.svg',
    byteLength: 24,
    mimeType: 'image/svg+xml',
  })
  const shown = await request(`/content${named('/workspace/out/chart.svg')}`)
  expect(shown.status).toBe(200)
  expect(shown.headers.get('content-type')).toBe('image/svg+xml')
  expect(shown.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox")
  expect(shown.headers.get('x-content-type-options')).toBe('nosniff')
  // An Agent's file may change at any moment: never kept.
  expect(shown.headers.get('cache-control')).toBe('no-store')
  expect(shown.headers.get('etag')).toBeNull()
  // A page comes as inert text for the sealed frame.
  const page = await request(`/content${named('page.html')}`)
  expect(page.headers.get('content-type')).toBe('text/plain; charset=utf-8')
  expect(await page.text()).toBe('<script>alert(1)</script>')
  const part = await request(`/content${named('page.html')}`, { range: 'bytes=0-7' })
  expect(part.status).toBe(206)
  expect(await part.text()).toBe('<script>')
  const saved = await request(`/download${named('page.html')}`)
  expect(saved.headers.get('content-type')).toBe('application/octet-stream')
  expect(saved.headers.get('content-disposition')).toMatch(/^attachment;.*page\.html$/)
})

test('nothing outside its workspace and uploads is found, however it is named', async () => {
  const outside = join(env.home, 'outside.txt')
  writeFileSync(outside, 'the owner’s')
  symlinkSync(outside, join(workspace, 'link.txt'))
  for (const path of [outside, '../outside.txt', 'link.txt', '/etc/hosts', 'out', 'none.txt', '']) {
    expect((await request(named(path))).status, path).toBe(404)
    expect((await request(`/content${named(path)}`)).status, path).toBe(404)
    expect((await request(`/download${named(path)}`)).status, path).toBe(404)
  }
  // A file gone since the reply named it is not found either.
  rmSync(join(workspace, 'page.html'))
  expect((await request(named('page.html'))).status).toBe(404)
  // Another Agent's id names its files, not these.
  expect(
    (
      await createApp().request(`/api/agents/nobody/files${named('out/chart.svg')}`, {
        headers: { authorization: `Bearer ${token}` },
      })
    ).status,
  ).toBe(404)
})
