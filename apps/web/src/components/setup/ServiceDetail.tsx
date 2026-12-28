// A web service among the accounts: what Agents use it for, its key or address, and Delete.

import { Link } from '@tanstack/react-router'
import { KeyRound, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { api } from '../../lib/api'
import { removingService, type WebService, webServiceStatus } from '../../lib/web-services'
import { Button } from '../Button'
import { ConfigDetail } from '../ConfigPage'
import { ConfirmDialog } from '../ConfirmDialog'
import { CardRow, SetupCard } from '../ui/parts'
import { SettingsForm } from './ToolCard'

export function ServiceDetail({
  service,
  onChanged,
  onGone,
}: {
  service: WebService
  onChanged: () => Promise<void>
  /** It was removed: back to the list. */
  onGone: () => void
}) {
  const [saves, setSaves] = useState(0)
  const [removing, setRemoving] = useState(false)
  const { name, settings } = service
  // What the daemon's environment gives is not this page's to remove.
  const stored = settings.fields.filter((field) => field.set)
  return (
    <ConfigDetail
      back={{ to: '/config/accounts', label: 'Accounts and apps' }}
      title={name}
      description={service.about}
      status={webServiceStatus(service)}
    >
      <SetupCard
        labelledBy="service-settings"
        icon={<KeyRound className="size-5" />}
        title={settings.fields[0]?.kind === 'secret' ? 'Key' : 'Address'}
        description={`Used for: ${service.use.charAt(0).toLowerCase()}${service.use.slice(1)}.`}
        action={
          <Link to="/config" search={{ open: service.card }} className="ghost-btn no-underline">
            {service.card === 'web-search' ? 'Open Web search' : 'Open Web pages'}
          </Link>
        }
      >
        <SettingsForm
          key={saves}
          card={settings}
          justSaved={saves > 0}
          onSaved={async () => {
            await onChanged()
            setSaves((count) => count + 1)
          }}
        />
      </SetupCard>
      <SetupCard
        labelledBy="service-delete"
        icon={<Trash2 className="size-5" />}
        title={`Delete ${name}`}
        description="Removes what is saved for it."
        action={
          <Button variant="danger" disabled={stored.length === 0} onClick={() => setRemoving(true)}>
            Delete
          </Button>
        }
      >
        {stored.length === 0 && service.connected && (
          <CardRow className="py-3 text-sm text-muted-foreground">
            It is set in the daemon’s environment: remove it there.
          </CardRow>
        )}
      </SetupCard>
      <ConfirmDialog
        open={removing}
        onOpenChange={setRemoving}
        title={`Delete ${name}?`}
        description={<p className="m-0">{removingService(service)}</p>}
        confirmLabel={`Delete ${name}`}
        onConfirm={async () => {
          await api('/api/config/fields', {
            method: 'PUT',
            body: { values: Object.fromEntries(stored.map((field) => [field.envVar, ''])) },
          })
          await onChanged()
          onGone()
        }}
      />
    </ConfigDetail>
  )
}
