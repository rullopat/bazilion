// `bazilion chrome-extension`: where Bazilion's extension for Chrome is, how to add it, and whether
// a Chrome with it is connected. Setup → What Agents can do in the web UI says the same.

import type { ChromeExtensionStatus } from '@bazilion/api-types'
import { defineCommand } from 'citty'
import { createClient } from '../client.ts'
import { jsonFlag, printJson, terminalSafe } from '../command-helpers.ts'

/** What the command prints; the steps to add it only while no Chrome is connected. */
export function chromeExtensionLines(
  status: ChromeExtensionStatus,
  platform: NodeJS.Platform = process.platform,
): string[] {
  const lines = [
    status.connected
      ? `connected: ${terminalSafe(status.browser ?? 'Chrome')}. Agents can work in your Chrome.`
      : status.otherRelease
        ? 'not connected: the extension in Chrome is from another release of Bazilion. Reload it at chrome://extensions, or restart Chrome.'
        : 'not connected',
    `folder: ${status.folder}`,
  ]
  if (!status.connected && !status.otherRelease) {
    lines.push(
      '',
      'To add it to Chrome, once:',
      '  1. Open chrome://extensions',
      '  2. Turn on Developer mode, and leave it on',
      `  3. Choose Load unpacked, then the folder above (${platform === 'darwin' ? '⌘⇧G' : 'Ctrl+L'} in the dialog takes a path)`,
      'Chrome keeps it from then on. It connects by itself whenever Bazilion and Chrome both run.',
    )
  }
  return lines
}

export const chromeExtensionCommand = defineCommand({
  meta: {
    name: 'chrome-extension',
    description:
      "Bazilion's extension for Chrome: where it is, how to add it, whether it is connected",
  },
  args: { json: jsonFlag },
  async run({ args }) {
    const status = await createClient().getChromeExtension()
    if (args.json) return printJson(status)
    for (const line of chromeExtensionLines(status)) console.log(line)
  },
})
