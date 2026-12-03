import { expect, test } from 'vitest'
import { browserBlockReason, isBazilionAddress } from '../../src/lib/browser/ssrf.ts'

test('blocks loopback IP literal', async () => {
  expect(await browserBlockReason('http://127.0.0.1/x', false)).toMatch(/private IP literal/)
})

test('blocks private IP literals', async () => {
  expect(await browserBlockReason('http://10.0.0.5/', false)).toBeTruthy()
  expect(await browserBlockReason('http://192.168.1.1/', false)).toBeTruthy()
  expect(await browserBlockReason('http://169.254.1.1/', false)).toBeTruthy()
})

test('blocks localhost + .local hostnames', async () => {
  expect(await browserBlockReason('http://localhost:3000/', false)).toMatch(/blocked hostname/)
  expect(await browserBlockReason('http://printer.local/', false)).toMatch(/blocked hostname/)
})

test('allowPrivate short-circuits the guard', async () => {
  expect(await browserBlockReason('http://127.0.0.1/x', true)).toBeNull()
  expect(await browserBlockReason('http://localhost/x', true)).toBeNull()
})

test('safe in-browser schemes are allowed', async () => {
  expect(await browserBlockReason('data:text/html,<p>hi', false)).toBeNull()
  expect(await browserBlockReason('about:blank', false)).toBeNull()
})

test('file: and other disk/privileged schemes are blocked', async () => {
  expect(await browserBlockReason('file:///etc/passwd', false)).toMatch(/blocked URL scheme/)
  expect(await browserBlockReason('chrome://settings', false)).toMatch(/blocked URL scheme/)
  expect(await browserBlockReason('view-source:http://x', false)).toMatch(/blocked URL scheme/)
})

test('allowPrivate still bypasses scheme checks (local dev)', async () => {
  expect(await browserBlockReason('file:///etc/passwd', true)).toBeNull()
})

test('malformed URLs are left for Playwright to reject', async () => {
  expect(await browserBlockReason('not a url', false)).toBeNull()
})

test("Bazilion's own pages are refused even with private addresses allowed", async () => {
  const env = { BAZILION_PORT: '22945', BAZILION_DAEMON_PORT: '22946' }
  for (const url of [
    'http://127.0.0.1:22945/config/access',
    'http://localhost:22946/api/tokens',
    'http://bazilion.localhost:22945/',
    'http://[::1]:22945/',
  ]) {
    expect(isBazilionAddress(new URL(url), env), url).toBe(true)
  }
  // A development server on another port, which is what allowing private addresses is for.
  expect(isBazilionAddress(new URL('http://127.0.0.1:3000/'), env)).toBe(false)
  expect(isBazilionAddress(new URL('https://example.com/'), env)).toBe(false)
  // With the settings in effect here, the same rule decides a navigation.
  const own = `http://127.0.0.1:${process.env.BAZILION_PORT ?? '22945'}/`
  expect(await browserBlockReason(own, true)).toMatch(/is Bazilion itself/)
  expect(await browserBlockReason('http://127.0.0.1:3000/', true)).toBeNull()
})
