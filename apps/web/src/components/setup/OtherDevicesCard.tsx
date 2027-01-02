// "From other devices" on Setup → You and your devices: the address a private gateway (Tailscale Serve) gives
// this Bazilion, which a phone, a tablet or another computer then opens (docs/private-gateway.md).
// It is a stored setting, so the Bazilion app and the services have it too, and it holds from the
// moment it is saved: the web server asks the daemon about it (lib/address.ts).

import type { ServiceCard } from '@bazilion/api-types'
import { Globe } from 'lucide-react'
import { CardBody, Chip, Notice, SetupCard } from '../ui/parts'
import { SettingsForm } from './ToolCard'

const ADDRESS = 'BAZILION_PUBLIC_ORIGIN'

/** Where the Tailscale app for the Mac keeps its command. */
export const MAC_APP_TAILSCALE = '/Applications/Tailscale.app/Contents/MacOS/Tailscale'

/**
 * The Tailscale command on this computer. The Mac app keeps it inside the app and puts none on a
 * shell's path (the Mac App Store app never does; the standalone one only when asked to); without
 * the app (Linux, or a Mac with Tailscale's command-line build) it is `tailscale`.
 */
export function tailscaleCommand(macApp: boolean): string {
  return macApp ? MAC_APP_TAILSCALE : 'tailscale'
}

export function OtherDevicesCard({
  settings,
  inUse,
  localAddress,
  macApp,
  justSaved,
  onSaved,
}: {
  /** The address's setting, as the daemon lists it with the settings of the installation. */
  settings: ServiceCard
  /**
   * Bazilion answers at the address. False with one saved when the daemon or the web server
   * listens beyond this computer: what a gateway serves must be reachable through it alone.
   */
  inUse: boolean
  /** Where the web UI listens on this computer: what the gateway is put in front of. */
  localAddress: string
  /** This computer is a Mac with Tailscale's app, which keeps its command inside the app. */
  macApp: boolean
  /** The address was saved a moment ago. */
  justSaved: boolean
  /** Called after a save; resolves once the page has the new state. */
  onSaved: () => Promise<void>
}) {
  const address = settings.fields.find((field) => field.envVar === ADDRESS)?.effective ?? ''
  const leftAside = address !== '' && !inUse
  return (
    <SetupCard
      labelledBy="access-other-devices"
      icon={<Globe className="size-5" />}
      title="From other devices"
      description="Bazilion on your phone, your tablet or another computer, over your own private network."
      action={
        leftAside ? (
          <Chip tone="warning">Not in use</Chip>
        ) : (
          <Chip tone={address ? 'success' : 'neutral'}>
            {address ? 'On' : 'This computer only'}
          </Chip>
        )
      }
    >
      <CardBody>
        {leftAside && (
          <Notice tone="warning" title="The address is saved, and Bazilion does not answer at it.">
            Bazilion is set to listen beyond this computer (<code>BAZILION_DAEMON_HOST</code> or{' '}
            <code>BAZILION_HOST</code>), where a device could reach it without the gateway. Have it
            listen on <code>127.0.0.1</code> again.
          </Notice>
        )}
        {/* In the card's order: the command first, then the address, which is the field below. */}
        <p className="m-0 text-sm text-muted-foreground">
          {address && !leftAside
            ? 'Tailscale Serve puts Bazilion on your tailnet with this command:'
            : 'Bazilion answers this computer only. To open it elsewhere, put Tailscale Serve in front of it with this command:'}
        </p>
        {/* Wrapped where it is too long for the card: a box that scrolls sideways is out of a
            keyboard's reach. */}
        <pre className="m-0 whitespace-pre-wrap break-words rounded-md border border-border bg-muted px-3 py-2 text-xs">
          {tailscaleCommand(macApp)} serve --bg --https=443 {localAddress}
        </pre>
        <p className="m-0 text-sm text-muted-foreground">
          {address && !leftAside
            ? 'Your other devices open Bazilion at the address saved below. '
            : 'Then save the address it prints in the field below. '}
          Only the devices of your tailnet reach that address, and each signs in with a token of its
          own. This computer keeps <code>{localAddress}</code>.
        </p>
      </CardBody>
      <SettingsForm card={settings} justSaved={justSaved} onSaved={onSaved} />
    </SetupCard>
  )
}
