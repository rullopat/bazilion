// Bazilion's extension for Chrome (chrome-extension/background.js), run in Node with a stand-in
// Chrome and WebSocket, so that the order in which messages arrive is the test's to choose: a
// real Chrome checks a proof faster than anything can be sent in between. The live tests are in
// browser-extension.test.ts.

import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { expect, test, vi } from 'vitest'
import { EXTENSION_PROTOCOL, extensionProof } from '../../src/lib/browser/extension-link.ts'

const SOURCE = readFileSync(
  new URL('../../src/lib/browser/chrome-extension/background.js', import.meta.url),
  'utf8',
)
  // A module worker in Chrome; a script here.
  .replace(/^export \{\}\s*$/m, '')

class FakeSocket {
  static OPEN = 1
  readyState = 0
  sent: Array<Record<string, unknown>> = []
  closedWith: number | undefined
  onopen: (() => void) | null = null
  onmessage: ((event: { data: string }) => void) | null = null
  onclose: ((event: { code: number }) => void) | null = null
  constructor(readonly url: string) {}
  open() {
    this.readyState = 1
    this.onopen?.()
  }
  deliver(message: object) {
    this.onmessage?.({ data: JSON.stringify(message) })
  }
  send(data: string) {
    this.sent.push(JSON.parse(data))
  }
  close(code = 1000) {
    if (this.readyState === 3) return
    this.readyState = 3
    this.closedWith = code
    this.onclose?.({ code })
  }
}

function event<Listener>() {
  const listeners: Listener[] = []
  return { listeners, addListener: (listener: Listener) => listeners.push(listener) }
}

/** A tab Chrome's debugger is attached to, as `chrome.debugger.getTargets` lists it. */
interface DebuggerTarget {
  tabId?: number
  type: string
  attached: boolean
  extensionId?: string
}

/**
 * Load the extension into a fresh stand-in Chrome; it connects at once. `targets`: what Chrome's
 * debugger is attached to as the extension's worker starts.
 */
async function start({ targets = [] }: { targets?: DebuggerTarget[] } = {}) {
  // This one's own: an extension of an earlier test goes on trying to connect again.
  const sockets: FakeSocket[] = []
  class Socket extends FakeSocket {
    constructor(url: string) {
      super(url)
      sockets.push(this)
    }
  }
  const key = randomBytes(32).toString('base64url')
  let nextTab = 100
  let attach: () => Promise<void> = async () => {}
  /** Chrome's tab groups and which group each tab is in. */
  const groups: Array<{ id: number; title?: string; color?: string; windowId: number }> = []
  const groupOf = new Map<number, number>()
  const chrome = {
    alarms: { create: async () => {}, onAlarm: event() },
    debugger: {
      attach: vi.fn(() => attach()),
      detach: vi.fn(async () => {}),
      getTargets: async () => targets,
      sendCommand: vi.fn(async (_target: unknown, method: string) =>
        method === 'Target.getTargetInfo' ? { targetInfo: { targetId: 'T', type: 'page' } } : {},
      ),
      onEvent: event(),
      onDetach: event(),
    },
    downloads: {
      cancel: vi.fn(async () => {}),
      erase: async () => [],
      removeFile: vi.fn(async () => {}),
      search: async () => [],
      onCreated: event(),
    },
    runtime: { id: 'self', getURL: (path: string) => path, onStartup: event() },
    tabGroups: {
      query: async () => groups.map((group) => ({ ...group })),
      update: vi.fn(async (id: number, properties: { title?: string; color?: string }) =>
        Object.assign(groups.find((group) => group.id === id) ?? {}, properties),
      ),
    },
    tabs: {
      create: vi.fn(async () => ({ id: nextTab++, windowId: 1, groupId: -1 })),
      get: async (tabId: number) => ({ id: tabId, windowId: 1, groupId: groupOf.get(tabId) ?? -1 }),
      group: vi.fn(async ({ tabIds, groupId }: { tabIds: number[]; groupId?: number }) => {
        const id = groupId ?? groups.push({ id: 10 + groups.length, windowId: 1 }) + 9
        for (const tabId of tabIds) groupOf.set(tabId, id)
        return id
      }),
      move: vi.fn(async () => {}),
      remove: vi.fn(async (_tabId: number) => {}),
      update: async () => undefined,
      onRemoved: event(),
    },
    webNavigation: { onCreatedNavigationTarget: event() },
    windows: {
      create: async () => ({ tabs: [] }),
      getLastFocused: async () => ({ id: 1 }),
      update: async () => {},
    },
  }
  runInNewContext(SOURCE, {
    chrome,
    WebSocket: Socket,
    fetch: async () => ({ json: async () => ({ host: '127.0.0.1', port: 1, key }) }),
    navigator: { userAgent: 'Chrome/158.0.0.0' },
    crypto: globalThis.crypto,
    TextEncoder,
    btoa,
    atob,
    setTimeout,
    clearTimeout,
    Date,
    Math,
    console,
  })
  await vi.waitFor(() => expect(sockets).toHaveLength(1))
  const socket = sockets[0] as FakeSocket
  socket.open()
  const hello = socket.sent[0] as { type: string; nonce: string; protocol: number }
  expect(hello).toMatchObject({ type: 'hello', protocol: EXTENSION_PROTOCOL })
  return {
    chrome,
    groups,
    groupOf,
    socket,
    hello,
    key,
    holdAttach(until: Promise<void>) {
      attach = () => until
    },
    /** The daemon's side of the handshake, done right. */
    async prove() {
      const nonce = randomBytes(32).toString('base64url')
      socket.deliver({
        type: 'challenge',
        nonce,
        proof: extensionProof(key, 'daemon', hello.nonce, nonce),
      })
      await vi.waitFor(() => expect(socket.sent.at(-1)?.type).toBe('proof'))
      expect(socket.sent.at(-1)?.proof).toBe(extensionProof(key, 'extension', hello.nonce, nonce))
      socket.deliver({ type: 'ready' })
    },
  }
}

const answers = (socket: FakeSocket) => socket.sent.filter((message) => 'id' in message)

test('nothing sent along with a wrong proof is obeyed, however fast it comes', async () => {
  const { chrome, socket } = await start()
  // All in one go, as a stand-in on Bazilion's port would: before the proof can be checked.
  socket.deliver({ type: 'challenge', nonce: randomBytes(32).toString('base64url'), proof: 'x' })
  socket.deliver({ type: 'ready' })
  socket.deliver({ id: 1, method: 'tab.focus', params: { tabId: -1 } })
  socket.deliver({ id: 2, method: 'tab.open', params: {} })
  await vi.waitFor(() => expect(socket.closedWith).toBe(4401))
  expect(answers(socket)).toEqual([])
  expect(socket.sent.map((message) => message.type)).toEqual(['hello'])
  expect(chrome.tabs.create).not.toHaveBeenCalled()
})

test('a Bazilion that proves itself is obeyed, and only in the tabs opened for it', async () => {
  const { chrome, socket, prove } = await start()
  await prove()
  socket.deliver({ id: 1, method: 'tab.open', params: {} })
  await vi.waitFor(() => expect(answers(socket)).toHaveLength(1))
  expect(answers(socket)[0]).toEqual({
    id: 1,
    result: { tabId: 100, targetInfo: expect.any(Object) },
  })
  expect(chrome.debugger.attach).toHaveBeenCalledWith({ tabId: 100 }, '1.3')

  socket.deliver({ id: 2, method: 'cdp', params: { tabId: 100, method: 'Page.reload' } })
  socket.deliver({ id: 3, method: 'cdp', params: { tabId: 7, method: 'Runtime.evaluate' } })
  await vi.waitFor(() => expect(answers(socket)).toHaveLength(3))
  // Answered as each is done, not in order.
  const answer = (id: number) => answers(socket).find((message) => message.id === id)
  expect(answer(2)).toEqual({ id: 2, result: {} })
  expect(answer(3)).toEqual({ id: 3, error: 'not a tab of Bazilion' })
  expect(chrome.debugger.sendCommand).not.toHaveBeenCalledWith(
    { tabId: 7 },
    expect.anything(),
    expect.anything(),
  )
})

test('a tab being opened when Bazilion goes away is closed, not kept', async () => {
  const { chrome, socket, prove, holdAttach } = await start()
  await prove()
  let attached: () => void = () => {}
  holdAttach(new Promise<void>((resolve) => (attached = resolve)))
  socket.deliver({ id: 1, method: 'tab.open', params: {} })
  await vi.waitFor(() => expect(chrome.debugger.attach).toHaveBeenCalled())
  socket.close(1006)
  attached()
  await vi.waitFor(() => expect(chrome.tabs.remove).toHaveBeenCalledWith(100))
  expect(answers(socket)).toEqual([])
})

test("an Agent's tab goes into its group, made once, and a tab it opens joins it", async () => {
  const { chrome, groups, groupOf, socket, prove } = await start()
  await prove()
  socket.deliver({ id: 1, method: 'tab.open', params: {} })
  socket.deliver({ id: 2, method: 'tab.open', params: {} })
  await vi.waitFor(() => expect(answers(socket)).toHaveLength(2))
  const group = { title: 'Bazilion · Paperboat', color: 'green' }
  socket.deliver({ id: 3, method: 'tab.group', params: { tabId: 100, ...group } })
  await vi.waitFor(() => expect(answers(socket)).toHaveLength(3))
  socket.deliver({ id: 4, method: 'tab.group', params: { tabId: 101, ...group } })
  await vi.waitFor(() => expect(answers(socket)).toHaveLength(4))
  expect(groups).toEqual([{ id: 10, windowId: 1, ...group }])
  expect(groupOf.get(100)).toBe(10)
  expect(groupOf.get(101)).toBe(10)

  // A link to a new tab in the first one: Bazilion's, and in the same group.
  for (const listener of chrome.webNavigation.onCreatedNavigationTarget.listeners as Array<
    (details: { sourceTabId: number; tabId: number; url: string }) => void
  >) {
    listener({ sourceTabId: 100, tabId: 555, url: 'https://example.com/' })
  }
  await vi.waitFor(() => expect(groupOf.get(555)).toBe(10))
  expect(socket.sent.find((message) => message.method === 'tab.opened')).toMatchObject({
    params: { tabId: 555, openerTabId: 100 },
  })
  // A tab the owner opens is nobody's business: not attached, not grouped.
  for (const listener of chrome.webNavigation.onCreatedNavigationTarget.listeners as Array<
    (details: { sourceTabId: number; tabId: number; url: string }) => void
  >) {
    listener({ sourceTabId: 42, tabId: 777, url: 'https://example.com/' })
  }
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(chrome.debugger.attach).not.toHaveBeenCalledWith({ tabId: 777 }, '1.3')
  expect(groupOf.has(777)).toBe(false)
  socket.deliver({ id: 5, method: 'tab.group', params: { tabId: 42, ...group } })
  await vi.waitFor(() => expect(answers(socket)).toHaveLength(5))
  expect(answers(socket).at(-1)).toEqual({ id: 5, error: 'not a tab of Bazilion' })
})

type DetachListener = (source: { tabId?: number }, reason: string) => void

test('when Bazilion goes away, the tabs it held close, but for one the owner took', async () => {
  const { chrome, socket, prove } = await start()
  await prove()
  for (const id of [1, 2, 3]) socket.deliver({ id, method: 'tab.open', params: {} })
  await vi.waitFor(() => expect(answers(socket)).toHaveLength(3))
  // The owner presses Cancel on Chrome's debugging bar while 102 is the one they look at: Chrome
  // lets go of it, and it is theirs.
  for (const listener of chrome.debugger.onDetach.listeners as DetachListener[]) {
    listener({ tabId: 102 }, 'canceled_by_user')
  }
  socket.close(1006)
  await vi.waitFor(() => expect(chrome.tabs.remove).toHaveBeenCalledTimes(2))
  expect(chrome.tabs.remove).toHaveBeenCalledWith(100)
  expect(chrome.tabs.remove).toHaveBeenCalledWith(101)
  expect(chrome.tabs.remove).not.toHaveBeenCalledWith(102)
})

test('a Bazilion done with its tabs has them closed, each on its own', async () => {
  const { chrome, socket, prove } = await start()
  await prove()
  for (const id of [1, 2]) socket.deliver({ id, method: 'tab.open', params: {} })
  await vi.waitFor(() => expect(answers(socket)).toHaveLength(2))
  // One of them the owner closed meanwhile: Chrome refuses to close it again, and the other
  // closes all the same.
  chrome.tabs.remove.mockImplementation(async (tabId: number) => {
    if (tabId === 100) throw new Error(`No tab with id: ${tabId}.`)
  })
  socket.deliver({ id: 3, method: 'release', params: {} })
  await vi.waitFor(() => expect(answers(socket)).toHaveLength(3))
  expect(answers(socket).at(-1)).toEqual({ id: 3, result: {} })
  expect(chrome.tabs.remove).toHaveBeenCalledWith(100)
  expect(chrome.tabs.remove).toHaveBeenCalledWith(101)
  // They are no longer Bazilion's: nothing more is done in them.
  socket.deliver({ id: 4, method: 'cdp', params: { tabId: 101, method: 'Page.reload' } })
  await vi.waitFor(() => expect(answers(socket)).toHaveLength(4))
  expect(answers(socket).at(-1)).toEqual({ id: 4, error: 'not a tab of Bazilion' })
})

test('a worker Chrome started again closes the tabs it held before, and only those', async () => {
  const { chrome } = await start({
    targets: [
      { tabId: 50, type: 'page', attached: true, extensionId: 'self' },
      // Another extension's, a tab nobody debugs, and a worker: none of them its own.
      { tabId: 51, type: 'page', attached: true, extensionId: 'other' },
      { tabId: 52, type: 'page', attached: false },
      { type: 'service_worker', attached: true, extensionId: 'self' },
    ],
  })
  expect(chrome.tabs.remove.mock.calls).toEqual([[50]])
})
