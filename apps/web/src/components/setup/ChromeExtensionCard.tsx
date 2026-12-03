// Bazilion's extension for Chrome, under the Browser card and at the end of first run: where it
// is, how to add it once, and whether a Chrome with it is connected. `bazilion chrome-extension`
// says the same.

import type { ChromeExtensionStatus, ServiceCard } from '@bazilion/api-types'
import { Puzzle } from 'lucide-react'
import { useEffect } from 'react'
import { api } from '../../lib/api'
import { useResource } from '../../lib/use-resource'
import { CopyButton } from '../CopyButton'
import { CardBody, Chip, Fact, Facts, Notice, SetupCard } from '../ui/parts'

/** How often an open page looks again while no Chrome is connected, so that adding it shows. */
const LOOK_AGAIN_MS = 3_000

/** Agents have a browser, and reach the owner's Chrome through the extension (the Browser card). */
export function usesChromeExtension(browser: ServiceCard): boolean {
  const effective = (envVar: string) =>
    browser.fields.find((field) => field.envVar === envVar)?.effective ?? ''
  return (
    effective('BAZILION_BROWSER_ENABLED') !== 'false' && !effective('BAZILION_BROWSER_ATTACH_URL')
  )
}

export function ChromeExtensionCard() {
  const data = useResource(
    (signal) => api<ChromeExtensionStatus>('/api/config/chrome-extension', { signal }),
    [],
  )
  const status = data.data
  const connected = status?.connected === true
  const { reload } = data
  useEffect(() => {
    if (!status || connected) return
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void reload()
    }, LOOK_AGAIN_MS)
    return () => clearInterval(timer)
  }, [status, connected, reload])

  return (
    <SetupCard
      labelledBy="chrome-extension"
      icon={<Puzzle className="size-5" />}
      title="Bazilion’s extension for Chrome"
      description="How Agents work in your Chrome, in tabs of their own. Add it once: Chrome then never asks to allow them again."
      action={
        status &&
        (connected ? (
          <Chip tone="success">Connected</Chip>
        ) : (
          <Chip tone="warning">{status.otherRelease ? 'Reload it' : 'Not connected'}</Chip>
        ))
      }
    >
      {data.error && (
        <div className="border-t border-border px-4 py-3 sm:px-5">
          <Notice role="alert" title="That did not work.">
            {data.error}
          </Notice>
        </div>
      )}
      {status && (
        <Facts>
          <Fact label="Chrome" tone={connected ? 'success' : undefined}>
            {connected
              ? `${status.browser ?? 'Chrome'} is connected`
              : status.otherRelease
                ? 'The extension in Chrome is from another release of Bazilion: reload it at chrome://extensions, or restart Chrome.'
                : 'Not connected'}
          </Fact>
          <Fact label="Folder">
            <span className="flex min-w-0 items-center gap-2">
              <code className="min-w-0 break-all font-mono text-[0.92em]">{status.folder}</code>
              <CopyButton
                value={status.folder}
                ariaLabel="Copy the folder"
                title="Copy the folder"
              />
            </span>
          </Fact>
        </Facts>
      )}
      {status && !connected && !status.otherRelease && (
        <CardBody>
          <ol className="m-0 grid list-decimal gap-1.5 pl-5 text-sm text-foreground">
            <li>
              In Chrome, open <code className="font-mono text-[0.92em]">chrome://extensions</code>.
            </li>
            <li>
              Turn on <strong>Developer mode</strong>, at the top right, and leave it on.
            </li>
            <li>
              Choose <strong>Load unpacked</strong> and pick the folder above. In that dialog, ⌘⇧G
              on a Mac or Ctrl+L on Linux lets you paste its path.
            </li>
          </ol>
          <p className="mt-3 mb-0 text-sm text-muted-foreground">
            Chrome keeps it from then on, and it connects by itself whenever Bazilion and Chrome
            both run. Agents see only the tabs they open; yours are never theirs.
          </p>
        </CardBody>
      )}
    </SetupCard>
  )
}
