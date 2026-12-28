// "Add an account or app": one search over everything Bazilion connects to, then the form of what
// was chosen.

import {
  type Ability,
  MCP_PRESETS,
  type McpServer,
  type ProviderConfigEntry,
} from '@bazilion/api-types'
import { ArrowLeft } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { presetOf } from '../../lib/mcp-status'
import type { WebService } from '../../lib/web-services'
import { Button } from '../Button'
import { Dialog, DialogActions } from '../Dialog'
import { ConnectOtherApp, ConnectPreset } from './ConnectApp'
import { ConnectedSummary, ProviderChooser } from './ProviderChooser'
import { type Connected, ProviderConnect } from './ProviderConnect'
import { SettingsForm } from './ToolCard'

/** The id of an app that is none of the common ones. */
export const OTHER_APP = 'app'

const TALL = 'top-[6dvh] max-h-[88dvh] max-w-2xl translate-y-0 content-start'

export function AddDialog({
  providers,
  servers,
  services,
  start,
  ability,
  onClose,
  onChanged,
  afterConnect,
  onOpen,
}: {
  providers: ProviderConfigEntry[]
  servers: McpServer[]
  services: WebService[]
  /** What to connect straight away, skipping the list: a provider's, an app's or a service's id. */
  start?: string
  /** The ability the list starts on. */
  ability?: Ability
  onClose: () => void
  /** Reload the page's data; a form waits for it before it says that it is done. */
  onChanged: () => Promise<void>
  /** Where to go once a provider is connected, in place of saying what was connected. */
  afterConnect?: () => void
  /** Open one that is there: just added, or added before. */
  onOpen: (id: string) => void
}) {
  const [chosen, setChosen] = useState<string | null>(start ?? null)
  const [done, setDone] = useState<Connected | null>(null)
  const taken = servers.map((server) => server.name)
  const provider = providers.find((entry) => entry.id === chosen)
  const preset = MCP_PRESETS.find((entry) => entry.id === chosen)
  const service = services.find((entry) => entry.id === chosen)
  // Closed while it was being added, it is added all the same, and nobody is taken to it.
  const open = useRef(true)
  useEffect(() => {
    open.current = true
    return () => {
      open.current = false
    }
  }, [])
  const added = async (id: string) => {
    await onChanged()
    if (open.current) onOpen(id)
  }
  const back = !start && (
    <button
      type="button"
      onClick={() => setChosen(null)}
      className="-mt-1 flex items-center gap-1 justify-self-start text-sm font-semibold text-primary"
    >
      <ArrowLeft className="size-4" aria-hidden="true" />
      Everything
    </button>
  )

  if (done) {
    return (
      <Dialog title={done.provider.displayName} onClose={onClose} className="max-w-xl">
        <ConnectedSummary result={done} />
        <DialogActions>
          <Button variant="ghost" onClick={() => onOpen(done.provider.id)}>
            Open it
          </Button>
          <Button variant="primary" onClick={onClose}>
            Done
          </Button>
        </DialogActions>
      </Dialog>
    )
  }
  if (provider) {
    return (
      <Dialog title={`Connect ${provider.displayName}`} onClose={onClose} className={TALL}>
        {back}
        <ProviderConnect
          key={provider.id}
          provider={provider}
          onConnected={async (result) => {
            await onChanged()
            if (afterConnect) afterConnect()
            else setDone(result)
          }}
        />
      </Dialog>
    )
  }
  if (preset) {
    return (
      <Dialog
        title={`Connect ${preset.title}`}
        description={preset.does}
        onClose={onClose}
        className={TALL}
      >
        {back}
        <ConnectPreset preset={preset} taken={taken} onAdded={added} />
      </Dialog>
    )
  }
  if (service) {
    return (
      <Dialog
        title={`Connect ${service.name}`}
        description={service.about}
        onClose={onClose}
        className={TALL}
      >
        {back}
        <div className="-mx-5 sm:-mx-6">
          <SettingsForm
            card={service.settings}
            justSaved={false}
            onSaved={() => added(service.id)}
          />
        </div>
      </Dialog>
    )
  }
  if (chosen === OTHER_APP) {
    return (
      <Dialog title="Connect another app" onClose={onClose} className={TALL}>
        {back}
        <ConnectOtherApp taken={taken} onAdded={added} />
      </Dialog>
    )
  }
  return (
    <Dialog
      title="Add an account or app"
      description="Models, apps and web services in one place."
      onClose={onClose}
      className={TALL}
    >
      <ProviderChooser
        providers={providers}
        byAbility
        {...(ability ? { ability } : {})}
        others={{
          apps: [
            ...MCP_PRESETS.map((entry) => {
              const made = servers.find((server) => presetOf(server)?.id === entry.id)
              return {
                id: entry.id,
                name: entry.title,
                about: entry.does,
                // A second account of the same app is an app of its own.
                added: made ? `Connected as ${made.name}. Add another.` : undefined,
                onPick: () => setChosen(entry.id),
              }
            }),
            {
              id: OTHER_APP,
              name: 'Another app',
              about: 'Any MCP server, by its command or its address.',
              always: true,
              onPick: () => setChosen(OTHER_APP),
            },
          ],
          web: services.map((entry) => ({
            id: entry.id,
            name: entry.name,
            about: entry.about,
            added: entry.connected ? 'Connected' : undefined,
            onPick: () => (entry.connected ? onOpen(entry.id) : setChosen(entry.id)),
          })),
        }}
        onPick={(picked) => (picked.listed ? onOpen(picked.id) : setChosen(picked.id))}
      />
    </Dialog>
  )
}
