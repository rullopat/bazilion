import { expect, test } from 'vitest'
import { isBrowserEnabled, resolveBrowserConfig } from '../../src/lib/browser/config.ts'

test('browser tools default on', () => {
  expect(isBrowserEnabled({})).toBe(true)
  expect(isBrowserEnabled({ BAZILION_BROWSER_ENABLED: '' })).toBe(true)
  expect(isBrowserEnabled({ BAZILION_BROWSER_ENABLED: 'true' })).toBe(true)
  for (const off of ['false', '0', 'no', 'off']) {
    expect(isBrowserEnabled({ BAZILION_BROWSER_ENABLED: off })).toBe(false)
  }
})

test('defaults: headless, discovery, SSRF proxy on, 15 min idle, 4 sessions', () => {
  expect(resolveBrowserConfig({})).toEqual({
    headless: true,
    allowPrivate: false,
    attach: false,
    tabGroups: 'bazilion',
    idleMs: 900_000,
    maxSessions: 4,
  })
})

test('BAZILION_BROWSER_TAB_GROUPS: one Bazilion group unless it says a group per Team', () => {
  expect(resolveBrowserConfig({ BAZILION_BROWSER_TAB_GROUPS: 'team' }).tabGroups).toBe('team')
  expect(resolveBrowserConfig({ BAZILION_BROWSER_TAB_GROUPS: ' team ' }).tabGroups).toBe('team')
  for (const other of ['', 'bazilion', 'Team', 'agent']) {
    expect(resolveBrowserConfig({ BAZILION_BROWSER_TAB_GROUPS: other }).tabGroups).toBe('bazilion')
  }
})

test('BAZILION_BROWSER_HEADLESS=false asks for a visible window', () => {
  expect(resolveBrowserConfig({ BAZILION_BROWSER_HEADLESS: 'false' }).headless).toBe(false)
  expect(resolveBrowserConfig({ BAZILION_BROWSER_HEADLESS: '0' }).headless).toBe(false)
  expect(resolveBrowserConfig({ BAZILION_BROWSER_HEADLESS: 'true' }).headless).toBe(true)
  expect(resolveBrowserConfig({ BAZILION_BROWSER_HEADLESS: '' }).headless).toBe(true)
})

test('the executable path is trimmed and blank means discovery', () => {
  expect(
    resolveBrowserConfig({ BAZILION_BROWSER_EXECUTABLE_PATH: '   ' }).executablePath,
  ).toBeUndefined()
  expect(
    resolveBrowserConfig({ BAZILION_BROWSER_EXECUTABLE_PATH: ' /usr/bin/brave ' }).executablePath,
  ).toBe('/usr/bin/brave')
})

test('invalid numeric limits fall back to the defaults', () => {
  const config = resolveBrowserConfig({
    BAZILION_BROWSER_IDLE_MS: 'nope',
    BAZILION_BROWSER_MAX_SESSIONS: '-1',
  })
  expect(config.idleMs).toBe(900_000)
  expect(config.maxSessions).toBe(4)
})

test('BAZILION_BROWSER_ATTACH turns on the running browser, with an optional address', () => {
  expect(resolveBrowserConfig({ BAZILION_BROWSER_ATTACH: 'true' }).attach).toBe(true)
  expect(resolveBrowserConfig({ BAZILION_BROWSER_ATTACH: 'true' }).attachUrl).toBeUndefined()
  expect(
    resolveBrowserConfig({
      BAZILION_BROWSER_ATTACH: 'true',
      BAZILION_BROWSER_ATTACH_URL: ' http://127.0.0.1:9222 ',
    }).attachUrl,
  ).toBe('http://127.0.0.1:9222')
  expect(resolveBrowserConfig({ BAZILION_BROWSER_ATTACH: 'off' }).attach).toBe(false)
})
