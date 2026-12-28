// `bazilion open` and `bazilion dashboard` sign a browser in, and say when none opened.

import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect as pw } from '@playwright/test'
import { expect, test } from 'vitest'
import { browser, instance, startWeb } from './web.ts'

startWeb()

// On a Mac `bazilion open` tells the system to open the link, which would open the browser of
// whoever runs the tests: there the hand-off is tested apart (apps/cli/test/sign-in.test.ts).
const onLinux = process.platform === 'linux'

/** `bazilion <args>` of the built package, with `browserCommand` as the browser; beside the instance unless `env` names another home. */
function withBrowser(args: string[], browserCommand: string, env: Record<string, string> = {}) {
  const cli = join(import.meta.dirname, '..', 'apps', 'cli', 'dist', 'cli.js')
  const child = spawn(process.execPath, [cli, ...args], {
    env: { ...process.env, BAZILION_HOME: instance.home, BROWSER: browserCommand, ...env },
    // A group of its own, so that all it started can be ended with it.
    detached: true,
  })
  const heard = { said: '' }
  child.stdout.on('data', (text) => {
    heard.said += text
  })
  child.stderr.on('data', (text) => {
    heard.said += text
  })
  // Once all it said has been read.
  const ended = new Promise<number | null>((done) => child.once('close', done))
  return { child, heard, ended }
}

/** The ports of the instance, as the CLI is told them. */
function besideTheInstance(): string[] {
  return ['--port', new URL(instance.web).port, '--daemon-port', new URL(instance.daemon).port]
}

/** A browser command that writes down what it was started with, then ends with `exit`. */
function browserCommandIn(folder: string, exit = 0): { command: string; started: string } {
  const started = join(folder, 'started')
  const command = join(folder, `browser-${exit}.sh`)
  writeFileSync(
    command,
    `#!/bin/sh\nprintf '%s' "$1" > ${started}.part && mv ${started}.part ${started}\nexit ${exit}\n`,
  )
  chmodSync(command, 0o755)
  return { command, started }
}

/** A port nothing listens on. */
async function freePort(): Promise<string> {
  const server = createServer()
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const { port } = server.address() as AddressInfo
  await new Promise((done) => server.close(done))
  return String(port)
}

test('`bazilion open` signs a browser in without a token, once per link', async () => {
  const cli = join(import.meta.dirname, '..', 'apps', 'cli', 'dist', 'cli.js')
  const link = () => {
    const printed = spawnSync(
      process.execPath,
      [
        cli,
        'open',
        '--print',
        '--port',
        new URL(instance.web).port,
        '--daemon-port',
        new URL(instance.daemon).port,
      ],
      { env: { ...process.env, BAZILION_HOME: instance.home }, encoding: 'utf8' },
    )
    expect(printed.status, printed.stderr).toBe(0)
    return printed.stdout.trim()
  }
  const url = link()
  expect(url.startsWith(`${instance.web}/api/login/link?code=`)).toBe(true)
  const context = await browser.newContext()
  try {
    const page = await context.newPage()
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(String(error)))
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text())
    })
    // The link answers with a page that goes on to the workspace by itself.
    await page.goto(url)
    await page.waitForURL(`${instance.web}/`)
    await pw(page.locator('main')).toBeVisible()

    // The same link again, in a browser that is not signed in, leads to the login page, which
    // says what happened and how to sign in without a token.
    const other = await browser.newContext()
    try {
      const again = await other.newPage()
      await again.goto(url)
      expect(new URL(again.url()).pathname).toBe('/login')
      await pw(again.getByRole('alert')).toContainText('already used or has expired')
      await pw(again.getByText('it signs this browser in')).toBeVisible()
    } finally {
      await other.close()
    }

    // A link clicked in a page of another site (a message it was sent in): that browser is
    // signed in too, and is shown the workspace, not the login page.
    const elsewhere = createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'text/html' })
      response.end(
        `<!doctype html><link rel="icon" href="data:,"><title>elsewhere</title><a href="${link()}">Sign in</a>`,
      )
    })
    await new Promise<void>((done) => elsewhere.listen(0, 'localhost', done))
    const reader = await browser.newContext()
    try {
      expect(new URL(instance.web).hostname).not.toBe('localhost')
      const clicked = await reader.newPage()
      await clicked.goto(`http://localhost:${(elsewhere.address() as AddressInfo).port}/`)
      await clicked.getByRole('link', { name: 'Sign in' }).click()
      await clicked.waitForURL(`${instance.web}/`)
      await pw(clicked.locator('main')).toBeVisible()
    } finally {
      await reader.close()
      elsewhere.close()
    }
    expect(errors).toEqual([])
  } finally {
    await context.close()
  }
})

// `bazilion dashboard` beside a Bazilion that runs starts nothing and ends, like `open`.
test.skipIf(!onLinux).each(['open', 'dashboard'])(
  '`bazilion %s` starts the browser with an address that holds no code, and that signs it in',
  async (command) => {
    const folder = mkdtempSync(join(tmpdir(), 'baz-open-'))
    const context = await browser.newContext()
    try {
      const { command: browserCommand, started } = browserCommandIn(folder)
      const { child, heard, ended } = withBrowser([command, ...besideTheInstance()], browserCommand)
      await pw.poll(() => existsSync(started), { timeout: 15_000 }).toBe(true)
      const address = readFileSync(started, 'utf8')
      expect(address).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/)
      expect(new URL(address).port).not.toBe(new URL(instance.web).port)
      // It waits for the browser it started: it has not ended, and the address answers.
      await new Promise((resolve) => setTimeout(resolve, 1_000))
      expect(child.exitCode, heard.said).toBeNull()

      // The browser that was started opens it, and is signed in.
      const page = await context.newPage()
      await page.goto(address)
      await page.waitForURL(`${instance.web}/`)
      await pw(page.locator('main')).toBeVisible()
      expect(await ended, heard.said).toBe(0)
      expect(heard.said).toContain('signed in')
      // Once: the address answers nobody after that.
      await expect(fetch(address)).rejects.toThrow()
    } finally {
      await context.close()
      rmSync(folder, { recursive: true, force: true })
    }
  },
)

test.skipIf(!onLinux)(
  '`bazilion open` says when no browser opened, and a stopped `bazilion dashboard` stops waiting for one',
  async () => {
    const folder = mkdtempSync(join(tmpdir(), 'baz-open-'))
    try {
      // A browser command that fails, as `xdg-open` does on a computer without a browser.
      const failing = withBrowser(
        ['open', ...besideTheInstance()],
        browserCommandIn(folder, 3).command,
      )
      expect(await failing.ended, failing.heard.said).not.toBe(0)
      expect(failing.heard.said).toContain('No browser opened')
      expect(failing.heard.said).toContain('bazilion open --print')
      expect(failing.heard.said).not.toContain('signed in')
      // And one that is not there.
      const missing = withBrowser(['open', ...besideTheInstance()], join(folder, 'no-such-browser'))
      expect(await missing.ended, missing.heard.said).not.toBe(0)
      expect(missing.heard.said).toContain('No browser could be started')
      expect(missing.heard.said).toContain('bazilion open --print')
      // A dashboard goes on without one, and says how to sign in.
      const without = withBrowser(
        ['dashboard', ...besideTheInstance()],
        browserCommandIn(folder, 3).command,
      )
      expect(await without.ended, without.heard.said).toBe(0)
      expect(without.heard.said).toContain('sign in:   bazilion open --print')
      expect(without.heard.said).not.toContain('signed in')

      // A browser that never asks: the dashboard waits for it, until it is stopped.
      rmSync(join(folder, 'started'), { force: true })
      const { command, started } = browserCommandIn(folder)
      const waiting = withBrowser(['dashboard', ...besideTheInstance()], command)
      await pw.poll(() => existsSync(started), { timeout: 15_000 }).toBe(true)
      await new Promise((resolve) => setTimeout(resolve, 500))
      expect(waiting.child.exitCode, waiting.heard.said).toBeNull()
      waiting.child.kill('SIGTERM')
      expect(await waiting.ended, waiting.heard.said).toBe(0)
      expect(waiting.heard.said).not.toContain('signed in')
      // The address it started the browser with answers nobody any more.
      await expect(fetch(readFileSync(started, 'utf8'))).rejects.toThrow()
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  },
  60_000,
)

// A dashboard that starts Bazilion goes on running, and does not wait for the browser: it
// says how opening went once the command that opens it has ended.
test.skipIf(!onLinux).each([
  [3, 'sign in:   bazilion open --print', 'signed in'],
  [0, 'sign in:   opened in your browser, signed in', 'bazilion open --print'],
])(
  'a `bazilion dashboard` that starts Bazilion says how opening the browser went (its command ends with %i)',
  async (exit, says, not) => {
    const folder = mkdtempSync(join(tmpdir(), 'baz-dashboard-'))
    const web = await freePort()
    const { command, started } = browserCommandIn(folder, exit)
    const running = withBrowser(
      ['dashboard', '--port', web, '--daemon-port', await freePort()],
      command,
      {
        BAZILION_HOME: join(folder, 'home'),
        BAZILION_SCHEDULER: 'off',
        // As the instance's own daemon: it asks nothing of the world outside.
        BAZILION_UPDATE_CHECK: 'false',
        PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: '1',
      },
    )
    let stopped: number | null | undefined
    try {
      // A new home's first start, on whatever CI has left of its machine.
      await pw.poll(() => running.heard.said, { timeout: 150_000 }).toContain(says)
      expect(running.heard.said).not.toContain(not)
      expect(readFileSync(started, 'utf8')).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/)
      // It goes on running, with or without a browser.
      expect(running.child.exitCode, running.heard.said).toBeNull()
      expect((await fetch(`http://127.0.0.1:${web}/login`)).status).toBe(200)
      // Until it is told to stop.
      running.child.kill('SIGTERM')
      stopped = await Promise.race([
        running.ended,
        new Promise<undefined>((late) => setTimeout(() => late(undefined), 30_000)),
      ])
      expect(stopped, running.heard.said).toBe(0)
    } finally {
      // Whatever went wrong above, nothing of it is left running.
      if (stopped === undefined && running.child.pid) {
        try {
          process.kill(-running.child.pid, 'SIGKILL')
        } catch {}
      }
      rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
    }
  },
  240_000,
)
