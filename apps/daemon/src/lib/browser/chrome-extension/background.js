// @ts-check
// Bazilion's extension for Chrome. It lets the Agents of one Bazilion work in tabs of their own in
// this Chrome, through `chrome.debugger`: Chrome asks nothing per connection, so neither an update
// of Bazilion nor a restart of Chrome asks the owner to allow it again.
//
// Bazilion writes this folder into its home with `connection.json` beside it: its address and a
// key only that home holds. The extension connects to it on this computer, and each side proves it
// holds the key before anything else is said. It obeys nobody else, and drives only the tabs it
// opened for an Agent and the tabs those opened: the owner's own tabs are never attached, read or
// closed. When Bazilion goes away, the tabs it held close: nobody drives them any more, and no
// Bazilion gets them back. Those the owner takes with Cancel on Chrome's debugging bar stay theirs.

/** @typedef {import('../chrome-api.ts').ChromeApi} ChromeApi */
/** @typedef {import('../chrome-api.ts').DebuggeeTarget} DebuggeeTarget */

/** @type {ChromeApi} */
const chrome = /** @type {any} */ (globalThis).chrome

/** What this extension speaks; Bazilion refuses another (extension-link.ts). */
const PROTOCOL = 1
/** The first wait before Bazilion is tried again while this worker runs; it doubles to the next. */
const FIRST_RETRY_MS = 1_000
/** The longest wait between tries while this worker runs; the alarm below wakes it when it sleeps. */
const LAST_RETRY_MS = 15_000
/** How often Chrome wakes this worker to try again: the shortest period Chrome allows. */
const ALARM_MINUTES = 0.5
/** How long Bazilion has to prove itself once connected, as the daemon gives this side. */
const HANDSHAKE_MS = 10_000
/** Bazilion makes itself heard every 20 seconds: one that says nothing for three rounds is gone. */
const QUIET_MS = 60_000
/**
 * Chrome tells a tab's session and the downloads API of one download within moments of each
 * other: for so long the two are taken for the same download.
 */
const SAME_DOWNLOAD_MS = 5_000

/** The tabs of Bazilion: opened for an Agent, or opened from one of those. */
const own = new Set()
/** @type {WebSocket | undefined} */
let socket
/** The handshake is done: Bazilion proved it holds the key. */
let ready = false
/** Counts connections: what one asked for is not kept once it has ended. */
let generation = 0
let retryMs = FIRST_RETRY_MS
/** @type {ReturnType<typeof setTimeout> | undefined} */
let retry

/** @param {Uint8Array} bytes */
const base64url = (bytes) =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '')

/** @param {string} text */
function fromBase64url(text) {
  const binary = atob(text.replaceAll('-', '+').replaceAll('_', '/'))
  return Uint8Array.from(binary, (char) => char.charCodeAt(0))
}

const nonce = () => base64url(crypto.getRandomValues(new Uint8Array(32)))

/**
 * Proof that the sender holds the key, for this pair of nonces: one for each side, so that
 * neither can answer with what the other sent.
 * @param {string} key @param {'daemon' | 'extension'} side @param {string} ours @param {string} theirs
 */
async function proof(key, side, ours, theirs) {
  const hmac = await crypto.subtle.importKey(
    'raw',
    fromBase64url(key),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const text = `bazilion-chrome-extension\n${side}\n${ours}\n${theirs}`
  return base64url(
    new Uint8Array(await crypto.subtle.sign('HMAC', hmac, new TextEncoder().encode(text))),
  )
}

/** @param {string} a @param {string} b */
function sameText(a, b) {
  if (a.length !== b.length) return false
  let difference = 0
  for (let i = 0; i < a.length; i++) difference |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return difference === 0
}

/** @returns {Promise<{ host: string, port: number, key: string } | null>} */
async function readConnection() {
  try {
    // Read again at every try: Bazilion rewrites it when its port or key changes.
    const response = await fetch(chrome.runtime.getURL('connection.json'), { cache: 'no-store' })
    const value = /** @type {Record<string, unknown> | null} */ (await response.json())
    const host = value?.host
    const port = value?.port
    const key = value?.key
    if (typeof host !== 'string' || typeof port !== 'number' || typeof key !== 'string') return null
    return { host, port, key }
  } catch {
    return null
  }
}

/** @param {string} method @param {object} params */
function tell(method, params) {
  if (ready && socket?.readyState === WebSocket.OPEN)
    socket.send(JSON.stringify({ method, params }))
}

/** Close every tab Bazilion held: once it has gone, nobody works in them. */
async function closeAll() {
  const tabs = [...own]
  own.clear()
  // One at a time: Chrome refuses a list that names a tab closed meanwhile, the rest with it.
  await Promise.all(tabs.map((tabId) => chrome.tabs.remove(tabId).catch(() => {})))
}

/** @param {number} tabId */
async function attach(tabId) {
  await chrome.debugger.attach({ tabId }, '1.3')
  const { targetInfo } = /** @type {{ targetInfo: object }} */ (
    await chrome.debugger.sendCommand({ tabId }, 'Target.getTargetInfo')
  )
  return targetInfo
}

/** @param {unknown} tabId */
function ownTab(tabId) {
  if (typeof tabId !== 'number' || !own.has(tabId)) throw new Error('not a tab of Bazilion')
  return tabId
}

/** A tab for an Agent, in the background of the window last used; a window of its own if none. */
async function openTab() {
  const asked = generation
  const window = await chrome.windows.getLastFocused({ windowTypes: ['normal'] }).catch(() => null)
  const tab =
    window?.id === undefined
      ? (await chrome.windows.create({ focused: false, url: 'about:blank' })).tabs?.[0]
      : await chrome.tabs.create({ active: false, url: 'about:blank', windowId: window.id })
  if (tab?.id === undefined) throw new Error('Chrome opened no tab')
  own.add(tab.id)
  try {
    const targetInfo = await attach(tab.id)
    // Bazilion went away meanwhile: nobody is going to work in this tab.
    if (asked !== generation) throw new Error('Bazilion went away')
    return { tabId: tab.id, targetInfo }
  } catch (error) {
    own.delete(tab.id)
    await chrome.debugger.detach({ tabId: tab.id }).catch(() => {})
    await chrome.tabs.remove(tab.id).catch(() => {})
    throw error
  }
}

/**
 * Put an Agent's tab into the group named `title`: the one there is, moved to if it is in another
 * window, or a new one in the tab's window.
 * @param {number} tabId @param {string} title @param {string} color
 */
async function groupTab(tabId, title, color) {
  const tab = await chrome.tabs.get(tabId)
  const named = (await chrome.tabGroups.query({})).filter((group) => group.title === title)
  const there = named.find((group) => group.windowId === tab.windowId) ?? named[0]
  if (there) {
    if (there.windowId !== tab.windowId) {
      await chrome.tabs.move(tabId, { windowId: there.windowId, index: -1 })
    }
    await chrome.tabs.group({ groupId: there.id, tabIds: [tabId] })
    return
  }
  const groupId = await chrome.tabs.group({ tabIds: [tabId] })
  await chrome.tabGroups.update(groupId, { title, color })
}

/** @param {string} method @param {Record<string, unknown>} params */
async function handle(method, params) {
  switch (method) {
    case 'tab.open':
      return openTab()
    case 'tab.close':
      await chrome.tabs.remove(ownTab(params.tabId))
      return {}
    case 'tab.group':
      await groupTab(ownTab(params.tabId), String(params.title), String(params.color))
      return {}
    case 'tab.focus': {
      const tab = await chrome.tabs.update(ownTab(params.tabId), { active: true })
      if (tab) await chrome.windows.update(tab.windowId, { focused: true })
      return {}
    }
    case 'cdp': {
      /** @type {DebuggeeTarget} */
      const target = { tabId: ownTab(params.tabId) }
      if (typeof params.sessionId === 'string') target.sessionId = params.sessionId
      const command = typeof params.method === 'string' ? params.method : ''
      const commandParams = /** @type {object | undefined} */ (params.params)
      return (await chrome.debugger.sendCommand(target, command, commandParams)) ?? {}
    }
    // Bazilion is done with its tabs (Playwright left: it is stopping).
    case 'release':
      await closeAll()
      return {}
    default:
      throw new Error(`unknown command ${method}`)
  }
}

function scheduleRetry(ms = retryMs) {
  clearTimeout(retry)
  retry = setTimeout(connect, ms)
  retryMs = Math.min(retryMs * 2, LAST_RETRY_MS)
}

async function connect() {
  if (socket) return
  const connection = await readConnection()
  if (!connection) return scheduleRetry()
  if (socket) return
  generation++
  const { key } = connection
  const ours = nonce()
  /** @type {string | undefined} */
  let theirs
  /** Bazilion's proof checked out. */
  let proved = false
  const host = connection.host.includes(':') ? `[${connection.host}]` : connection.host
  const ws = new WebSocket(`ws://${host}:${connection.port}/chrome-extension`)
  socket = ws
  const handshakeTimer = setTimeout(() => ws.close(4408, 'no handshake'), HANDSHAKE_MS)
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let quiet
  const heard = () => {
    clearTimeout(quiet)
    quiet = setTimeout(() => ws.close(4408, 'Bazilion went quiet'), QUIET_MS)
  }
  heard()

  /** @param {MessageEvent} event */
  const parse = (event) => {
    try {
      return /** @type {Record<string, unknown>} */ (JSON.parse(String(event.data)))
    } catch {
      return null
    }
  }

  /** A message before the handshake is done. @param {MessageEvent} event */
  async function greet(event) {
    if (socket !== ws) return
    const message = parse(event)
    if (!message) return ws.close(4400, 'not JSON')
    if (message.type === 'challenge' && typeof message.nonce === 'string' && !theirs) {
      theirs = message.nonce
      const expected = await proof(key, 'daemon', ours, theirs)
      if (socket !== ws) return
      if (typeof message.proof !== 'string' || !sameText(message.proof, expected)) {
        // Not the Bazilion that wrote this folder: nothing is said to it.
        return ws.close(4401, 'wrong proof')
      }
      proved = true
      ws.send(
        JSON.stringify({
          type: 'proof',
          proof: await proof(key, 'extension', ours, theirs),
        }),
      )
      return
    }
    if (message.type === 'ready' && proved) {
      ready = true
      clearTimeout(handshakeTimer)
      retryMs = FIRST_RETRY_MS
      return
    }
    ws.close(4400, 'out of order')
  }

  /** A command, once Bazilion has proved itself. @param {MessageEvent} event */
  async function obey(event) {
    const message = parse(event)
    if (!message) return
    if (message.method === 'ping') return ws.send(JSON.stringify({ method: 'pong' }))
    const { id, method } = message
    if (typeof id !== 'number' || typeof method !== 'string') return
    try {
      const params = /** @type {Record<string, unknown>} */ (message.params ?? {})
      const result = await handle(method, params)
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ id, result }))
    } catch (error) {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(
          JSON.stringify({ id, error: error instanceof Error ? error.message : String(error) }),
        )
      }
    }
  }

  // Until Bazilion has proved itself, one message at a time: whatever comes after its challenge
  // waits until the proof is checked, and is obeyed only once it held.
  let handshake = Promise.resolve()
  ws.onmessage = (event) => {
    heard()
    if (ready) return void obey(event)
    handshake = handshake.then(() => (ready ? void obey(event) : greet(event)))
  }
  ws.onopen = () => {
    ws.send(
      JSON.stringify({
        type: 'hello',
        protocol: PROTOCOL,
        nonce: ours,
        agent: navigator.userAgent,
      }),
    )
  }
  ws.onclose = (event) => {
    clearTimeout(handshakeTimer)
    clearTimeout(quiet)
    if (socket !== ws) return
    socket = undefined
    ready = false
    generation++
    void closeAll()
    // Another Chrome is connected, or the key did not match: the alarm tries again.
    if (event.code === 4409 || event.code === 4401 || event.code === 4426) return
    scheduleRetry()
  }
}

chrome.debugger.onEvent.addListener((source, method, params) => {
  if (source.tabId === undefined || !own.has(source.tabId)) return
  if (method === 'Page.downloadWillBegin')
    refuseDownload(/** @type {{ url: string }} */ (params).url)
  tell('cdp.event', { tabId: source.tabId, sessionId: source.sessionId, method, params })
})

chrome.debugger.onDetach.addListener((source, reason) => {
  if (source.tabId === undefined || !own.delete(source.tabId)) return
  tell('tab.detached', { tabId: source.tabId, reason })
})

chrome.tabs.onRemoved.addListener((tabId) => {
  if (own.delete(tabId)) tell('tab.closed', { tabId })
})

// A tab that one of Bazilion's opened (a link to a new tab, window.open) is Bazilion's too.
chrome.webNavigation.onCreatedNavigationTarget.addListener(async ({ sourceTabId, tabId }) => {
  if (!ready || !own.has(sourceTabId)) return
  const asked = generation
  own.add(tabId)
  try {
    const targetInfo = await attach(tabId)
    if (asked !== generation) throw new Error('Bazilion went away')
    tell('tab.opened', { tabId, openerTabId: sourceTabId, targetInfo })
    // In the group of the tab that opened it; a pop-up window has none.
    const opener = await chrome.tabs.get(sourceTabId).catch(() => null)
    if (opener && opener.groupId >= 0) {
      await chrome.tabs.group({ groupId: opener.groupId, tabIds: [tabId] }).catch(() => {})
    }
  } catch {
    own.delete(tabId)
    await chrome.debugger.detach({ tabId }).catch(() => {})
  }
})

// Downloads an Agent's tab starts are refused: cancelled, and removed if they finished first. A
// tab's debugger session cannot change where downloads go, and Chrome's downloads API does not say
// which tab started one, so the extension matches the tab's own report of each to the download
// of that address that Chrome started within moments of it, whichever of the two comes first.
/** @type {Array<{ url: string, at: number }>} What Agents' tabs reported, not matched yet. */
const reported = []
/** @type {Array<{ id: number, urls: string[], at: number }>} What Chrome started, not matched yet. */
const started = []

function forgetOld() {
  const since = Date.now() - SAME_DOWNLOAD_MS
  for (const list of [reported, started]) {
    while (list.length > 0 && (list[0]?.at ?? since) < since) list.shift()
  }
}

/** @param {number} id */
async function refuse(id) {
  await chrome.downloads.cancel(id).catch(() => {})
  const [item] = await chrome.downloads.search({ id }).catch(() => [])
  if (item?.state === 'complete') await chrome.downloads.removeFile(id).catch(() => {})
  await chrome.downloads.erase({ id }).catch(() => {})
}

/** An Agent's tab reports a download of `url`. @param {string} url */
function refuseDownload(url) {
  forgetOld()
  // The newest of that address: Chrome started it moments ago, if it has.
  for (let i = started.length - 1; i >= 0; i--) {
    const download = started[i]
    if (download?.urls.includes(url)) {
      started.splice(i, 1)
      return void refuse(download.id)
    }
  }
  reported.push({ url, at: Date.now() })
}

chrome.downloads.onCreated.addListener((item) => {
  forgetOld()
  const index = reported.findIndex(({ url }) => url === item.url || url === item.finalUrl)
  if (index !== -1) {
    reported.splice(index, 1)
    return void refuse(item.id)
  }
  started.push({ id: item.id, urls: [item.url, item.finalUrl], at: Date.now() })
})

// A worker Chrome stopped and started again knows none of the tabs it held, and its connection
// to Bazilion ended with it: those tabs close, as at any other end of it.
async function closeLeftovers() {
  const targets = await chrome.debugger.getTargets().catch(() => [])
  await Promise.all(
    targets
      .filter((target) => target.attached && target.extensionId === chrome.runtime.id)
      .map((target) =>
        target.tabId === undefined ? undefined : chrome.tabs.remove(target.tabId).catch(() => {}),
      ),
  )
}

chrome.alarms.onAlarm.addListener(() => void connect())
chrome.runtime.onStartup.addListener(() => void connect())
void chrome.alarms.create('connect', { periodInMinutes: ALARM_MINUTES })
void closeLeftovers().then(connect)

export {}
