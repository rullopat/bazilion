// The browser against a real Chromium (whatever findBrowserExecutable picks): the
// pool's pages, refs, paging, tabs, profile persistence, stop and reset, and the
// launch-level network and profile controls. Skipped when no browser is installed.

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BrowserContext, Page } from 'playwright'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import { type ClientOptions, WebSocket } from 'ws'
import { resolvePaths } from '../../src/core/paths.ts'
import type { BrowserConfig } from '../../src/lib/browser/config.ts'
import { findBrowserExecutable } from '../../src/lib/browser/executable.ts'
import { type AgentBrowser, launchBrowser } from '../../src/lib/browser/launch.ts'
import {
  browserStatus,
  closeBrowserLane,
  closeBrowserSession,
  invokeBrowserAction,
  removeBrowserProfile,
  removeUploadsLeftBy,
} from '../../src/lib/browser/pool.ts'
import { closeSsrfProxy, getSsrfProxy } from '../../src/lib/browser/proxy.ts'
import { resources, shutdownResources } from '../../src/lib/resources.ts'
import type { ToolResultPart } from '../../src/runtime/tools/types.ts'
import {
  browserCommands,
  browserProcesses,
  createInstrumentedOrigin,
  type InstrumentedOrigin,
  listeningPorts,
} from '../fixtures/browser-managed.ts'
import { createUploadOrigin, keptUploads, uploadTool } from '../fixtures/browser-upload.ts'

// Linux and macOS only: these read the browser's processes with ps and lsof, and its profile lock
// as those make it.
const available = (() => {
  if (process.platform === 'win32') return false
  try {
    findBrowserExecutable()
    return true
  } catch {
    return false
  }
})()

// Loopback test pages, so the SSRF proxy is off.
const CONFIG: BrowserConfig = {
  headless: true,
  allowPrivate: true,
  attach: false,
  tabGroups: 'bazilion',
  idleMs: 60_000,
  maxSessions: 4,
}
const home = mkdtempSync(join(tmpdir(), 'baz-browser-live-'))
const paths = resolvePaths(home)
let server: Server
let origin = ''

const html = (body: string) =>
  `<!doctype html><html><head><title>Live</title></head><body>${body}</body></html>`
const PAGES: Record<string, string> = {
  '/hello': html('<h1>Hello Bazilion</h1><button>Go</button>'),
  // Text changing every 20 ms must not get in the way of a click.
  '/ticker': html(
    '<p id="tick">0</p><p id="result">waiting</p>' +
      "<button onclick=\"document.getElementById('result').textContent = 'clicked'\">Press</button>" +
      '<input aria-label="Query">' +
      "<script>let n = 0; setInterval(() => { document.getElementById('tick').textContent = String(++n) }, 20)</script>",
  ),
  // A page of an app under test: an error in the console, an uncaught one, a failed request,
  // text that shows late, and a file to download.
  '/app': html(
    '<h1>App</h1><main id="main"><p>Readable article text for the reader.</p></main>' +
      '<p id="later"></p><a id="dl" href="/report.csv">Report</a>' +
      "<script>console.error('boom in console'); fetch('/missing-api'); " +
      "setTimeout(() => { document.getElementById('later').textContent = 'Loaded late' }, 600); " +
      "setTimeout(() => { throw new Error('uncaught boom') }, 50)</script>",
  ),
  '/media': html(
    "<meta name='viewport' content='width=device-width'><p id='m'></p><script>document.getElementById('m').textContent = [matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light', innerWidth, navigator.language, Intl.DateTimeFormat().resolvedOptions().timeZone].join('|')</script>",
  ),
  // A helper's page opens a pop-up, which opens another.
  '/opener': html('<button onclick="window.open(\'/middle\')">Open</button>'),
  '/middle': html('<button onclick="window.open(\'/final\')">Open</button>'),
  '/final': html('<h1>Final pop-up</h1>'),
  '/long': html(
    Array.from(
      { length: 1500 },
      (_, i) => `<p>paragraph number ${i} with some filler text</p>`,
    ).join(''),
  ),
}

beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.url === '/set-cookie') {
      res.setHeader('set-cookie', 'baziu=purr; Max-Age=3600; Path=/')
      res.end(html('<p>cookie set</p>'))
      return
    }
    if (req.url === '/report.csv') {
      res.writeHead(200, {
        'content-type': 'text/csv',
        'content-disposition': 'attachment; filename="report.csv"',
      })
      res.end('a,b\n1,2\n')
      return
    }
    if (req.url === '/show-cookie') {
      res.end(html(`<p>cookie: ${req.headers.cookie ?? 'none'}</p>`))
      return
    }
    const page = PAGES[req.url ?? '']
    res.writeHead(page ? 200 : 404, { 'content-type': 'text/html' }).end(page ?? 'not found')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

afterAll(async () => {
  await shutdownResources()
  await new Promise((resolve) => server.close(resolve))
  rmSync(home, { recursive: true, force: true })
})

const run = (agent: string, action: string, args: Record<string, unknown> = {}) =>
  invokeBrowserAction(agent, action, args, CONFIG, paths)
const textOf = (parts: ToolResultPart[]) =>
  parts.map((part) => (part.type === 'text' ? part.text : '')).join('')
const refOf = (snapshot: string, pattern: RegExp) => {
  const ref = pattern.exec(snapshot)?.[1]
  if (!ref) throw new Error(`no ref matching ${pattern} in:\n${snapshot}`)
  return ref
}

const processesOf = (agent: string) => browserProcesses(join(paths.browserDir(agent), 'user-data'))

const live = test.skipIf(!available)

live(
  'navigate, snapshot and screenshot a page in one reused browser',
  async () => {
    const nav = textOf(await run('live-a', 'navigate', { url: `${origin}/hello` }))
    expect(nav).toContain('- Page title: Live')
    expect(nav).toContain('Hello Bazilion')
    expect(nav).toMatch(/button "Go" \[ref=e\d+\]/)
    const session = resources().browsers.get('live-a')

    const shot = await run('live-a', 'take_screenshot')
    const image = shot.find((part) => part.type === 'image')
    expect(image?.type === 'image' && image.mimeType).toBe('image/png')
    expect(textOf(await run('live-a', 'snapshot'))).toContain('Hello Bazilion')
    expect(textOf(await run('live-a', 'network'))).toContain(`GET 200 ${origin}/hello`)
    expect(resources().browsers.get('live-a')).toBe(session)
  },
  120_000,
)

live(
  'errors, network, text, wait, element screenshot, PDF and a download, for a page under test',
  async () => {
    await run('live-app', 'navigate', { url: `${origin}/app` })
    const waited = textOf(await run('live-app', 'wait', { seconds: 10, text: 'Loaded late' }))
    expect(waited).toContain('Done waiting for "Loaded late" to show')
    const errors = textOf(await run('live-app', 'errors'))
    expect(errors).toContain('boom in console')
    expect(errors).toContain('[uncaught] uncaught boom')
    // Read once: asked again, there is nothing new.
    expect(textOf(await run('live-app', 'errors'))).toMatch(/^No console errors/)
    expect(textOf(await run('live-app', 'network', { filter: 'missing' }))).toBe(
      `GET 404 ${origin}/missing-api`,
    )
    expect(textOf(await run('live-app', 'text'))).toContain('Readable article text for the reader.')
    const missed = textOf(await run('live-app', 'wait', { seconds: 0.3, text: 'Never there' }))
    expect(missed).toMatch(/Waited up to 0.3 s for "Never there" to show, and it did not happen/)

    const snapshot = textOf(await run('live-app', 'snapshot'))
    const heading = refOf(snapshot, /heading "App" \[level=1\] \[ref=((?:f\d+)?e\d+)\]/)
    const shot = await run('live-app', 'take_screenshot', { ref: heading })
    expect(shot.some((part) => part.type === 'image')).toBe(true)

    const pdf = textOf(await run('live-app', 'pdf'))
    const pdfPath = /saved .*at (\S+\.pdf)\./i.exec(pdf)?.[1] ?? ''
    expect(pdfPath.startsWith(join(paths.agentDir('live-app'), 'uploads', 'browser'))).toBe(true)
    expect(readFileSync(pdfPath).subarray(0, 4).toString()).toBe('%PDF')

    const link = refOf(
      textOf(await run('live-app', 'snapshot')),
      /link "Report" \[ref=((?:f\d+)?e\d+)\]/,
    )
    // The click's own result names the download when it is quick; a wait names it otherwise.
    let said = textOf(await run('live-app', 'click', { ref: link }))
    if (!said.includes('Downloaded report.csv'))
      said = textOf(await run('live-app', 'wait', { seconds: 10, download: true }))
    const saved = /Downloaded report\.csv: saved at (\S+)/.exec(said)?.[1] ?? ''
    expect(saved.startsWith(join(paths.agentDir('live-app'), 'uploads', 'browser'))).toBe(true)
    expect(readFileSync(saved, 'utf8')).toBe('a,b\n1,2\n')
  },
  120_000,
)

live(
  'a page is given files of the Agent, in a file field and in the file dialog a button opens',
  async () => {
    const site = await createUploadOrigin()
    const workspace = mkdtempSync(join(tmpdir(), 'baz-upload-workspace-'))
    const elsewhere = mkdtempSync(join(tmpdir(), 'baz-upload-elsewhere-'))
    try {
      writeFileSync(join(workspace, 'report.txt'), 'the report as it was given')
      writeFileSync(join(workspace, 'photo.png'), 'first picture')
      mkdirSync(join(workspace, 'other'))
      writeFileSync(join(workspace, 'other', 'photo.png'), 'second picture, same name')
      writeFileSync(join(elsewhere, 'secret.txt'), 'a secret of the host')
      symlinkSync(join(elsewhere, 'secret.txt'), join(workspace, 'link.txt'))
      const upload = uploadTool(run, 'live-upload', workspace, paths)
      const kept = () => keptUploads(paths)

      const page = textOf(await run('live-upload', 'navigate', { url: `${site.origin}/` }))
      const field = refOf(page, /button "Document" \[ref=((?:f\d+)?e\d+)\]/)
      const given = await upload(field, ['report.txt'])
      expect(given).toContain('picked report.txt of 26 bytes')
      // The file dialog of a hidden field, opened by a button: answered, with two files of one
      // name from two folders.
      const button = refOf(given, /button "Choose pictures" \[ref=((?:f\d+)?e\d+)\]/)
      const pictures = await upload(button, ['photo.png', 'other/photo.png'])
      expect(pictures).toContain('picked photo.png of 13 bytes')
      expect(pictures).toContain('picked photo.png of 25 bytes')

      // The browser reads a file when the page sends it. What it reads is the copy it was given:
      // what the Agent puts in the file's place afterwards, a link out of its workspace too, is
      // not sent.
      rmSync(join(workspace, 'report.txt'))
      symlinkSync(join(elsewhere, 'secret.txt'), join(workspace, 'report.txt'))
      expect(kept()).toHaveLength(2)
      // The worker that gave them ends. What it left without handing it on (it was ended while
      // it copied) goes; what a page was given and still reads stays, and so does what another
      // worker made.
      const left = `${process.pid}-left-half-copied`
      const another = `${process.pid}0-of-another-worker`
      for (const name of [left, another]) mkdirSync(join(paths.browserUploadsDir, name))
      removeUploadsLeftBy(process.pid, paths.browserUploadsDir)
      expect(kept()).toHaveLength(3)
      expect(kept()).not.toContain(left)
      rmSync(join(paths.browserUploadsDir, another), { recursive: true })
      const send = refOf(pictures, /button "Send" \[ref=((?:f\d+)?e\d+)\]/)
      await run('live-upload', 'click', { ref: send })
      const sent = textOf(await run('live-upload', 'wait', { seconds: 10, text: 'received 1' }))
      expect(sent).toContain('Done waiting')
      const body = site.received[0]?.toString('latin1') ?? ''
      expect(body).toContain('filename="report.txt"')
      expect(body).toContain('the report as it was given')
      expect(body).toContain('first picture')
      expect(body).toContain('second picture, same name')
      expect(body).not.toContain('a secret of the host')

      // What is not the Agent's to read is not given, and nothing is kept for it.
      await expect(upload(field, ['link.txt'])).rejects.toThrow(
        'browser_upload: link.txt must stay within your workspace or uploads',
      )
      await expect(upload(field, [join(elsewhere, 'secret.txt')])).rejects.toThrow(
        'is not in your workspace or uploads',
      )
      await expect(upload(field, ['missing.txt'])).rejects.toThrow(
        'browser_upload: no such file: missing.txt',
      )
      // The daemon's side takes only the copies the tool made: no other path reaches a browser.
      for (const [files, folder] of [
        [[join(workspace, 'photo.png')], workspace],
        [[join(elsewhere, 'secret.txt')], join(paths.browserUploadsDir, kept()[0] ?? '')],
        [[paths.browserUploadsDir], paths.browserUploadsDir],
      ] as const) {
        await expect(run('live-upload', 'upload', { ref: field, files, folder })).rejects.toThrow(
          'browser_upload takes the files its own tool copied',
        )
      }
      // Nor is a file kept that the page did not take.
      const plain = refOf(pictures, /button "Nothing to pick" \[ref=((?:f\d+)?e\d+)\]/)
      expect(await upload(plain, ['photo.png'])).toContain(
        `pressing ${plain} opened no file dialog`,
      )
      expect(await upload('e999', ['photo.png'])).toContain('is not on the page any more')
      expect(kept()).toHaveLength(2)

      // The copies last as long as the page that was given them: another address in the same
      // tab keeps them, a tab that closes takes its own along, and a browser that quits the rest.
      await run('live-upload', 'navigate', { url: `${site.origin}/again` })
      expect(kept()).toHaveLength(2)
      const again = textOf(await run('live-upload', 'tabs', { op: 'new', url: `${site.origin}/` }))
      await upload(refOf(again, /button "Document" \[ref=((?:f\d+)?e\d+)\]/), ['photo.png'])
      expect(kept()).toHaveLength(3)
      const listed = textOf(await run('live-upload', 'tabs', { op: 'list' }))
      const second = /^\* (\S+)/m.exec(listed)?.[1] ?? ''
      expect(textOf(await run('live-upload', 'tabs', { op: 'close', tabId: second }))).toBe(
        `Closed ${second}.`,
      )
      expect(kept()).toHaveLength(2)
      await closeBrowserSession('live-upload')
      expect(kept()).toEqual([])
    } finally {
      await closeBrowserSession('live-upload')
      await site.close()
      rmSync(workspace, { recursive: true, force: true })
      rmSync(elsewhere, { recursive: true, force: true })
    }
  },
  120_000,
)

live(
  'files are dropped where a page takes only dragged ones, and a file dialog that a click opens is caught',
  async () => {
    const site = await createUploadOrigin()
    const workspace = mkdtempSync(join(tmpdir(), 'baz-drop-workspace-'))
    try {
      const clip = Buffer.alloc(3 * 1024 * 1024, 'frames ')
      writeFileSync(join(workspace, 'clip.mp4'), clip)
      writeFileSync(join(workspace, 'photo.png'), 'first picture')
      const upload = uploadTool(run, 'live-drop', workspace, paths)

      const page = textOf(await run('live-drop', 'navigate', { url: `${site.origin}/` }))
      // Dropped as a hand drops them: the browser's own events, each file a file of the computer
      // (the page says so when it is otherwise), several at once.
      const area = refOf(page, /region "Drop files here" \[ref=((?:f\d+)?e\d+)\]/)
      const dropped = await upload(area, ['clip.mp4', 'photo.png'], { drop: true })
      expect(dropped).toMatch(/dropped clip\.mp4 of 3145728 bytes\n/)
      expect(dropped).toMatch(/dropped photo\.png of 13 bytes\n/)
      // An area that takes files only once they have been over it a moment gets that moment,
      // and it may name a move as what its drop does.
      const late = refOf(page, /region "Attach by dropping" \[ref=((?:f\d+)?e\d+)\]/)
      expect(await upload(late, ['photo.png'], { drop: true })).toMatch(
        /dropped photo\.png of 13 bytes, late\n/,
      )
      // One taller than the view is given them where it shows.
      const tall = refOf(page, /region "Drop anywhere" \[ref=((?:f\d+)?e\d+)\]/)
      expect(await upload(tall, ['photo.png'], { drop: true })).toMatch(
        /dropped photo\.png of 13 bytes, anywhere\n/,
      )
      // What takes no files is told so, hears that they left, and gets none.
      const plain = refOf(page, /button "Nothing to pick" \[ref=((?:f\d+)?e\d+)\]/)
      const refused = await upload(plain, ['photo.png'], { drop: true })
      expect(refused).toContain(`nothing took the files held over ${plain}`)
      expect(refused).toContain('files left the button')
      // A frame hears nothing of what is held over it: what is inside it does.
      const frame = refOf(page, /iframe \[ref=((?:f\d+)?e\d+)\]/)
      expect(await upload(frame, ['photo.png'], { drop: true })).toContain(
        `${frame} did not hear of the files held over it`,
      )
      expect(refused.match(/: dropped \S+ of \d+ bytes/g)).toHaveLength(4)
      expect(keptUploads(paths)).toHaveLength(3)
      // Pressed without `drop`, an area that opens no dialog is told how it is given files.
      expect(await upload(area, ['photo.png'])).toContain(
        `pressing ${area} opened no file dialog: give the ref of the file field, or of what opens the dialog. An area that takes only files dragged onto it is given them with "drop": true`,
      )

      // A plain click on what opens a file dialog: the dialog is caught, the Agent is told, and
      // the same ref takes the files.
      const button = refOf(page, /button "Choose pictures" \[ref=((?:f\d+)?e\d+)\]/)
      const clicked = textOf(await run('live-drop', 'click', { ref: button }))
      expect(clicked).toMatch(
        new RegExp(
          `^A file dialog opened and was not shown\\. To give it files, call browser_upload with the ref you acted on \\(${button}\\) and the files`,
        ),
      )
      expect(await upload(button, ['photo.png'])).toMatch(/picked photo\.png of 13 bytes\n/)
      // A click that opens none says nothing of it; nor does a key. A key that opens one is
      // caught as a click is: back on the button before, and Enter.
      expect(textOf(await run('live-drop', 'click', { ref: plain }))).not.toContain('file dialog')
      expect(textOf(await run('live-drop', 'press_key', { key: 'Shift+Tab' }))).not.toContain(
        'file dialog',
      )
      expect(textOf(await run('live-drop', 'press_key', { key: 'Enter' }))).toMatch(
        /^A file dialog opened and was not shown\. To give it files, call browser_upload with the ref of what opened it and the files/,
      )

      // What was dropped is sent as it is.
      const send = refOf(page, /button "Send" \[ref=((?:f\d+)?e\d+)\]/)
      await run('live-drop', 'click', { ref: send })
      const sent = textOf(await run('live-drop', 'wait', { seconds: 10, text: 'received 1' }))
      expect(sent).toContain('Done waiting')
      const body = site.received[0] ?? Buffer.alloc(0)
      expect(body.includes('filename="clip.mp4"')).toBe(true)
      expect(body.includes(clip)).toBe(true)
      expect(body.toString('latin1').match(/first picture/g)).toHaveLength(4)
    } finally {
      await closeBrowserSession('live-drop')
      await site.close()
      rmSync(workspace, { recursive: true, force: true })
    }
  },
  120_000,
)

live(
  'emulation shows a tab as a phone, dark, in another locale and time zone, and resets',
  async () => {
    await run('live-media', 'navigate', { url: `${origin}/media` })
    const said = textOf(
      await run('live-media', 'emulate', {
        device: 'iPhone 15',
        color_scheme: 'dark',
        locale: 'it-IT',
        timezone: 'Europe/Rome',
      }),
    )
    expect(said).toContain('iPhone 15, 393×659')
    await run('live-media', 'navigate', { url: `${origin}/media` })
    expect(textOf(await run('live-media', 'text'))).toContain('dark|393|it-IT|Europe/Rome')
    await run('live-media', 'emulate', { reset: true })
    await run('live-media', 'navigate', { url: `${origin}/media` })
    expect(textOf(await run('live-media', 'text'))).not.toContain('dark|393|it-IT')
    await expect(run('live-media', 'emulate', { device: 'Nokia 3310' })).rejects.toThrow(
      /Unknown device/,
    )
  },
  120_000,
)

live(
  'a fresh browser on about:blank points the model at browser_navigate',
  async () => {
    for (const action of ['snapshot', 'take_screenshot']) {
      const result = await run('live-blank', action)
      expect(result.every((part) => part.type === 'text')).toBe(true)
      expect(textOf(result)).toMatch(/about:blank.*browser_navigate/)
    }
  },
  120_000,
)

live(
  'refs act on a page that keeps changing, and a missing ref fails at once',
  async () => {
    const page = textOf(await run('live-a', 'navigate', { url: `${origin}/ticker` }))
    const typed = textOf(
      await run('live-a', 'type', {
        ref: refOf(page, /textbox "Query" \[ref=((?:f\d+)?e\d+)\]/),
        text: 'purr',
      }),
    )
    expect(typed).toMatch(/textbox "Query"[^\n]*: purr/)
    const clicked = textOf(
      await run('live-a', 'click', { ref: refOf(typed, /button "Press" \[ref=((?:f\d+)?e\d+)\]/) }),
    )
    expect(clicked).toContain('clicked')

    const started = Date.now()
    const missing = textOf(await run('live-a', 'click', { ref: 'e99999' }))
    expect(Date.now() - started).toBeLessThan(5_000)
    expect(missing).toMatch(/Ref "e99999" is not on the page any more, so nothing was done/)
    expect(missing).toContain('- Page URL:')
    await expect(run('live-a', 'click', { ref: 'e1 >> css=body' })).rejects.toThrow(/element ref/)
  },
  120_000,
)

live(
  'a long snapshot is read page by page',
  async () => {
    const first = textOf(await run('live-a', 'navigate', { url: `${origin}/long` }))
    const total = Number(/page 1 of (\d+)/.exec(first)?.[1])
    expect(total).toBeGreaterThan(1)
    expect(first).toContain('browser_snapshot {"page": 2}')
    const last = textOf(await run('live-a', 'snapshot', { page: total }))
    expect(last).toContain(`page ${total} of ${total}`)
    expect(last).toContain('paragraph number 1499')
    await expect(run('live-a', 'snapshot', { page: total + 1 })).rejects.toThrow(/between 1 and/)
  },
  120_000,
)

live(
  'tabs open, list, switch and close by id',
  async () => {
    await run('live-a', 'navigate', { url: `${origin}/hello` })
    const opened = textOf(await run('live-a', 'tabs', { op: 'new', url: `${origin}/ticker` }))
    expect(opened).toContain('/ticker')
    const listed = textOf(await run('live-a', 'tabs', { op: 'list' }))
    expect(listed).toMatch(/^ {2}tab-1 .*\/hello$/m)
    expect(listed).toMatch(/^\* tab-2 .*\/ticker$/m)
    expect(textOf(await run('live-a', 'tabs', { op: 'select', tabId: 'tab-1' }))).toContain(
      'Hello Bazilion',
    )
    expect(textOf(await run('live-a', 'tabs', { op: 'close', tabId: 'tab-2' }))).toBe(
      'Closed tab-2.',
    )
    expect(textOf(await run('live-a', 'tabs', { op: 'list' }))).not.toContain('tab-2')
  },
  120_000,
)

live(
  'helpers browse at once in one browser, each in tabs of its own, and none waits for another',
  async () => {
    const as = (lane: string | undefined, action: string, args: Record<string, unknown> = {}) =>
      invokeBrowserAction('live-lanes', action, args, CONFIG, paths, lane ? { lane } : {})
    // The Agent's own turn and two helpers, each on a page of its own, all at once.
    const [own, first, second] = await Promise.all([
      as(undefined, 'navigate', { url: `${origin}/hello` }),
      as('helper-1', 'navigate', { url: `${origin}/app` }),
      as('helper-2', 'navigate', { url: `${origin}/ticker` }),
    ])
    expect(textOf(own)).toContain('Hello Bazilion')
    expect(textOf(first)).toContain('heading "App"')
    expect(textOf(second)).toContain('button "Press"')
    // One browser.
    expect(resources().browsers.get('live-lanes')?.browser.pages()).toHaveLength(3)

    // Each reads and acts on its own page, whatever the others did since.
    expect(textOf(await as('helper-1', 'text'))).toContain('Readable article text')
    expect(textOf(await as(undefined, 'text'))).toContain('Hello Bazilion')
    const press = refOf(
      textOf(await as('helper-2', 'snapshot')),
      /button "Press" \[ref=((?:f\d+)?e\d+)\]/,
    )
    await as(undefined, 'navigate', { url: `${origin}/long` })
    expect(textOf(await as('helper-2', 'click', { ref: press }))).toContain('clicked')

    // Its tabs, its errors and its requests are its own.
    expect(textOf(await as('helper-2', 'tabs', { op: 'list' }))).toMatch(
      /^\* tab-\d+ {2}\S+\/ticker$/,
    )
    expect(textOf(await as(undefined, 'tabs', { op: 'list' }))).not.toMatch(/ticker|\/app/)
    await vi.waitFor(async () =>
      expect(textOf(await as('helper-1', 'errors'))).toContain('[uncaught] uncaught boom'),
    )
    expect(textOf(await as(undefined, 'errors'))).not.toContain('boom')
    expect(textOf(await as('helper-2', 'network'))).not.toContain('/app')

    // A long wait in one holds up nobody else.
    const waiting = as('helper-1', 'wait', { seconds: 30, text: 'Never there' })
    const started = Date.now()
    expect(textOf(await as('helper-2', 'text'))).toContain('clicked')
    expect(textOf(await as(undefined, 'snapshot'))).toContain('paragraph number 0')
    expect(Date.now() - started).toBeLessThan(10_000)

    // That helper's turn ends mid-wait: its tab closes, which ends the wait at once; the browser
    // the others use goes on.
    await closeBrowserLane('live-lanes', 'helper-1')
    expect(textOf(await waiting)).toMatch(/"Never there" to show, and it did not happen/)
    expect(Date.now() - started).toBeLessThan(20_000)
    expect(resources().browsers.get('live-lanes')?.browser.pages()).toHaveLength(2)
    expect(textOf(await as('helper-2', 'text'))).toContain('clicked')
    await closeBrowserSession('live-lanes')
  },
  120_000,
)

live(
  'the browser names the tab that opened a pop-up after that tab closed; the pop-up is the helper’s',
  async () => {
    const as = (lane: string | undefined, action: string, args: Record<string, unknown> = {}) =>
      invokeBrowserAction('live-popup', action, args, CONFIG, paths, lane ? { lane } : {})
    await as(undefined, 'navigate', { url: `${origin}/hello` })
    await as('helper-1', 'navigate', { url: `${origin}/opener` })
    const browser = resources().browsers.get('live-popup')?.browser
    const helperTab = browser?.pages().find((page) => page.url().endsWith('/opener'))
    if (!browser || !helperTab) throw new Error('the helper has no tab')
    const middleOpened = helperTab.waitForEvent('popup')
    await helperTab.click('button')
    const middle = await middleOpened
    await middle.waitForLoadState()
    // The middle pop-up opens the last one, and is closed: the browser still names the last
    // one's opener, closed as it is. (Playwright reports it as a pop-up here, since it is quicker
    // than the close; browser-lifecycle.test.ts has the pool place one it did not report.)
    const finalOpened = browser.context.waitForEvent('page')
    await middle.click('button')
    const final = await finalOpened
    await middle.close()
    expect(await browser.openerOf?.(final)).toBe(middle)
    await final.waitForURL(/\/final$/)
    await vi.waitFor(async () =>
      expect(textOf(await as('helper-1', 'tabs', { op: 'list' }))).toMatch(/\/final$/m),
    )
    expect(textOf(await as(undefined, 'tabs', { op: 'list' }))).not.toContain('/final')
    // It closes with the helper's tabs.
    await closeBrowserLane('live-popup', 'helper-1')
    expect(final.isClosed()).toBe(true)
    await closeBrowserSession('live-popup')
  },
  120_000,
)

live(
  'cookies survive a browser restart; stop keeps the profile and ends the processes',
  async () => {
    await run('live-b', 'navigate', { url: `${origin}/set-cookie` })
    await closeBrowserSession('live-b')
    expect(resources().browsers.has('live-b')).toBe(false)
    expect(existsSync(paths.browserDir('live-b'))).toBe(true)
    await vi.waitFor(() => expect(processesOf('live-b')).toEqual([]), { timeout: 5_000 })

    const shown = textOf(await run('live-b', 'navigate', { url: `${origin}/show-cookie` }))
    expect(shown).toContain('cookie: baziu=purr')
  },
  120_000,
)

live(
  'a crashed browser reads as stopped, leaves no process behind and is not signalled again',
  async () => {
    await run('live-d', 'navigate', { url: `${origin}/hello` })
    const session = resources().browsers.get('live-d')
    const lock = readlinkSync(join(paths.browserDir('live-d'), 'user-data', 'SingletonLock'))
    process.kill(Number(/-(\d+)$/.exec(lock)?.[1]), 'SIGKILL')
    await vi.waitFor(() => expect(session?.browser.running).toBe(false), { timeout: 5_000 })
    expect(browserStatus('live-d', CONFIG, paths, true).running).toBe(false)
    await vi.waitFor(() => expect(processesOf('live-d')).toEqual([]), { timeout: 5_000 })
    // Its process group went with it; closing the dead session signals no group.
    const kill = vi.spyOn(process, 'kill')
    try {
      await closeBrowserSession('live-d')
      expect(kill.mock.calls.filter(([target]) => target < 0)).toEqual([])
    } finally {
      kill.mockRestore()
    }
  },
  120_000,
)

live(
  'a browser left behind by a dead daemon is replaced; reset deletes the profile',
  async () => {
    await run('live-c', 'navigate', { url: `${origin}/hello` })
    // Forget the session without closing it, as a crashed daemon would.
    const orphan = resources().browsers.get('live-c')
    resources().browsers.delete('live-c')
    expect(textOf(await run('live-c', 'navigate', { url: `${origin}/hello` }))).toContain(
      'Hello Bazilion',
    )
    await vi.waitFor(() => expect(orphan?.browser.running).toBe(false), { timeout: 5_000 })

    await removeBrowserProfile('live-c', paths)
    expect(existsSync(paths.browserDir('live-c'))).toBe(false)
    await vi.waitFor(() => expect(processesOf('live-c')).toEqual([]), { timeout: 5_000 })
  },
  120_000,
)

// Every destination is a loopback fixture; under the SSRF proxy it must see no request.
describe.skipIf(!available)('launch controls', () => {
  let scratch = ''
  const executablePath = available ? findBrowserExecutable().path : ''
  let origin: InstrumentedOrigin
  let proxyUrl: string
  const open: AgentBrowser[] = []

  async function launch(name: string, withProxy: boolean): Promise<AgentBrowser> {
    const browser = await launchBrowser({
      executablePath,
      dir: join(scratch, name),
      headless: true,
      ...(withProxy ? { proxyUrl } : {}),
    })
    open.push(browser)
    return browser
  }

  async function closed(browser: AgentBrowser, name: string): Promise<void> {
    await browser.close()
    await vi.waitFor(() => expect(browserProcesses(join(scratch, name, 'user-data'))).toEqual([]), {
      timeout: 8_000,
    })
  }

  const pageOf = async (context: BrowserContext): Promise<Page> =>
    context.pages()[0] ?? (await context.newPage())

  beforeAll(async () => {
    scratch = mkdtempSync(join(tmpdir(), 'baz-browser-managed-'))
    origin = await createInstrumentedOrigin()
    proxyUrl = await getSsrfProxy()
  })

  afterAll(async () => {
    await Promise.all(open.map((browser) => browser.close()))
    await origin?.close()
    await closeSsrfProxy()
    rmSync(scratch, { recursive: true, force: true })
  })

  test('behind the proxy, loopback fetch, iframe, WebSocket and popup reach nothing', {
    timeout: 60_000,
  }, async () => {
    const browser = await launch('proxied', true)
    const page = await pageOf(browser.context)
    await page.evaluate(`(async () => {
      const origin = ${JSON.stringify(origin.origin)}
      await fetch(origin + '/probe', { mode: 'no-cors' }).catch(() => {})
      const frame = document.createElement('iframe')
      frame.src = origin + '/probe'
      document.body.appendChild(frame)
      await new Promise((resolve) => {
        const ws = new WebSocket('ws://' + new URL(origin).host + '/probe')
        ws.onopen = ws.onerror = resolve
        setTimeout(resolve, 3000)
      })
    })()`)
    // A click-triggered popup, so the popup blocker is not what stops it.
    await page.setContent(`<button onclick="window.open('${origin.origin}/probe')">open</button>`)
    await page.click('button')
    await expect.poll(() => browser.context.pages().length).toBe(2)
    await page.waitForTimeout(1_000)
    expect(origin.hits).toEqual([])
  })

  test('pages and frames have no WebRTC', { timeout: 60_000 }, async () => {
    const browser = open[0] ?? (await launch('proxied', true))
    const page = await pageOf(browser.context)
    await page.setContent('<iframe srcdoc="<p>frame</p>"></iframe>')
    await expect.poll(() => page.frames().length).toBe(2)
    for (const frame of page.frames()) {
      expect(
        await frame.evaluate(
          `[typeof RTCPeerConnection, typeof webkitRTCPeerConnection, typeof mozRTCPeerConnection]`,
        ),
      ).toEqual(['undefined', 'undefined', 'undefined'])
    }
    await closed(browser, 'proxied')
  })

  test("a download reaches the daemon, never the browser's own Downloads folder", {
    timeout: 60_000,
  }, async () => {
    const browser = await launch('downloads', false)
    const page = await pageOf(browser.context)
    await page.goto(`${origin.origin}/download-page`)
    const download = page.waitForEvent('download')
    await page.click('#dl')
    // The pool saves it with the Agent's uploads (see its own test above).
    expect(await (await download).failure()).toBeNull()
    const saved = join(scratch, 'downloads', 'home', 'Downloads')
    expect(existsSync(saved) ? readdirSync(saved) : []).toEqual([])
    await closed(browser, 'downloads')
  })

  test("cookies and a service worker survive a restart; the worker's own requests stay behind the proxy", {
    timeout: 120_000,
  }, async () => {
    const first = await launch('persistent', false)
    const page = await pageOf(first.context)
    await page.goto(`${origin.origin}/sw-page`)
    // The browser stores a worker once it is installed: one closed before that is lost. The page
    // reports the worker's state in its title, which this waits for. (waitForFunction takes a
    // returned promise as "true" at once, so it cannot wait on getRegistrations() itself.)
    await page.waitForFunction('/^SW-(ACTIVATED|REJECTED)/.test(document.title)')
    expect(await page.title()).toBe('SW-ACTIVATED')
    await first.context.addCookies([
      {
        name: 'baziu',
        value: 'purr',
        url: origin.origin,
        expires: Math.floor(Date.now() / 1000) + 3_600,
      },
    ])
    await closed(first, 'persistent')

    origin.hits.length = 0
    const second = await launch('persistent', true)
    expect((await second.context.cookies()).some((c) => c.name === 'baziu')).toBe(true)
    const again = await pageOf(second.context)
    await again.goto(`${origin.origin}/sw-scope/check`)
    const text = await again.locator('body').innerText()
    expect(text).toContain('persisted-worker-active')
    expect(text).toMatch(/network-(blocked|status:403)/)
    expect(origin.hits).toEqual([])
    await closed(second, 'persistent')
  })

  /** Whether a WebSocket is let in at the address. */
  const upgrades = (url: string, options: ClientOptions = {}): Promise<boolean> =>
    new Promise((resolve) => {
      const socket = new WebSocket(url, options)
      socket.once('open', () => {
        socket.terminate()
        resolve(true)
      })
      socket.once('unexpected-response', (req) => {
        req.destroy()
        resolve(false)
      })
      socket.once('error', () => resolve(false))
    })

  test('the browser listens on no port, and no port of the daemon says where it is', {
    timeout: 60_000,
  }, async () => {
    const before = listeningPorts(process.pid)
    const browser = await launch('no-port', false)
    const userDataDir = join(scratch, 'no-port', 'user-data')
    const page = await pageOf(browser.context)
    await page.goto(`${origin.origin}/download-page`)
    expect(await page.title()).toBe('download-probe')

    const commands = browserCommands(userDataDir)
    const main = commands.filter((entry) => !entry.command.includes('--type='))
    expect(main).toHaveLength(1)
    expect(main[0]?.command).toContain('--remote-debugging-pipe')
    expect(commands.filter((entry) => entry.command.includes('--remote-debugging-port'))).toEqual(
      [],
    )
    // A browser with a debugging port writes it into its profile.
    expect(existsSync(join(userDataDir, 'DevToolsActivePort'))).toBe(false)
    expect(listeningPorts(main[0]?.pid ?? 0)).toEqual([])

    // The daemon (this process) has one port more: the bridge to the browser's pipe.
    const ports = listeningPorts(process.pid)
    const bridge = ports.filter((port) => !before.includes(port))
    expect(bridge).toHaveLength(1)
    // What another user of this computer can try, on every port there is: ask the way a
    // debugging port is asked, and attach the way one is attached to.
    for (const port of ports) {
      for (const path of ['/json/version', '/json/list', '/json']) {
        const answer = await fetch(`http://127.0.0.1:${port}${path}`).then(
          (res) => res.text(),
          () => '',
        )
        expect(answer).not.toMatch(/webSocketDebuggerUrl|devtools/i)
      }
      for (const path of ['/', '/devtools/browser', '/devtools/page/1']) {
        expect(await upgrades(`ws://127.0.0.1:${port}${path}`)).toBe(false)
      }
    }
    const refused = await fetch(`http://127.0.0.1:${bridge[0]}/json/version`)
    expect([refused.status, await refused.text()]).toEqual([404, ''])
    // The browser is still the daemon's to drive.
    expect(await page.evaluate('1 + 1')).toBe(2)

    await closed(browser, 'no-port')
    expect(listeningPorts(process.pid)).not.toContain(bridge[0])
  })

  test('a browser that hangs once nothing can drive it is closed all the same', {
    timeout: 60_000,
  }, async () => {
    const browser = await launch('hung', false)
    const userDataDir = join(scratch, 'hung', 'user-data')
    const main = browserCommands(userDataDir).find((entry) => !entry.command.includes('--type='))
    if (!main) throw new Error('the browser process was not found')
    // Stopped, it cannot quit by itself when its pipe ends.
    process.kill(main.pid, 'SIGSTOP')
    // Playwright lets go of the bridge, as it does when the connection is lost.
    void browser.context.browser()?.close()
    await vi.waitFor(() => expect(browser.running).toBe(false), { timeout: 20_000, interval: 200 })
    await vi.waitFor(() => expect(browserProcesses(userDataDir)).toEqual([]), { timeout: 8_000 })
  })

  // An Agent's own turns and each of its helpers work in tabs of their own, and one tab at most
  // is in front: the others must not be slowed for it.
  test('a tab that is not in front keeps the pace of its timers', { timeout: 60_000 }, async () => {
    const browser = await launch('not-in-front', false)
    const behind = await pageOf(browser.context)
    const inFront = await browser.context.newPage()
    await inFront.bringToFront()
    // How often a timer of 50 ms runs in three seconds.
    const count = `new Promise((resolve) => {
      let ticks = 0
      const started = performance.now()
      const timer = setInterval(() => {
        ticks++
        if (performance.now() - started < 3000) return
        clearInterval(timer)
        resolve(ticks)
      }, 50)
    })`
    const [ticksBehind, ticksInFront] = (await Promise.all([
      behind.evaluate(count),
      inFront.evaluate(count),
    ])) as [number, number]
    // Slowed, the tab behind ran its timer less than half as often (26 times against 60).
    expect(ticksBehind).toBeGreaterThan(ticksInFront * 0.8)
    await closed(browser, 'not-in-front')
  })
})
