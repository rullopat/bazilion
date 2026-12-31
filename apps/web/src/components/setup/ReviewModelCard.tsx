// The model that looks at a dangerous command before the owner is asked, and the one asked when
// it cannot answer, on the Commands page.

import type { ModelsResponse } from '@bazilion/api-types'
import { ScanEye } from 'lucide-react'
import { useState } from 'react'
import { api, errorMessage } from '../../lib/api'
import { ModelMenu } from '../ModelMenu'
import { SaveBar, saveStatus } from '../ui/form'
import { CardForm, Notice, SetupCard } from '../ui/parts'

const MODEL = 'BAZILION_COMMAND_REVIEW_MODEL'
const FALLBACK = 'BAZILION_COMMAND_REVIEW_FALLBACK_MODEL'

export function ReviewModelCard({
  models,
  onChanged,
}: {
  models: ModelsResponse
  onChanged: () => Promise<void>
}) {
  const saved = {
    model: models.commandReview.selected ?? '',
    fallback: models.commandReview.fallback ?? '',
  }
  const asked = models.commandReview.approvalMode === 'review'
  const [picked, setPicked] = useState(saved.model)
  const [behind, setBehind] = useState(saved.fallback)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const dirty = picked !== saved.model || behind !== saved.fallback

  async function save(event: React.FormEvent) {
    event.preventDefault()
    if (!dirty || busy) return
    setBusy(true)
    setError(null)
    try {
      // Both together; an empty value clears a setting.
      await api('/api/config/fields', {
        method: 'PUT',
        body: {
          values: {
            ...(picked !== saved.model ? { [MODEL]: picked } : {}),
            ...(behind !== saved.fallback ? { [FALLBACK]: behind } : {}),
          },
        },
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
        <div className="grid items-start gap-x-3 gap-y-4 sm:grid-cols-2">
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
          <ModelMenu
            kit
            label="Fallback, when the provider refuses"
            value={behind}
            models={models.chat}
            inherited={{ label: 'None: the command waits for you' }}
            // A fallback stands behind a model there is.
            disabled={busy || picked === ''}
            onChange={(value) => {
              setError(null)
              setBehind(value)
            }}
          />
        </div>
        {picked !== '' && picked === behind && (
          <p className="m-0 text-sm text-muted-foreground">
            The same model, so there is no fallback.
          </p>
        )}
        {picked && !asked && (
          <Notice tone="neutral">
            It is not asked now: choose “A review model first” in the settings above for it to look
            first.
          </Notice>
        )}
        <SaveBar
          busy={busy}
          disabled={!dirty}
          status={saveStatus({
            error,
            dirty,
            saved: false,
            footnote:
              'The fallback is asked when the review model’s provider cannot answer: a usage limit, an outage, a sign-in that ran out. Not when its answer cannot be read.',
          })}
        />
      </CardForm>
    </SetupCard>
  )
}
