// The model that looks at a dangerous command before the owner is asked, on the Commands page.

import type { ModelsResponse } from '@bazilion/api-types'
import { ScanEye } from 'lucide-react'
import { useState } from 'react'
import { api, errorMessage } from '../../lib/api'
import { ModelMenu } from '../ModelMenu'
import { SaveBar, saveStatus } from '../ui/form'
import { CardForm, Notice, SetupCard } from '../ui/parts'

export function ReviewModelCard({
  models,
  onChanged,
}: {
  models: ModelsResponse
  onChanged: () => Promise<void>
}) {
  const saved = models.commandReview.selected ?? ''
  const asked = models.commandReview.approvalMode === 'review'
  const [picked, setPicked] = useState(saved)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function save(event: React.FormEvent) {
    event.preventDefault()
    if (picked === saved || busy) return
    setBusy(true)
    setError(null)
    try {
      await api('/api/config/fields/BAZILION_COMMAND_REVIEW_MODEL', {
        method: picked ? 'PUT' : 'DELETE',
        ...(picked ? { body: { value: picked } } : {}),
      })
      await onChanged()
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setBusy(false)
    }
  }

  return (
    <SetupCard
      labelledBy="command-review"
      icon={<ScanEye className="size-5" />}
      title="Review model"
      description="Looks at a dangerous command first: allows it, refuses it or passes it to you. A cheap, fast model is enough, since it reads one command at a time."
    >
      <CardForm onSubmit={save}>
        <div className="max-w-xl">
          <ModelMenu
            kit
            label="Review model"
            value={picked}
            models={models.chat}
            inherited={{ label: 'None: risky commands wait for you' }}
            disabled={busy}
            onChange={(value) => {
              setError(null)
              setPicked(value)
            }}
          />
        </div>
        {picked && !asked && (
          <Notice tone="neutral">
            It is not asked now: choose “A review model first” in the settings above for it to look
            first.
          </Notice>
        )}
        <SaveBar
          busy={busy}
          disabled={picked === saved}
          status={saveStatus({ error, dirty: picked !== saved, saved: false })}
        />
      </CardForm>
    </SetupCard>
  )
}
