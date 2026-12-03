// `bazilion chrome-extension` and the doctor's line: what they say of Bazilion's extension for
// Chrome, and, against a real daemon, the extension it writes into the home at its start.

import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { chromeExtensionLines } from '../src/commands/chrome-extension.ts'
import { chromeExtensionDoctorLines } from '../src/commands/doctor.ts'
import { startTestServer, type TestServer } from './server-fixture.ts'

let server: TestServer

beforeAll(async () => {
  server = await startTestServer()
})
afterAll(async () => {
  await server.stop()
})

const folder = '/home/me/.bazilion/chrome-extension'

test('the command says where the extension is, and how to add it while no Chrome is connected', () => {
  const missing = chromeExtensionLines({ folder, connected: false }, 'linux')
  expect(missing.slice(0, 2)).toEqual(['not connected', `folder: ${folder}`])
  expect(missing.join('\n')).toContain('Open chrome://extensions')
  expect(missing.join('\n')).toContain('Ctrl+L in the dialog takes a path')
  expect(chromeExtensionLines({ folder, connected: false }, 'darwin').join('\n')).toContain('⌘⇧G')

  expect(chromeExtensionLines({ folder, connected: true, browser: 'Chrome 158' })).toEqual([
    'connected: Chrome 158. Agents can work in your Chrome.',
    `folder: ${folder}`,
  ])
  const old = chromeExtensionLines({ folder, connected: false, otherRelease: true })
  expect(old[0]).toContain('another release')
  expect(old.join('\n')).not.toContain('Load unpacked')
})

test('the doctor says whether a Chrome is connected, and nothing for a daemon from before', () => {
  expect(chromeExtensionDoctorLines({})).toEqual([])
  expect(
    chromeExtensionDoctorLines({
      chromeExtension: { folder, connected: true, browser: 'Chrome 158' },
    }),
  ).toEqual(['  ✓ Chrome extension connected (Chrome 158)'])
  expect(chromeExtensionDoctorLines({ chromeExtension: { folder, connected: false } })).toEqual([
    '  - Chrome extension: not connected. Agents work in your Chrome only through it: bazilion chrome-extension',
  ])
  expect(
    chromeExtensionDoctorLines({
      chromeExtension: { folder, connected: false, otherRelease: true },
    }),
  ).toEqual(['  ✗ Chrome extension — from another release: reload it at chrome://extensions'])
})

test('a daemon writes the extension into its home, with where to find it', async () => {
  const shown = await server.cli(['chrome-extension', '--json'])
  expect(shown.exitCode).toBe(0)
  const status = JSON.parse(shown.stdout)
  expect(status).toEqual({ folder: join(server.home, 'chrome-extension'), connected: false })
  expect(readdirSync(status.folder).sort()).toEqual([
    'background.js',
    'connection.json',
    'icon-128.png',
    'icon-16.png',
    'icon-32.png',
    'icon-48.png',
    'manifest.json',
  ])
  const connection = JSON.parse(readFileSync(join(status.folder, 'connection.json'), 'utf8'))
  expect(connection.host).toBe('127.0.0.1')
  expect(connection.port).toBe(Number(new URL(server.url).port))
  expect(Buffer.from(connection.key, 'base64url')).toHaveLength(32)

  const text = await server.cli(['chrome-extension'])
  expect(text.stdout).toContain(`folder: ${status.folder}`)
  const doctor = await server.cli(['doctor'])
  expect(doctor.stdout).toContain('Chrome extension: not connected')
})
