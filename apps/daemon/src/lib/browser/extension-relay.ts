// A browser for Playwright made of the tabs Bazilion's extension holds in the owner's Chrome
// (extension-link.ts). Playwright connects over the DevTools protocol to a WebSocket that this
// module serves on loopback, on a path that is a secret of this process, as cdp-bridge.ts does.
// What Playwright asks of the browser itself (a new tab, the tabs there are, a session of its
// own) is answered here with the extension's tabs; what it asks of a tab goes to that tab's
// `chrome.debugger` session. A tab has one such session, so a second one Playwright opens on it
// shares that session and hears its events too. Playwright never sees the owner's tabs, because
// the extension holds none of them. One client at a time: when it leaves, the extension lets go
// of the tabs, which stay open as the owner's.

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage } from 'node:http'
import type { AddressInfo, Socket } from 'node:net'
import type { Duplex } from 'node:stream'
import type { Page } from 'playwright'
import { type RawData, type WebSocket, WebSocketServer } from 'ws'
import type { ExtensionEvent, ExtensionLink } from './extension-link.ts'
import type { TabGroup } from './tab-groups.ts'

interface TargetInfo {
  targetId: string
  type: string
  url: string
  title: string
  [key: string]: unknown
}

interface Tab {
  tabId: number
  /** The session Playwright knows the tab by. */
  sessionId: string
  targetInfo: TargetInfo
  /** Sessions of frames and workers in the tab, which Chrome names. */
  children: Set<string>
  /** Further sessions Playwright opened on the tab: they share its one session. */
  aliases: Set<string>
}

interface Command {
  id: number
  sessionId?: string
  method: string
  params?: Record<string, unknown>
}

export interface ExtensionRelay {
  /** Where Playwright connects. It carries the secret: never log it or put it in an error. */
  readonly endpoint: string
  /** Put the tab of `page` into `group` (tab-groups.ts). */
  group(page: Page, group: TabGroup): Promise<void>
  close(): Promise<void>
}

const BROWSER_TARGET: TargetInfo = {
  targetId: 'browser',
  type: 'browser',
  title: '',
  url: '',
  attached: true,
  canAccessOpener: false,
}

const digest = (value: string) => createHash('sha256').update(value).digest()

/** Serve the browser of `link` to one Playwright client at a time, until the link ends. */
export async function startExtensionRelay(link: ExtensionLink): Promise<ExtensionRelay> {
  const path = `/${randomBytes(32).toString('hex')}`
  const pathDigest = digest(path)
  const namesSecret = (url: string | undefined) => timingSafeEqual(digest(url ?? ''), pathDigest)
  const sockets = new Set<Socket>()
  let client: WebSocket | null = null
  /** The tabs of the client there is, by Chrome's tab id. */
  let tabsOfClient: Map<number, Tab> | null = null
  let closing: Promise<void> | undefined

  const server = createServer((_req, res) => {
    res.writeHead(404, { connection: 'close', 'content-length': '0' }).end()
  })
  const upgrades = new WebSocketServer({ noServer: true, maxPayload: 0, perMessageDeflate: false })
  server.on('connection', (socket: Socket) => {
    sockets.add(socket)
    socket.on('error', () => {})
    socket.once('close', () => sockets.delete(socket))
  })
  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const refuse = (status: string) =>
      socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`, () =>
        socket.destroy(),
      )
    if (!namesSecret(req.url)) return refuse('404 Not Found')
    if (req.headers.origin !== undefined) return refuse('403 Forbidden')
    if (closing) return refuse('503 Service Unavailable')
    if (client) return refuse('409 Conflict')
    upgrades.handleUpgrade(req, socket, head, (ws) => {
      client = ws
      tabsOfClient = serve(ws, link)
      ws.once('close', () => {
        if (client !== ws) return
        client = null
        tabsOfClient = null
      })
    })
  })
  const port = await new Promise<number>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      server.on('error', () => {})
      server.unref()
      resolve((server.address() as AddressInfo).port)
    })
  })

  const close = (): Promise<void> =>
    (closing ??= (async () => {
      for (const socket of sockets) socket.destroy()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    })())
  // The extension went away: so did every tab Playwright knew.
  void link.closed.then(close)

  async function group(page: Page, into: TabGroup): Promise<void> {
    const cdp = await page.context().newCDPSession(page)
    try {
      const { targetInfo } = await cdp.send('Target.getTargetInfo')
      const tab = [...(tabsOfClient?.values() ?? [])].find(
        (known) => known.targetInfo.targetId === targetInfo.targetId,
      )
      if (tab) await link.call('tab.group', { tabId: tab.tabId, ...into })
    } finally {
      await cdp.detach().catch(() => {})
    }
  }
  return { endpoint: `ws://127.0.0.1:${port}${path}`, group, close }
}

/** One Playwright client, for as long as it stays. Returns its tabs. */
function serve(ws: WebSocket, link: ExtensionLink): Map<number, Tab> {
  const tabs = new Map<number, Tab>()
  const browserSessions = new Set<string>()
  let next = 1
  const send = (message: object) => {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(message))
  }

  const tabBySession = (sessionId: string) =>
    [...tabs.values()].find((tab) => tab.sessionId === sessionId || tab.aliases.has(sessionId))
  const tabByChild = (sessionId: string) =>
    [...tabs.values()].find((tab) => tab.children.has(sessionId))
  const tabByTarget = (targetId: unknown) =>
    [...tabs.values()].find((tab) => tab.targetInfo.targetId === targetId)

  function add(tabId: number, targetInfo: TargetInfo): Tab {
    const tab: Tab = {
      tabId,
      sessionId: `tab-${next++}`,
      targetInfo,
      children: new Set(),
      aliases: new Set(),
    }
    tabs.set(tabId, tab)
    send({
      method: 'Target.attachedToTarget',
      params: {
        sessionId: tab.sessionId,
        targetInfo: { ...targetInfo, attached: true },
        waitingForDebugger: false,
      },
    })
    return tab
  }

  function remove(tabId: number): void {
    const tab = tabs.get(tabId)
    if (!tab) return
    tabs.delete(tabId)
    for (const sessionId of [...tab.aliases, tab.sessionId]) {
      send({
        method: 'Target.detachedFromTarget',
        params: { sessionId, targetId: tab.targetInfo.targetId },
      })
    }
  }

  const stop = link.onEvent(({ method, params }: ExtensionEvent) => {
    const tabId = params.tabId
    if (typeof tabId !== 'number') return
    if (method === 'tab.opened') {
      add(tabId, params.targetInfo as TargetInfo)
      return
    }
    if (method === 'tab.closed' || method === 'tab.detached') return remove(tabId)
    if (method !== 'cdp.event') return
    const tab = tabs.get(tabId)
    if (!tab) return
    const event = typeof params.method === 'string' ? params.method : ''
    const eventParams = (params.params ?? {}) as Record<string, unknown>
    if (typeof eventParams.sessionId === 'string') {
      if (event === 'Target.attachedToTarget') tab.children.add(eventParams.sessionId)
      if (event === 'Target.detachedFromTarget') tab.children.delete(eventParams.sessionId)
    }
    if (event === 'Target.targetInfoChanged') {
      const info = eventParams.targetInfo as TargetInfo | undefined
      if (info?.targetId === tab.targetInfo.targetId) tab.targetInfo = info
    }
    const child = typeof params.sessionId === 'string' ? params.sessionId : undefined
    send({ sessionId: child ?? tab.sessionId, method: event, params: eventParams })
    if (!child) {
      for (const alias of tab.aliases)
        send({ sessionId: alias, method: event, params: eventParams })
    }
  })

  /** A command to the browser itself, or to a session Playwright opened on it. */
  async function browserCommand(method: string, params: Record<string, unknown>) {
    switch (method) {
      case 'Browser.getVersion':
        return {
          protocolVersion: '1.3',
          product: link.browser.replace(' ', '/'),
          revision: '',
          userAgent: link.userAgent,
          jsVersion: '',
        }
      // Agents' downloads are refused by the extension itself, and the owner's are theirs.
      case 'Browser.setDownloadBehavior':
      case 'Target.setAutoAttach':
      case 'Target.setDiscoverTargets':
        return {}
      case 'Target.getBrowserContexts':
        return { browserContextIds: [] }
      case 'Target.getTargetInfo':
        return {
          targetInfo: params.targetId ? tabByTarget(params.targetId)?.targetInfo : BROWSER_TARGET,
        }
      case 'Target.getTargets':
        return { targetInfos: [...tabs.values()].map((tab) => tab.targetInfo) }
      case 'Target.attachToBrowserTarget': {
        const sessionId = `browser-${next++}`
        browserSessions.add(sessionId)
        return { sessionId }
      }
      case 'Target.createTarget': {
        const opened = await link.call<{ tabId: number; targetInfo: TargetInfo }>('tab.open')
        return { targetId: add(opened.tabId, opened.targetInfo).targetInfo.targetId }
      }
      case 'Target.closeTarget': {
        const tab = tabByTarget(params.targetId)
        if (tab) await link.call('tab.close', { tabId: tab.tabId })
        return { success: Boolean(tab) }
      }
      case 'Target.activateTarget': {
        const tab = tabByTarget(params.targetId)
        if (tab) await link.call('tab.focus', { tabId: tab.tabId })
        return {}
      }
      case 'Target.attachToTarget': {
        const tab = tabByTarget(params.targetId)
        if (!tab) throw new Error('No such tab of Bazilion')
        const sessionId = `tab-${next++}`
        tab.aliases.add(sessionId)
        return { sessionId }
      }
      case 'Target.detachFromTarget': {
        const sessionId = params.sessionId
        for (const tab of tabs.values())
          if (typeof sessionId === 'string') tab.aliases.delete(sessionId)
        if (typeof sessionId === 'string') browserSessions.delete(sessionId)
        return {}
      }
      default:
        throw new Error(`${method} is not available in your Chrome through Bazilion's extension`)
    }
  }

  async function handle(command: Command): Promise<unknown> {
    const params = command.params ?? {}
    const sessionId = command.sessionId
    if (!sessionId || browserSessions.has(sessionId)) return browserCommand(command.method, params)
    if (command.method === 'Browser.getVersion') return browserCommand(command.method, params)
    const tab = tabBySession(sessionId)
    if (tab) {
      return link.call('cdp', { tabId: tab.tabId, method: command.method, params })
    }
    const parent = tabByChild(sessionId)
    if (parent) {
      return link.call('cdp', { tabId: parent.tabId, sessionId, method: command.method, params })
    }
    throw new Error(`No session ${sessionId}`)
  }

  ws.on('error', () => {})
  ws.on('message', (data: RawData) => {
    let command: Command
    try {
      command = JSON.parse(data.toString()) as Command
    } catch {
      return
    }
    if (typeof command.id !== 'number' || typeof command.method !== 'string') return
    handle(command).then(
      (result) => send({ id: command.id, sessionId: command.sessionId, result: result ?? {} }),
      (error: unknown) =>
        send({
          id: command.id,
          sessionId: command.sessionId,
          error: { code: -32000, message: error instanceof Error ? error.message : String(error) },
        }),
    )
  })
  ws.once('close', () => {
    stop()
    // Nobody drives the tabs any more, those still being opened included: the extension lets go
    // of them, and they stay open.
    void link.call('release').catch(() => {})
  })
  return tabs
}
