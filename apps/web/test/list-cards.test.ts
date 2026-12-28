// What the Signed in page puts on it for what the daemon reports. Its forms and buttons are walked
// in a browser.
import type { WebSession, WebToken } from '@bazilion/api-types'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, expect, test, vi } from 'vitest'
import { replacedSummary, SignedInCard } from '../src/components/setup/AccessCards.tsx'

// The cards as the browser draws them once the page runs there: moments in its time zone, here
// UTC, where the server draws none.
const zone = process.env.TZ
process.env.TZ = 'UTC'
afterAll(() => {
  if (zone === undefined) delete process.env.TZ
  else process.env.TZ = zone
})
// The page's links, without a router around them.
vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  Link: ({ to, search, ...props }: { to: string; search: Record<string, unknown> }) =>
    createElement('a', {
      ...props,
      href: `${to}?${new URLSearchParams(search as Record<string, string>)}`,
    }),
}))
vi.mock('../src/lib/use-resource', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/lib/use-resource')>()),
  useHydrated: () => true,
}))

const done = async () => {}
/** The rows of a card's list, each as its text. */
const rows = (html: string): string[] =>
  Array.from(html.matchAll(/<li [^>]*>(.*?)<\/li>/g), (match) =>
    (match[1] ?? '')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim(),
  )

const now = Date.UTC(2026, 10, 22, 12, 0)
const token = (more: Partial<WebToken>): WebToken => ({
  id: 'b6a695b7',
  label: 'laptop-tailscale',
  kind: 'device',
  createdAt: Date.UTC(2026, 10, 21, 23, 13),
  lastUsedAt: null,
  expiresAt: Date.UTC(2026, 11, 21, 23, 13),
  revokedAt: null,
  ...more,
})
const session = (more: Partial<WebSession>): WebSession => ({
  id: '3a1d0214',
  tokenId: 'boot',
  tokenLabel: 'bootstrap',
  createdAt: now - 1000,
  lastSeenAt: Date.UTC(2026, 10, 22, 11, 58),
  expiresAt: Date.UTC(2026, 11, 22, 11, 58),
  current: true,
  ...more,
})

test('each token is listed with the browsers signed in with it; the bootstrap one is replaced', () => {
  const html = renderToStaticMarkup(
    createElement(SignedInCard, {
      tokens: [
        token({
          id: 'boot',
          label: 'bootstrap',
          kind: 'bootstrap',
          expiresAt: null,
          lastUsedAt: now,
        }),
        token({}),
        token({ id: 'old', label: 'ci-script', revokedAt: now - 5, expiresAt: null }),
        token({ id: 'gone', label: 'phone', expiresAt: now - 1 }),
      ],
      sessions: [
        session({}),
        session({
          id: 'other',
          tokenId: 'b6a695b7',
          tokenLabel: 'laptop-tailscale',
          current: false,
        }),
      ],
      includeRevoked: true,
      now,
      onMinted: done,
      onRevoked: done,
    }),
  )
  expect(rows(html)).toEqual([
    'bootstrap Active bootstrap (auth.json) created 2026-11-21 23:13 last used 2026-11-22 12:00 expires never boot Replace',
    'Browser This browser last seen 2026-11-22 11:58 expires 2026-12-22 11:58 3a1d0214 Sign out',
    'laptop-tailscale Active device created 2026-11-21 23:13 last used never expires 2026-12-21 23:13 b6a695b7 Revoke',
    'Browser last seen 2026-11-22 11:58 expires 2026-12-22 11:58 other Sign out',
    'ci-script Revoked device created 2026-11-21 23:13 last used never expires never old',
    'phone Expired device created 2026-11-21 23:13 last used never expires 2026-11-22 11:59 gone Revoke',
  ])
  expect(html).toContain('aria-label="Revoke laptop-tailscale"')
  expect(html).toContain('aria-label="Replace the bootstrap token"')
  expect(html).not.toContain('aria-label="Revoke bootstrap"')
  expect(html).toContain('aria-label="Sign out this browser"')
  expect(html).toContain('href="/config/you?open=signed-in"')
  expect(html).toContain('>Hide revoked<')

  const hidden = renderToStaticMarkup(
    createElement(SignedInCard, {
      tokens: [],
      sessions: [],
      includeRevoked: false,
      now,
      onMinted: done,
      onRevoked: done,
    }),
  )
  expect(hidden).toContain('href="/config/you?open=signed-in&amp;all=1"')
  expect(hidden).toContain('>Show revoked<')
  expect(hidden).toContain('No tokens yet.')
})

test('what a replacement of the bootstrap token did is said in a sentence or two', () => {
  const replaced = {
    token: token({ id: 'new', label: 'bootstrap', kind: 'bootstrap', expiresAt: null }),
    sessionsEnded: 0,
    secrets: 0,
    unreadable: 0,
    kept: '/home/pat/.bazilion/upgrades/auth-until-2026-11-30T10-00-00-000Z.json',
  }
  expect(replacedSummary(replaced)).toBe(
    'The old one no longer signs in. There were no saved secrets to encrypt again. The auth.json from before is kept at /home/pat/.bazilion/upgrades/auth-until-2026-11-30T10-00-00-000Z.json.',
  )
  const busy = replacedSummary({ ...replaced, sessionsEnded: 2, secrets: 7, unreadable: 1 })
  expect(busy).toContain('7 saved secrets were encrypted again with the new one.')
  expect(busy).toContain('1 saved secret was unreadable before and still is: set it again.')
  expect(busy).toContain('2 other browser sessions were ended.')
  expect(replacedSummary({ ...replaced, sessionsEnded: 1, secrets: 1 })).toContain(
    '1 saved secret was encrypted again with the new one. 1 other browser session was ended.',
  )
})
