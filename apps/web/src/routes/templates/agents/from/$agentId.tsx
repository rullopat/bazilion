// An Agent saved as a template (BAZ-140): what the template takes from it, chosen and edited
// before it is saved. The Agent stays as it is.

import type { AgentAsTemplate, ModelsResponse, ProfileSummary } from '@bazilion/api-types'
import { ApiClientError } from '@bazilion/client'
import { createFileRoute, redirect, useNavigate } from '@tanstack/react-router'
import { createServerFn } from '@tanstack/react-start'
import { Save } from 'lucide-react'
import { type FormEvent, useState } from 'react'
import { flushSync } from 'react-dom'
import { ManagePage } from '../../../../components/ManagePage'
import { MODELS_PATH } from '../../../../components/ModelMenu'
import {
  type AgentDraft,
  agentDraft,
  agentDraftSections,
  draftId,
  draftProblems,
  draftReady,
  draftRequest,
} from '../../../../components/manage/AgentTemplateDraft'
import { UnsavedChangesGuard } from '../../../../components/UnsavedChangesGuard'
import { SaveBar, saveStatus } from '../../../../components/ui/form'
import { CardForm, Notice, SetupCard } from '../../../../components/ui/parts'
import { mediaOf } from '../../../../lib/abilities'
import { api, errorMessage } from '../../../../lib/api'
import { daemonClient } from '../../../../lib/daemon-client'

const fetchDraft = createServerFn({ method: 'GET' })
  .validator((data: { agentId: string }) => data)
  .handler(async ({ data }) => {
    const client = daemonClient()
    let from: AgentAsTemplate
    try {
      from = await client.get<AgentAsTemplate>(
        `/api/agents/${encodeURIComponent(data.agentId)}/as-template`,
      )
    } catch (error) {
      if (error instanceof ApiClientError && error.status === 404) return null
      throw error
    }
    const [models, templates] = await Promise.all([
      client.get<ModelsResponse>(MODELS_PATH),
      client.get<ProfileSummary[]>('/api/profiles'),
    ])
    return {
      from,
      chat: models.chat,
      setupFallback: models.fallback.selected,
      abilities: mediaOf(models),
      takenIds: templates.map((template) => template.id),
    }
  })

export const Route = createFileRoute('/templates/agents/from/$agentId')({
  loader: async ({ params }) => {
    const data = await fetchDraft({ data: { agentId: params.agentId } })
    if (!data) throw redirect({ to: '/' })
    return data
  },
  component: SaveAgentAsTemplatePage,
})

function SaveAgentAsTemplatePage() {
  const { from, chat, setupFallback, abilities, takenIds } = Route.useLoaderData()
  const [taken] = useState(() => new Set(takenIds))
  const navigate = useNavigate()
  const agent = from.name
  const [draft, setDraft] = useState(() => agentDraft(from))
  const [touched, setTouched] = useState(false)
  const [tried, setTried] = useState(false)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const id = draftId(draft, taken)
  const problems = draftProblems(draft, id, taken)
  const ready = draftReady(problems)

  /** Every change goes through here: the page then has something to lose. */
  const change = (update: (current: AgentDraft) => AgentDraft) => {
    setTouched(true)
    setError(null)
    setDraft(update)
  }

  async function save(event: FormEvent) {
    event.preventDefault()
    setTried(true)
    if (!ready || busy) return
    setBusy(true)
    setError(null)
    try {
      await api('/api/profiles', { body: draftRequest(draft, id) })
      // Nothing is left to lose: the guard lets the page go.
      flushSync(() => setDone(true))
      await navigate({ to: '/templates/agents/$id', params: { id } })
    } catch (cause) {
      setError(errorMessage(cause))
      setBusy(false)
    }
  }

  const submit = (event: FormEvent) => void save(event)
  const sections = agentDraftSections({
    from,
    draft,
    id,
    problems,
    tried,
    busy,
    chat,
    setupFallback,
    abilities,
    onChange: change,
  })

  return (
    <ManagePage
      title={`Save ${agent} as a template`}
      description={
        <>
          Choose what a new Agent template takes from {agent}, and change it before it is saved.{' '}
          {agent} stays as it is. Its conversations, memory, uploads, secrets, browser logins and
          Telegram are never copied.
        </>
      }
    >
      <UnsavedChangesGuard when={touched && !done} subject="template" />
      {sections.map((section) => (
        <SetupCard
          key={section.key}
          labelledBy={`from-agent-${section.key}`}
          icon={section.icon}
          title={section.title}
          description={section.description}
        >
          <CardForm onSubmit={submit}>{section.body}</CardForm>
        </SetupCard>
      ))}

      <SetupCard
        labelledBy="from-agent-save"
        icon={<Save className="size-5" />}
        title="Save"
        description={`A new Agent template with what is chosen above. ${agent} stays as it is.`}
      >
        <CardForm onSubmit={submit}>
          {error && (
            <Notice tone="warning" role="alert" title="The template was not saved.">
              {error}
            </Notice>
          )}
          <SaveBar
            busy={busy}
            disabled={tried && !ready}
            label="Save the template"
            busyLabel="Saving…"
            status={saveStatus({
              error: tried && !ready ? 'see above.' : null,
              dirty: false,
              saved: false,
              footnote: 'It opens once saved, to change anything else.',
            })}
          />
        </CardForm>
      </SetupCard>
    </ManagePage>
  )
}
