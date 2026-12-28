// A Team saved as a template (BAZ-140): its Agents, edges, mode and notes about you. Each Agent's
// slot names the template it was spawned from, unless the owner asks for a new one made from it
// and reviews it here. Nothing is saved before Save: then the Team template and the new Agent
// templates are made together, or none of them.

import type {
  Agent,
  AgentAsTemplate,
  CreateProfileRequest,
  ModelsResponse,
  ProfileSummary,
  SaveTeamAsTemplateRequest,
  Team,
  TeamPolicy,
  TeamTemplate,
} from '@bazilion/api-types'
import { ApiClientError } from '@bazilion/client'
import { createFileRoute, redirect, useNavigate } from '@tanstack/react-router'
import { createServerFn } from '@tanstack/react-start'
import { Bot, LayoutTemplate, Save } from 'lucide-react'
import { type FormEvent, useState } from 'react'
import { flushSync } from 'react-dom'
import { ManagePage } from '../../../../components/ManagePage'
import { MODELS_PATH } from '../../../../components/ModelMenu'
import {
  type AgentDraft,
  agentDraft,
  agentDraftSections,
  type DraftProblems,
  draftId,
  draftProblems,
  draftReady,
  draftRequest,
  freeId,
  problemWords,
} from '../../../../components/manage/AgentTemplateDraft'
import { UnsavedChangesGuard } from '../../../../components/UnsavedChangesGuard'
import { ChoiceCards, SaveBar, saveStatus, TextField } from '../../../../components/ui/form'
import { CardBody, CardForm, Notice, SetupCard } from '../../../../components/ui/parts'
import { mediaOf } from '../../../../lib/abilities'
import { api, errorMessage } from '../../../../lib/api'
import { daemonClient } from '../../../../lib/daemon-client'
import { slugify, slugProblem, templateName } from '../../../../lib/manage'

const fetchTeam = createServerFn({ method: 'GET' })
  .validator((data: { teamId: string }) => data)
  .handler(async ({ data }) => {
    const client = daemonClient()
    const team = encodeURIComponent(data.teamId)
    let found: { team: Team; policy: TeamPolicy }
    try {
      const [teamRow, policy] = await Promise.all([
        client.get<Team>(`/api/teams/${team}`),
        client.get<TeamPolicy>(`/api/teams/${team}/policy`),
      ])
      found = { team: teamRow, policy }
    } catch (error) {
      if (error instanceof ApiClientError && error.status === 404) return null
      throw error
    }
    const [models, profiles, teamTemplates, drafts] = await Promise.all([
      client.get<ModelsResponse>(MODELS_PATH),
      client.get<ProfileSummary[]>('/api/profiles'),
      client.get<TeamTemplate[]>('/api/team-templates'),
      Promise.all(
        found.policy.members.map((agent) =>
          client.get<AgentAsTemplate>(`/api/agents/${encodeURIComponent(agent.id)}/as-template`),
        ),
      ),
    ])
    return {
      team: found.team,
      agents: found.policy.members,
      drafts,
      chat: models.chat,
      setupFallback: models.fallback.selected,
      abilities: mediaOf(models),
      profiles: profiles.map(({ id, name }) => ({ id, name })),
      teamTemplateIds: teamTemplates.map((template) => template.id),
    }
  })

export const Route = createFileRoute('/templates/teams/from/$teamId')({
  loader: async ({ params }) => {
    const data = await fetchTeam({ data: { teamId: params.teamId } })
    if (!data) throw redirect({ to: '/' })
    return data
  },
  component: SaveTeamAsTemplatePage,
})

type Slot = 'spawned' | 'new'

interface AgentChoice {
  slot: Slot
  draft: AgentDraft
}

/** A new template for an Agent, as the page would save it: its ID and what is wrong with it. */
interface Planned {
  agent: Agent
  from: AgentAsTemplate
  draft: AgentDraft
  id: string
  problems: DraftProblems
}

function SaveTeamAsTemplatePage() {
  const { team, agents, drafts, chat, setupFallback, abilities, profiles, teamTemplateIds } =
    Route.useLoaderData()
  const navigate = useNavigate()
  const [templatesTaken] = useState(() => new Set(teamTemplateIds))
  const [profilesTaken] = useState(() => new Set(profiles.map((profile) => profile.id)))
  const [name, setName] = useState(team.name)
  const [typedId, setTypedId] = useState<string | null>(null)
  const [choices, setChoices] = useState<Record<string, AgentChoice>>(() =>
    Object.fromEntries(
      agents.map((agent, at) => [
        agent.id,
        { slot: 'spawned', draft: agentDraft(drafts[at] as AgentAsTemplate) },
      ]),
    ),
  )
  const [touched, setTouched] = useState(false)
  const [tried, setTried] = useState(false)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const id = typedId ?? freeId(slugify(name), templatesTaken)
  const idProblem = !id
    ? 'Give the template an ID.'
    : templatesTaken.has(id)
      ? 'A Team template has this ID.'
      : slugProblem(id)
  const nameProblem = name.trim() ? undefined : 'A template needs a name.'

  // New templates take their IDs in the page's order: one proposed for a later Agent steps
  // around those above it.
  const planned = new Map<string, Planned>()
  const newAbove = new Set<string>()
  agents.forEach((agent, at) => {
    const choice = choices[agent.id]
    if (choice?.slot !== 'new') return
    const from = drafts[at] as AgentAsTemplate
    const agentId = draftId(choice.draft, new Set([...profilesTaken, ...newAbove]), id)
    planned.set(agent.id, {
      agent,
      from,
      draft: choice.draft,
      id: agentId,
      problems: draftProblems(choice.draft, agentId, profilesTaken, newAbove),
    })
    newAbove.add(agentId)
  })
  const ready =
    !idProblem && !nameProblem && [...planned.values()].every((plan) => draftReady(plan.problems))

  /** Every change goes through here: the page then has something to lose. */
  function touch() {
    setTouched(true)
    setError(null)
  }
  const changeDraft = (agentId: string) => (update: (current: AgentDraft) => AgentDraft) => {
    touch()
    setChoices((current) => {
      const choice = current[agentId]
      return choice
        ? { ...current, [agentId]: { ...choice, draft: update(choice.draft) } }
        : current
    })
  }
  const chooseSlot = (agentId: string, slot: Slot) => {
    touch()
    setChoices((current) => {
      const choice = current[agentId]
      return choice ? { ...current, [agentId]: { ...choice, slot } } : current
    })
  }

  async function save(event: FormEvent) {
    event.preventDefault()
    setTried(true)
    if (!ready || busy) return
    setBusy(true)
    setError(null)
    const newTemplates: Record<string, CreateProfileRequest> = {}
    for (const [agentId, plan] of planned) newTemplates[agentId] = draftRequest(plan.draft, plan.id)
    try {
      await api<TeamTemplate>(`/api/teams/${encodeURIComponent(team.id)}/policy/save-as-template`, {
        body: {
          id,
          name: name.trim(),
          ...(planned.size > 0 ? { newTemplates } : {}),
        } satisfies SaveTeamAsTemplateRequest,
      })
      // Nothing is left to lose: the guard lets the page go.
      flushSync(() => setDone(true))
      await navigate({ to: '/templates/teams/$id', params: { id } })
    } catch (cause) {
      setError(errorMessage(cause))
      setBusy(false)
    }
  }

  const submit = (event: FormEvent) => void save(event)
  const spawnedFrom = (agent: Agent) => {
    const template = profiles.find((profile) => profile.id === agent.profileId)
    return template ? templateName(template) : agent.profileId
  }

  return (
    <ManagePage
      title={`Save ${team.name} as a template`}
      description={
        <>
          A Team template holds its Agents, who may message whom, its mode and its notes about you.
          Each Agent stays on the Agent template it was spawned from unless you choose a new one
          made from it. Nothing is saved until you press Save. {team.name} stays as it is.
        </>
      }
    >
      <UnsavedChangesGuard when={touched && !done} subject="template" />
      <SetupCard
        labelledBy="from-team-template"
        icon={<LayoutTemplate className="size-5" />}
        title="Team template"
        description="What it is called in Templates."
      >
        <CardForm onSubmit={submit}>
          <div className="grid items-start gap-x-3 gap-y-4 sm:grid-cols-2">
            <TextField
              label="Template name"
              value={name}
              disabled={busy}
              required
              className="max-w-none"
              problem={tried || !name.trim() ? nameProblem : undefined}
              onChange={(value) => {
                touch()
                setName(value)
              }}
            />
            <TextField
              label="Template ID"
              value={id}
              mono
              disabled={busy}
              className="max-w-none"
              hint="Used in commands; it cannot change later."
              problem={tried || id ? (idProblem ?? undefined) : undefined}
              onChange={(value) => {
                touch()
                setTypedId(value)
              }}
            />
          </div>
        </CardForm>
      </SetupCard>

      {agents.map((agent, at) => {
        const choice = choices[agent.id]
        const plan = planned.get(agent.id)
        if (!choice) return null
        const from = drafts[at] as AgentAsTemplate
        const sections = plan
          ? agentDraftSections({
              from,
              draft: plan.draft,
              id: plan.id,
              problems: plan.problems,
              tried,
              busy,
              chat,
              setupFallback,
              abilities,
              onChange: changeDraft(agent.id),
            })
          : []
        return (
          <SetupCard
            key={agent.id}
            labelledBy={`from-team-agent-${agent.id}`}
            icon={<Bot className="size-5" />}
            title={agent.name}
            description={`Spawned from the ${spawnedFrom(agent)} template.`}
          >
            <CardForm onSubmit={submit}>
              <ChoiceCards<Slot>
                legend={`${agent.name}’s place in the template`}
                name={`slot-${agent.id}`}
                value={choice.slot}
                disabled={busy}
                onChange={(slot) => chooseSlot(agent.id, slot)}
                options={[
                  {
                    value: 'spawned',
                    label: `The ${spawnedFrom(agent)} template`,
                    hint: `The template ${agent.name} was spawned from, with ${agent.name}’s own model and reasoning. Nothing new is made.`,
                  },
                  {
                    value: 'new',
                    label: `A new template made from ${agent.name}`,
                    hint: `${agent.name} as it is now: its files, models, skills and schedules, which you choose and change below.`,
                  },
                ]}
              />
              {sections.map((section) => (
                <section
                  key={section.key}
                  aria-labelledby={`from-team-${agent.id}-${section.key}`}
                  className="grid gap-4 border-t border-border pt-5"
                >
                  <div className="flex items-start gap-3">
                    <span aria-hidden="true" className="mt-0.5 text-muted-foreground">
                      {section.icon}
                    </span>
                    <div className="min-w-0">
                      <h3
                        id={`from-team-${agent.id}-${section.key}`}
                        className="m-0 font-body text-base font-semibold text-foreground"
                      >
                        {section.title}
                        <span className="sr-only">, {agent.name}</span>
                      </h3>
                      <p className="m-0 text-sm text-muted-foreground">{section.description}</p>
                    </div>
                  </div>
                  {section.body}
                </section>
              ))}
            </CardForm>
          </SetupCard>
        )
      })}

      <SetupCard
        labelledBy="from-team-save"
        icon={<Save className="size-5" />}
        title="Save"
        description="Everything below is made together, or nothing is."
      >
        <CardBody>
          <ul className="m-0 grid list-disc gap-1.5 pl-5 text-sm text-foreground marker:text-muted-foreground">
            <li>
              The Team template <strong>{name.trim() || '(no name)'}</strong>{' '}
              <span className="font-mono text-[0.9em]">{id}</span>
            </li>
            {agents.map((agent) => {
              const plan = planned.get(agent.id)
              if (!plan) {
                return (
                  <li key={agent.id}>
                    {agent.name}: the {spawnedFrom(agent)} template, as it is
                  </li>
                )
              }
              const missing = problemWords(plan.problems)
              return (
                <li key={agent.id}>
                  {agent.name}: a new Agent template <strong>{plan.draft.name.trim()}</strong>{' '}
                  <span className="font-mono text-[0.9em]">{plan.id}</span>
                  {tried && missing.length > 0 && (
                    <span className="text-warning"> (it needs {missing.join(', ')})</span>
                  )}
                </li>
              )
            })}
          </ul>
        </CardBody>
        <CardForm onSubmit={submit}>
          {error && (
            <Notice tone="warning" role="alert" title="Nothing was saved.">
              {error}
            </Notice>
          )}
          <SaveBar
            busy={busy}
            disabled={tried && !ready}
            label="Save the Team template"
            busyLabel="Saving…"
            status={saveStatus({
              error: tried && !ready ? 'see above.' : null,
              dirty: false,
              saved: false,
              footnote: 'It opens once saved.',
            })}
          />
        </CardForm>
      </SetupCard>
    </ManagePage>
  )
}
