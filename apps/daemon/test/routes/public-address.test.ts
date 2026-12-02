// The address other devices reach Bazilion at, as a stored setting: checked when it is saved,
// told to the web server that asks, and honoured for a browser that came by it, while the
// computer's own address goes on working.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ADDRESS_HEADER, ADDRESS_PUBLIC, type PublicAddressResponse } from '@bazilion/api-types'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

const ADDRESS = 'https://bazilion.example.ts.net'
const SETTING = 'BAZILION_PUBLIC_ORIGIN'

let home: string
const kept: Record<string, string | undefined> = {}

beforeEach(() => {
  for (const name of ['BAZILION_HOME', SETTING, 'BAZILION_DAEMON_HOST'])
    kept[name] = process.env[name]
  home = mkdtempSync(join(tmpdir(), 'bazilion-public-address-'))
  process.env.BAZILION_HOME = home
  delete process.env[SETTING]
  delete process.env.BAZILION_DAEMON_HOST
  vi.resetModules()
})

afterEach(async () => {
  try {
    ;(await import('../../src/lib/ctx.ts')).getCtx().db.close()
  } catch {}
  for (const [name, value] of Object.entries(kept)) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
  rmSync(home, { recursive: true, force: true })
  vi.resetModules()
})

async function open() {
  const { createApp } = await import('../../src/app.ts')
  const { getCtx } = await import('../../src/lib/ctx.ts')
  const ctx = getCtx()
  const app = createApp()
  const bearer = { authorization: `Bearer ${ctx.authToken}`, 'content-type': 'application/json' }
  const set = (value: string) =>
    app.request(`/api/config/fields/${SETTING}`, {
      method: 'PUT',
      headers: bearer,
      body: JSON.stringify({ value }),
    })
  const isPublic = async (host: string) =>
    (
      (await (
        await app.request(`/api/gateway/address?${new URLSearchParams({ host })}`)
      ).json()) as PublicAddressResponse
    ).public
  /** Sign in as a browser does, by the public address or by the computer's own. */
  const signIn = (address: 'public' | 'local') =>
    app.request('/api/login', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(address === 'public' ? { [ADDRESS_HEADER]: ADDRESS_PUBLIC } : {}),
      },
      body: JSON.stringify({ token: ctx.authToken }),
    })
  return { app, ctx, bearer, set, isPublic, signIn }
}

/** The name and the attributes of each cookie a response sets. */
function cookies(response: Response): Record<string, string> {
  return Object.fromEntries(
    response.headers.getSetCookie().map((cookie) => {
      const [pair = '', ...attributes] = cookie.split(';').map((part) => part.trim())
      return [pair.slice(0, pair.indexOf('=')), attributes.join('; ')]
    }),
  )
}

/** The `Cookie` header a browser would send back. */
function cookieHeader(response: Response): string {
  return response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(';')[0])
    .join('; ')
}

test('a new home has no address for other devices, and says so to who asks', async () => {
  const { app, bearer, isPublic } = await open()
  expect(await isPublic('bazilion.example.ts.net')).toBe(false)
  expect(await isPublic('127.0.0.1:22945')).toBe(false)
  expect(await isPublic('')).toBe(false)
  // No host named at all.
  expect((await app.request('/api/gateway/address')).status).toBe(200)
  const who = (await (await app.request('/api/auth/whoami', { headers: bearer })).json()) as {
    publicOrigin: string | null
  }
  expect(who.publicOrigin).toBeNull()
})

test('the address is saved as an exact HTTPS origin, and holds at once', async () => {
  const { app, bearer, set, isPublic } = await open()
  // As pasted from a browser's address bar, with its slash.
  const saved = await set(`${ADDRESS}/`)
  expect(saved.status).toBe(200)
  expect(((await saved.json()) as { value: string }).value).toBe(ADDRESS)
  expect(await isPublic('bazilion.example.ts.net')).toBe(true)
  // Its host and nothing near it.
  expect(await isPublic('bazilion.example.ts.net:8443')).toBe(false)
  expect(await isPublic('other.example.ts.net')).toBe(false)
  expect(await isPublic('BAZILION.example.ts.net')).toBe(false)
  const who = (await (await app.request('/api/auth/whoami', { headers: bearer })).json()) as {
    publicOrigin: string | null
  }
  expect(who.publicOrigin).toBe(ADDRESS)
  // A port is part of the address.
  expect((await set('https://bazilion.example.ts.net:8443')).status).toBe(200)
  expect(await isPublic('bazilion.example.ts.net:8443')).toBe(true)
  expect(await isPublic('bazilion.example.ts.net')).toBe(false)
  // Cleared: this computer only, again.
  expect((await set('')).status).toBe(200)
  expect(await isPublic('bazilion.example.ts.net:8443')).toBe(false)
})

test.each([
  ['capitals', 'https://Bazilion.Example.TS.net', ADDRESS],
  ['the usual port and a slash', 'https://bazilion.example.ts.net:443/', ADDRESS],
  ['a dot after the name', 'https://bazilion.example.ts.net.', ADDRESS],
  ['blanks around it', '  https://bazilion.example.ts.net  ', ADDRESS],
  ['another script than Latin', 'https://bücher.example', 'https://xn--bcher-kva.example'],
])('an address typed with %s is stored as a browser names it', async (_what, typed, stored) => {
  const { set, isPublic } = await open()
  const saved = await set(typed)
  expect(saved.status).toBe(200)
  expect(((await saved.json()) as { value: string }).value).toBe(stored)
  expect(await isPublic(new URL(stored).host)).toBe(true)
})

test.each([
  ['plain HTTP', 'http://bazilion.example.ts.net'],
  ['a path', 'https://bazilion.example.ts.net/app'],
  ['a name and a password', 'https://me:secret@bazilion.example.ts.net'],
  ['no address at all', 'bazilion.example.ts.net'],
  ['a question after it', 'https://bazilion.example.ts.net/?token=1'],
  ['no name', 'https://'],
  ['this computer by number', 'https://127.0.0.1:22945'],
  ['this computer by name', 'https://localhost'],
  ['a name of this computer alone', 'https://bazilion.localhost'],
])('an address with %s is refused and nothing is stored', async (_what, value) => {
  const { set, isPublic, ctx } = await open()
  const refused = await set(value)
  expect(refused.status).toBe(400)
  expect(((await refused.json()) as { error: string }).error).toContain(SETTING)
  const core = await import('../../src/core/index.ts')
  expect(core.openConfig(ctx.db).get(SETTING) ?? '').toBe('')
  expect(await isPublic('bazilion.example.ts.net')).toBe(false)
})

test('a card that saves several settings together is refused the same way', async () => {
  const { app, bearer } = await open()
  const together = await app.request('/api/config/fields', {
    method: 'PUT',
    headers: bearer,
    body: JSON.stringify({ values: { [SETTING]: 'http://bazilion.example.ts.net' } }),
  })
  expect(together.status).toBe(400)
  expect(((await together.json()) as { errors: Record<string, string> }).errors[SETTING]).toContain(
    'HTTPS',
  )
})

test('a browser that came by the public address gets its cookies, one on this computer its own', async () => {
  const { app, set, signIn } = await open()
  await set(ADDRESS)

  const remote = await signIn('public')
  expect(remote.status).toBe(200)
  const remoteCookies = cookies(remote)
  expect(Object.keys(remoteCookies).sort()).toEqual(['__Host-bz_csrf', '__Host-bz_session'])
  expect(remoteCookies['__Host-bz_session']).toContain('Secure')
  expect(remoteCookies['__Host-bz_session']).toContain('HttpOnly')

  // The computer itself still signs in at its own address, over plain HTTP.
  const local = await signIn('local')
  expect(local.status).toBe(200)
  const localCookies = cookies(local)
  expect(Object.keys(localCookies).sort()).toEqual(['bz_csrf_dev', 'bz_session_dev'])
  expect(localCookies.bz_session_dev).not.toContain('Secure')

  // Each session is good at the address it was made for.
  const whoami = (cookie: string, address: 'public' | 'local') =>
    app.request('/api/auth/whoami', {
      headers: { cookie, ...(address === 'public' ? { [ADDRESS_HEADER]: ADDRESS_PUBLIC } : {}) },
    })
  expect((await whoami(cookieHeader(remote), 'public')).status).toBe(200)
  expect((await whoami(cookieHeader(local), 'local')).status).toBe(200)
  // The public address takes `__Host-` cookies only: one under the other name is not read there.
  expect((await whoami(cookieHeader(local), 'public')).status).toBe(401)
  expect((await whoami(cookieHeader(remote), 'local')).status).toBe(401)
})

test('with no address set, a claim of the public address changes nothing', async () => {
  const { signIn } = await open()
  const claimed = await signIn('public')
  expect(claimed.status).toBe(200)
  expect(Object.keys(cookies(claimed)).sort()).toEqual(['bz_csrf_dev', 'bz_session_dev'])
})

test('signing out clears the cookies of the address the browser came by', async () => {
  const { app, set, signIn } = await open()
  await set(ADDRESS)
  const remote = await signIn('public')
  const csrf = /__Host-bz_csrf=([^;]+)/.exec(cookieHeader(remote))?.[1] ?? ''
  const out = await app.request('/api/logout', {
    method: 'POST',
    headers: {
      cookie: cookieHeader(remote),
      'x-bazilion-csrf': csrf,
      [ADDRESS_HEADER]: ADDRESS_PUBLIC,
    },
  })
  expect(out.status).toBe(200)
  const cleared = cookies(out)
  expect(Object.keys(cleared).sort()).toEqual(['__Host-bz_csrf', '__Host-bz_session'])
  expect(cleared['__Host-bz_session']).toContain('Max-Age=0')
  expect(cleared['__Host-bz_session']).toContain('Secure')
})

test('the address named in the environment wins over the stored one', async () => {
  process.env[SETTING] = 'https://named.example.ts.net'
  const { set, isPublic, app, bearer } = await open()
  expect((await set(ADDRESS)).status).toBe(200)
  expect(await isPublic('named.example.ts.net')).toBe(true)
  expect(await isPublic('bazilion.example.ts.net')).toBe(false)
  // The card of the Access page says so: what is stored, and that the environment wins.
  type Cards = {
    system: {
      id: string
      fields: { envVar: string; environment?: boolean; value?: string; effective?: string }[]
    }[]
  }
  const gateway = (cards: Cards) =>
    cards.system
      .find((card) => card.id === 'gateway')
      ?.fields.find((entry) => entry.envVar === SETTING)
  const quick = (await (
    await app.request('/api/config/system', { headers: bearer })
  ).json()) as Cards
  expect(gateway(quick)).toMatchObject({
    environment: true,
    value: ADDRESS,
    effective: 'https://named.example.ts.net',
  })
  // The same cards as the tools' overview lists, which also asks each tool how it is.
  const whole = (await (
    await app.request('/api/config/tools', { headers: bearer })
  ).json()) as Cards
  expect(quick.system).toEqual(whole.system)
  expect((await app.request('/api/config/system')).status).toBe(401)
})

test('a daemon that listens beyond this computer takes no address for other devices', async () => {
  process.env.BAZILION_DAEMON_HOST = '0.0.0.0'
  const { app, bearer, set, isPublic, ctx } = await open()
  const refused = await set(ADDRESS)
  expect(refused.status).toBe(400)
  expect(((await refused.json()) as { error: string }).error).toContain('loopback only')
  // One stored before the daemon was started that way is left aside, and the daemon says so
  // to the page that would otherwise show it as in use.
  const core = await import('../../src/core/index.ts')
  core.openConfig(ctx.db).set(SETTING, ADDRESS)
  expect(await isPublic('bazilion.example.ts.net')).toBe(false)
  const who = (await (await app.request('/api/auth/whoami', { headers: bearer })).json()) as {
    publicOrigin: string | null
  }
  expect(who.publicOrigin).toBeNull()
  // Taking it away is always allowed.
  expect((await set('')).status).toBe(200)
})

test('a link in a Telegram message leads to the stored address', async () => {
  const { set } = await open()
  const { linkOrigin } = await import('../../src/lib/notification-message.ts')
  expect(linkOrigin()).toBeNull()
  await set(ADDRESS)
  expect(linkOrigin()).toBe(ADDRESS)
})
