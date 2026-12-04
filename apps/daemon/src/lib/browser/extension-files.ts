// Bazilion's extension for Chrome, written into the home (`chrome-extension/`), where the owner
// adds it once with Load unpacked (docs/browser-research.md). Each start writes it again when its
// files changed, with `connection.json` beside them: the daemon's address and a key that only this
// home holds, kept with the secrets. The extension reads that file at every try, so a new port or
// a restored home needs nothing from the owner; Chrome takes new code at its next start.

import { randomBytes } from 'node:crypto'
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { type BazilionDb, openConfig, openSecrets } from '../../core/index.ts'
import { CHROME_EXTENSION_CONNECTED_KEY } from '../../core/repos/config.ts'
import type { ExtensionMemory } from './extension-link.ts'

/** Among Bazilion's own credentials: never handed to Agent tools (runtime/shell/security.ts). */
export const CHROME_EXTENSION_SECRET_KEY = 'BAZILION_CHROME_EXTENSION_KEY'

/** The extension as it ships: next to this module in a checkout, next to the bundle in dist/. */
const SOURCE = new URL('./chrome-extension/', import.meta.url)

/** Its files, the ones Chrome loads: the manifest and those it names. */
function extensionFiles(): string[] {
  const manifest = JSON.parse(readFileSync(new URL('manifest.json', SOURCE), 'utf8')) as {
    background: { service_worker: string }
    icons?: Record<string, string>
  }
  return [
    'manifest.json',
    manifest.background.service_worker,
    ...new Set(Object.values(manifest.icons ?? {})),
  ]
}

/** Where the extension is in a home. */
export const chromeExtensionDir = (home: string) => join(home, 'chrome-extension')

/**
 * That an extension has connected to this home: from then on, one that is not connected is in a
 * Chrome that is closed or reconnecting, not one to add (extension-link.ts).
 */
export function chromeExtensionMemory(db: () => BazilionDb): ExtensionMemory {
  return {
    seen: () => openConfig(db()).get(CHROME_EXTENSION_CONNECTED_KEY) !== undefined,
    remember: () => openConfig(db()).set(CHROME_EXTENSION_CONNECTED_KEY, String(Date.now())),
  }
}

/** The key of this home, made the first time it is asked for. */
export function chromeExtensionKey(db: BazilionDb, authToken: string): string {
  const secrets = openSecrets(db, authToken)
  const stored = secrets.get(CHROME_EXTENSION_SECRET_KEY)
  if (stored && Buffer.from(stored, 'base64url').length === 32) return stored
  const key = randomBytes(32).toString('base64url')
  secrets.set(CHROME_EXTENSION_SECRET_KEY, key)
  return key
}

/**
 * Where the extension reaches the daemon, from the address it listens on: this computer's own
 * address when it listens on every one.
 */
export function extensionHost(listening: string): string {
  return listening === '0.0.0.0' || listening === '::' || listening === '' ? '127.0.0.1' : listening
}

/** Write `content` unless the file holds it already; whole, so Chrome never reads half of it. */
function writeIfChanged(path: string, content: Buffer): void {
  try {
    if (readFileSync(path).equals(content)) return
  } catch {
    // Not there yet.
  }
  const temporary = `${path}.${randomBytes(6).toString('hex')}.tmp`
  writeFileSync(temporary, content, { mode: 0o600 })
  renameSync(temporary, path)
}

/** Put the extension and its connection into the home. Returns its folder. */
export function writeChromeExtension(
  home: string,
  connection: { host: string; port: number; key: string },
): string {
  const dir = chromeExtensionDir(home)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  chmodSync(dir, 0o700)
  for (const name of extensionFiles()) {
    writeIfChanged(join(dir, name), readFileSync(new URL(name, SOURCE)))
  }
  writeIfChanged(
    join(dir, 'connection.json'),
    Buffer.from(`${JSON.stringify(connection, null, 2)}\n`),
  )
  return dir
}
