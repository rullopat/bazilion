// The model, fallback and reasoning level of one Agent, over its template's defaults and Setup's
// fallback. A choice is saved as soon as it is made, with an Undo for the one before.

import {
  type ChatModelEntry,
  type ModelsResponse,
  REASONING_LEVELS,
  type ReasoningLevel,
  type ResolvedAgent,
} from '@bazilion/api-types'
import { useRouter } from '@tanstack/react-router'
import { useState } from 'react'
import { fallbackBlocked } from '../../lib/abilities'
import { api, errorMessage } from '../../lib/api'
import { modelName } from '../../lib/model-facts'
import { useResource } from '../../lib/use-resource'
import { Button } from '../Button'
import { MODELS_PATH, ModelMenu } from '../ModelMenu'
import { SelectField } from '../ui/form'

interface Choice {
  model: string
  /** `''` for Setup's fallback, `off` for none, or a `provider:model` (BAZ-128). */
  fallback: string
  reasoning: ReasoningLevel
}

/** The Agent's choice of no fallback. */
const NO_FALLBACK = 'off'

/**
 * What is said under the fallback: when it answers, or why it never does, and what it leaves out
 * when it reads less than the Agent's own model.
 */
export function fallbackHint(
  own: string,
  fallback: string | null,
  chat: readonly ChatModelEntry[],
): string {
  if (!fallback) return 'No fallback: a reply its provider refuses fails.'
  if (fallback === own) return 'That is this Agent’s own model: it never stands in for itself.'
  const ownEntry = chat.find((entry) => entry.value === own)
  const provider = ownEntry?.providerName ?? own.slice(0, own.indexOf(':'))
  const answers = `Answers once when ${provider} refuses a reply.`
  const entry = chat.find((model) => model.value === fallback)
  const blocked = fallbackBlocked(entry)
  if (blocked) return `${answers} ${blocked}`
  const reads = entry?.images === true
  return ownEntry?.images === true && !reads
    ? `${answers} Reads text only, so pictures in the conversation are left out when it does.`
    : answers
}

export function AgentModel({ agent }: { agent: ResolvedAgent }) {
  const router = useRouter()
  const models = useResource((signal) => api<ModelsResponse>(MODELS_PATH, { signal }), [])
  const stored: Choice = {
    model: agent.agent.modelOverride ?? '',
    fallback: agent.agent.fallbackModel ?? '',
    reasoning: agent.reasoningLevel,
  }
  // What is on screen: the stored choice, or the one being saved.
  const [shown, setShown] = useState<Choice>(stored)
  const [saving, setSaving] = useState(false)
  // The choice before the last change, for Undo, and what that change was.
  const [undo, setUndo] = useState<{ before: Choice; what: string } | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function save(next: Choice, what: string | null) {
    const before = shown
    setShown(next)
    setSaving(true)
    setError(null)
    try {
      await api(`/api/agents/${encodeURIComponent(agent.agent.id)}`, {
        method: 'PATCH',
        body: {
          modelOverride: next.model || null,
          fallbackModel: next.fallback || null,
          reasoningLevel: next.reasoning,
        },
      })
      await router.invalidate({ sync: true })
      setUndo(what ? { before, what } : null)
    } catch (cause) {
      setShown(before)
      setError(errorMessage(cause))
    } finally {
      setSaving(false)
    }
  }

  const chat = models.data?.chat ?? []
  const named = (value: string) => {
    const model = chat.find((entry) => entry.value === value)
    return model ? modelName(model) : value
  }
  const modelLabel = (value: string) => (value === '' ? 'the template’s model' : named(value))
  const fallbackLabel = (value: string) =>
    value === '' ? 'Setup’s' : value === NO_FALLBACK ? 'none' : named(value)
  // Setup's fallback, named as the menu offers it.
  const setup = models.data?.fallback.selected ?? null
  const setupEntry = chat.find((entry) => entry.value === setup)
  const setupLabel = !models.data
    ? 'Setup’s'
    : !setup
      ? 'Setup’s: none'
      : setupEntry
        ? `Setup’s: ${modelName(setupEntry)} (${setupEntry.providerName})`
        : `Setup’s: ${setup}`
  const ownModel = shown.model || agent.profile.defaultModel
  const fallback =
    shown.fallback === '' ? setup : shown.fallback === NO_FALLBACK ? null : shown.fallback

  return (
    <div className="grid gap-3">
      <ModelMenu
        kit
        disabled={saving}
        label="Model"
        value={shown.model}
        onChange={(value) => {
          if (value !== shown.model)
            void save({ ...shown, model: value }, `Model set to ${modelLabel(value)}`)
        }}
        models={chat}
        inherited={{ label: 'The template’s model', model: agent.profile.defaultModel }}
      />
      <div className="grid gap-1.5">
        <ModelMenu
          kit
          disabled={saving}
          label="Fallback"
          value={shown.fallback}
          onChange={(value) => {
            if (value !== shown.fallback)
              void save({ ...shown, fallback: value }, `Fallback set to ${fallbackLabel(value)}`)
          }}
          models={chat}
          inherited={{ label: setupLabel }}
          none={{ value: NO_FALLBACK, label: 'None', detail: 'a refused reply fails' }}
        />
        {models.data && (
          <p className="m-0 text-sm text-muted-foreground">
            {fallbackHint(ownModel, fallback, chat)}
          </p>
        )}
      </div>
      <SelectField<ReasoningLevel>
        label="Reasoning"
        value={shown.reasoning}
        options={REASONING_LEVELS.map((level) => ({ value: level, label: level }))}
        disabled={saving}
        className="max-w-none"
        onChange={(value) => {
          if (value !== shown.reasoning)
            void save({ ...shown, reasoning: value }, `Reasoning set to ${value}`)
        }}
      />
      <p
        role="status"
        className={`m-0 flex min-h-8 flex-wrap items-center gap-x-2 text-sm ${error ? 'text-warning' : 'text-success'}`}
      >
        {error ? (
          `Not saved: ${error}`
        ) : saving ? (
          <span className="text-muted-foreground">Saving…</span>
        ) : undo ? (
          <>
            <span>{undo.what}. It applies from the next turn.</span>
            <Button variant="ghost" onClick={() => void save(undo.before, null)}>
              Undo
            </Button>
          </>
        ) : (
          <span className="text-muted-foreground">Changes apply from the next turn.</span>
        )}
      </p>
      {models.error && (
        <p role="alert" className="m-0 text-sm text-warning">
          The models could not be loaded: {models.error}
        </p>
      )}
    </div>
  )
}
