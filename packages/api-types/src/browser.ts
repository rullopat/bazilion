// Wire shape of an agent's managed browser status (GET /api/agents/:id/browser).

/**
 * `GET /api/config/chrome-extension`: Bazilion's extension for Chrome, through which Agents work
 * in the owner's Chrome. The owner adds it once from `folder` with Load unpacked.
 */
export interface ChromeExtensionStatus {
  /** The folder in the home that Chrome loads it from. */
  folder: string
  /** A Chrome with the extension is connected to this Bazilion now. */
  connected: boolean
  /** The connected browser: "Chrome 158". */
  browser?: string
  /** An extension from another release of Bazilion was turned away: reload it in Chrome. */
  otherRelease?: boolean
}

/** `attached`: BAZILION_BROWSER=chrome, the Agent works in a browser that is already running. */
export type BrowserMode = 'headed' | 'headless' | 'attached'

export interface BrowserStatus {
  agentId: string
  /** BAZILION_BROWSER_ENABLED: whether agents get the `browser_*` tools. */
  enabled: boolean
  /** A browser is running for this agent right now. */
  running: boolean
  /** The agent's browser profile (cookies, logins) exists on disk. */
  profilePresent: boolean
  /** The browser that is (or would be) used, when one is found. */
  browser?: { name: string; mode: BrowserMode }
  /** Why the browser cannot run: none found (or still downloading), or the last start failed. */
  error?: string
}
