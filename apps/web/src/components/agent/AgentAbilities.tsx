// The models one Agent makes pictures, video and sound, transcribes and speaks with, and those
// that decide or check for it, over its template's and Setup's: each group under its heading in
// the Agent's tab. A choice is saved as soon as it is made, with an Undo.

import type { MediaAbility, ModelsResponse, ResolvedAgent } from '@bazilion/api-types'
import { useRouter } from '@tanstack/react-router'
import { useState } from 'react'
import { CHOICE_GROUPS, MEDIA } from '../../lib/abilities'
import { api, errorMessage } from '../../lib/api'
import { useResource } from '../../lib/use-resource'
import { Button } from '../Button'
import { MODELS_PATH } from '../ModelMenu'
import { PanelHeading } from '../panel/SidePanel'
import { AbilityGroups, abilityDrafts } from '../setup/AbilityRows'
import { type MediaDraft, mediaBody } from '../setup/MediaChoice'

export function AgentAbilities({ agent }: { agent: ResolvedAgent }) {
  const router = useRouter()
  const models = useResource((signal) => api<ModelsResponse>(MODELS_PATH, { signal }), [])
  // What is on screen: the stored choices, or the one being saved.
  const [shown, setShown] = useState(() => abilityDrafts(agent.abilityModels))
  const [saving, setSaving] = useState(false)
  const [undo, setUndo] = useState<{ ability: MediaAbility; before: MediaDraft } | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function save(ability: MediaAbility, next: MediaDraft, undoable: boolean) {
    const before = shown[ability]
    if (next.model === before.model && next.fallback === before.fallback) return
    setShown((current) => ({ ...current, [ability]: next }))
    setSaving(true)
    setError(null)
    try {
      await api(`/api/agents/${encodeURIComponent(agent.agent.id)}`, {
        method: 'PATCH',
        body: { abilityModels: { [ability]: mediaBody(next) } },
      })
      await router.invalidate({ sync: true })
      setUndo(undoable ? { ability, before } : null)
    } catch (cause) {
      setShown((current) => ({ ...current, [ability]: before }))
      setError(errorMessage(cause))
    } finally {
      setSaving(false)
    }
  }

  if (models.error || !models.data) {
    // The first group's heading is there while its rows are asked for, or could not be.
    return (
      <>
        <PanelHeading>{CHOICE_GROUPS[0]?.title}</PanelHeading>
        {models.error ? (
          <p role="alert" className="m-0 text-sm text-warning">
            The models could not be loaded: {models.error}
          </p>
        ) : (
          <p className="m-0 text-sm text-muted-foreground">Loading…</p>
        )}
      </>
    )
  }
  return (
    <>
      <AbilityGroups
        abilities={models.data}
        value={shown}
        template={agent.profile.abilityModels}
        whose="this Agent"
        disabled={saving}
        onChange={(ability, next) => void save(ability, next, true)}
        group={(title, rows) => (
          <>
            <PanelHeading>{title}</PanelHeading>
            {rows}
          </>
        )}
      />
      <p
        role="status"
        className={`m-0 mt-2 flex min-h-8 flex-wrap items-center gap-x-2 text-sm ${error ? 'text-warning' : 'text-success'}`}
      >
        {error ? (
          `Not saved: ${error}`
        ) : saving ? (
          <span className="text-muted-foreground">Saving…</span>
        ) : undo ? (
          <>
            <span>{MEDIA[undo.ability].name} changed. It applies from the next turn.</span>
            <Button variant="ghost" onClick={() => void save(undo.ability, undo.before, false)}>
              Undo
            </Button>
          </>
        ) : (
          <span className="text-muted-foreground">Each follows the template until you choose.</span>
        )}
      </p>
    </>
  )
}
