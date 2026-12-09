// An Agent saved as a template (BAZ-140): what the template takes from it, chosen and edited
// before it is saved. The Agent stays as it is.

import {
  type AgentAsTemplate,
  type AgentAsTemplateSchedule,
  type CreateProfileRequest,
  type ModelsResponse,
  type ProfileSummary,
  REASONING_LEVELS,
  type ReasoningLevel,
} from '@bazilion/api-types'
import { ApiClientError } from '@bazilion/client'
import { createFileRoute, redirect, useNavigate } from '@tanstack/react-router'
import { createServerFn } from '@tanstack/react-start'
import { CalendarClock, FileCode2, Save, SlidersHorizontal, Sparkles } from 'lucide-react'
import { type FormEvent, useState } from 'react'
import { flushSync } from 'react-dom'
import { ManagePage } from '../../../../components/ManagePage'
import { MODELS_PATH, ModelMenu } from '../../../../components/ModelMenu'
import { NO_FALLBACK, setupFallbackLabel } from '../../../../components/manage/AgentTemplateCards'
import { UnsavedChangesGuard } from '../../../../components/UnsavedChangesGuard'
import {
  CheckboxRow,
  SaveBar,
  SelectField,
  SwitchRow,
  saveStatus,
  TextAreaField,
  TextField,
} from '../../../../components/ui/form'
import { MarkdownEditor } from '../../../../components/ui/MarkdownEditor'
import { CardForm, Notice, SetupCard } from '../../../../components/ui/parts'
import { api, errorMessage } from '../../../../lib/api'
import { daemonClient } from '../../../../lib/daemon-client'
import { slugify, slugProblem } from '../../../../lib/manage'
import { describeSchedule } from '../../../../lib/schedules'

const fetchDraft = createServerFn({ method: 'GET' })
  .validator((data: { agentId: string }) => data)
  .handler(async ({ data }) => {
    const client = daemonClient()
    let draft: AgentAsTemplate
    try {
      draft = await client.get<AgentAsTemplate>(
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
      draft,
      chat: models.chat,
      setupFallback: models.fallback.selected,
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

/** One of the Agent's schedules, as the template would take it. */
interface ScheduleChoice {
  /** Its place in the Agent's list, which never changes on this page. */
  key: string
  /** When it runs, in words, numbered where two run at the same times. */
  label: string
  schedule: AgentAsTemplateSchedule
  taken: boolean
  message: string
  notify: boolean
}

/** `base`, or `base-2`…: an ID no Agent template has. */
function freeId(base: string, taken: ReadonlySet<string>): string {
  if (!base || !taken.has(base)) return base
  let suffix = 2
  while (taken.has(`${base}-${suffix}`)) suffix++
  return `${base}-${suffix}`
}

function scheduleChoices(schedules: readonly AgentAsTemplateSchedule[]): ScheduleChoice[] {
  const words = schedules.map((schedule) => describeSchedule(schedule).text)
  return schedules.map((schedule, at) => {
    const text = words[at] ?? ''
    const same = words.filter((other) => other === text).length
    const nth = words.slice(0, at + 1).filter((other) => other === text).length
    return {
      key: `schedule-${at}`,
      label: same > 1 ? `${text} (${nth})` : text,
      schedule,
      // One it set for itself would reach each new Agent as yours.
      taken: !schedule.setByIt,
      message: schedule.message,
      notify: schedule.notify !== false,
    }
  })
}

function SaveAgentAsTemplatePage() {
  const { draft, chat, setupFallback, takenIds } = Route.useLoaderData()
  const [taken] = useState(() => new Set(takenIds))
  const navigate = useNavigate()
  const agent = draft.name
  const [name, setName] = useState(draft.name)
  const [id, setId] = useState('')
  const [idTouched, setIdTouched] = useState(false)
  const [model, setModel] = useState(draft.defaultModel)
  const [fallback, setFallback] = useState(draft.fallbackModel ?? '')
  const [reasoning, setReasoning] = useState<ReasoningLevel>(draft.reasoningLevel)
  // A skill the Agent wrote for itself is its own to rewrite only while nothing else names it.
  const [skills, setSkills] = useState<Set<string>>(
    () => new Set(draft.skills.filter((skill) => !skill.writtenByIt).map((skill) => skill.name)),
  )
  const [soul, setSoul] = useState(draft.files.soul)
  const [identity, setIdentity] = useState(draft.files.identity)
  const [bootstrap, setBootstrap] = useState(false)
  const [schedules, setSchedules] = useState(() => scheduleChoices(draft.schedules))
  const [touched, setTouched] = useState(false)
  const [tried, setTried] = useState(false)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const shownId = idTouched ? id : freeId(slugify(name), taken)
  const idProblem = !shownId
    ? 'Give the template an ID.'
    : taken.has(shownId)
      ? 'An Agent template has this ID.'
      : slugProblem(shownId)
  const nameProblem = name.trim() ? null : 'A template needs a name.'
  const emptyMessage = schedules.some((choice) => choice.taken && !choice.message.trim())
  const ready = !idProblem && !nameProblem && model !== '' && !emptyMessage

  /** Every change goes through here: the page then has something to lose. */
  function edit<Value>(set: (value: Value) => void): (value: Value) => void {
    return (value) => {
      setTouched(true)
      setError(null)
      set(value)
    }
  }
  const editSchedule = (index: number, change: Partial<ScheduleChoice>) =>
    edit<Partial<ScheduleChoice>>((value) =>
      setSchedules((current) =>
        current.map((choice, at) => (at === index ? { ...choice, ...value } : choice)),
      ),
    )(change)

  async function save(event: FormEvent) {
    event.preventDefault()
    setTried(true)
    if (!ready || busy) return
    setBusy(true)
    setError(null)
    try {
      await api('/api/profiles', {
        body: {
          id: shownId,
          name: name.trim(),
          defaultModel: model,
          fallbackModel: fallback || null,
          reasoningLevel: reasoning,
          skillsMode: 'selected',
          defaultSkills: [...skills],
          soul,
          identity,
          // Omitted, the daemon writes the built-in one.
          ...(bootstrap ? {} : { bootstrap: null }),
          schedules: schedules
            .filter((choice) => choice.taken)
            .map(({ schedule: { setByIt: _, ...schedule }, message, notify }) => ({
              ...schedule,
              message: message.trim(),
              notify,
            })),
        } satisfies CreateProfileRequest,
      })
      // Nothing is left to lose: the guard lets the page go.
      flushSync(() => setDone(true))
      await navigate({ to: '/templates/agents/$id', params: { id: shownId } })
    } catch (cause) {
      setError(errorMessage(cause))
      setBusy(false)
    }
  }

  const submit = (event: FormEvent) => void save(event)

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
      <SetupCard
        labelledBy="from-agent-settings"
        icon={<SlidersHorizontal className="size-5" />}
        title="Settings"
        description={`What it is called, and the models and reasoning its Agents start with: ${agent}’s, unless changed.`}
      >
        <CardForm onSubmit={submit}>
          <div className="grid items-start gap-x-3 gap-y-4 sm:grid-cols-2">
            <TextField
              label="Name"
              value={name}
              disabled={busy}
              required
              className="max-w-none"
              problem={tried || !name.trim() ? (nameProblem ?? undefined) : undefined}
              onChange={edit(setName)}
            />
            <TextField
              label="ID"
              value={shownId}
              mono
              disabled={busy}
              className="max-w-none"
              hint="Used in commands; it cannot change later."
              problem={tried || shownId ? (idProblem ?? undefined) : undefined}
              onChange={edit((value: string) => {
                setIdTouched(true)
                setId(value)
              })}
            />
            <ModelMenu
              kit
              label="Default model"
              value={model}
              models={chat}
              required
              onChange={edit(setModel)}
            />
            <ModelMenu
              kit
              label="Fallback"
              value={fallback}
              models={chat}
              inherited={{ label: setupFallbackLabel(setupFallback, chat) }}
              none={{ value: NO_FALLBACK, label: 'None', detail: 'a refused reply fails' }}
              onChange={edit(setFallback)}
            />
            <SelectField<ReasoningLevel>
              label="Reasoning"
              value={reasoning}
              options={REASONING_LEVELS.map((level) => ({ value: level, label: level }))}
              disabled={busy}
              className="max-w-none"
              onChange={edit(setReasoning)}
            />
          </div>
        </CardForm>
      </SetupCard>

      <SetupCard
        labelledBy="from-agent-skills"
        icon={<Sparkles className="size-5" />}
        title="Skills"
        description="The skills attached to each Agent it spawns."
      >
        <CardForm onSubmit={submit}>
          {draft.skills.length === 0 ? (
            <p className="m-0 text-sm text-muted-foreground">{agent} has no skills attached.</p>
          ) : (
            <fieldset className="m-0 grid min-w-0 gap-2.5 border-0 p-0">
              <legend className="sr-only">Skills it takes</legend>
              {draft.skills.map((skill) => (
                <CheckboxRow
                  key={skill.name}
                  checked={skills.has(skill.name)}
                  disabled={busy}
                  label={
                    <span className="min-w-0">
                      <span className="font-mono text-[0.9em] font-semibold">{skill.name}</span>
                      {skill.writtenByIt && (
                        <span className="text-muted-foreground">
                          {' '}
                          · {agent} wrote it for itself. A template that names it keeps {agent} from
                          rewriting it.
                        </span>
                      )}
                    </span>
                  }
                  onChange={edit((checked: boolean) =>
                    setSkills((current) => {
                      const next = new Set(current)
                      if (checked) next.add(skill.name)
                      else next.delete(skill.name)
                      return next
                    }),
                  )}
                />
              ))}
            </fieldset>
          )}
        </CardForm>
      </SetupCard>

      <SetupCard
        labelledBy="from-agent-files"
        icon={<FileCode2 className="size-5" />}
        title="Files"
        description={`${agent}’s own, as they are now. Each Agent spawned from the template gets a copy.`}
      >
        <CardForm onSubmit={submit}>
          <MarkdownEditor
            label="SOUL.md"
            value={soul}
            disabled={busy}
            rows={16}
            onChange={edit(setSoul)}
          />
          <MarkdownEditor
            label="IDENTITY.md"
            value={identity}
            disabled={busy}
            rows={8}
            onChange={edit(setIdentity)}
          />
          <SwitchRow
            label="Ask who it is in its first conversation"
            description="Adds the built-in BOOTSTRAP.md: each new Agent asks you for its name and fills in IDENTITY.md."
            checked={bootstrap}
            disabled={busy}
            onChange={edit(setBootstrap)}
          />
        </CardForm>
      </SetupCard>

      <SetupCard
        labelledBy="from-agent-schedules"
        icon={<CalendarClock className="size-5" />}
        title="Schedules"
        description="Each Agent spawned from the template starts with these, as schedules of its own."
      >
        <CardForm onSubmit={submit}>
          {schedules.length === 0 && (
            <p className="m-0 text-sm text-muted-foreground">
              {agent} has no schedules that repeat.
            </p>
          )}
          {schedules.map((choice, index) => {
            const words = choice.label
            const inSentence = `${words.charAt(0).toLowerCase()}${words.slice(1)}`
            return (
              <div key={choice.key} className="grid gap-3 rounded-xl border border-border p-3.5">
                <CheckboxRow
                  checked={choice.taken}
                  disabled={busy}
                  label={
                    <span className="min-w-0 font-semibold">
                      {words}
                      {choice.schedule.enabled === false && (
                        <span className="font-normal text-muted-foreground"> · starts paused</span>
                      )}
                      {choice.schedule.setByIt && (
                        <span className="font-normal text-muted-foreground">
                          {' '}
                          · {agent} set it for itself. Ticked, each Agent spawned from the template
                          gets it as a schedule you set.
                        </span>
                      )}
                    </span>
                  }
                  onChange={(taken) => editSchedule(index, { taken })}
                />
                {choice.taken && (
                  <>
                    <TextAreaField
                      label={`Message, ${inSentence}`}
                      value={choice.message}
                      rows={2}
                      disabled={busy}
                      problem={
                        tried && !choice.message.trim()
                          ? 'Write the message each Agent gets.'
                          : undefined
                      }
                      onChange={(message) => editSchedule(index, { message })}
                    />
                    <CheckboxRow
                      checked={choice.notify}
                      disabled={busy}
                      label={
                        <>
                          Notify my devices when each run ends
                          <span className="sr-only">, {inSentence}</span>
                        </>
                      }
                      onChange={(notify) => editSchedule(index, { notify })}
                    />
                  </>
                )}
              </div>
            )
          })}
          {draft.onceSchedules > 0 && (
            <p className="m-0 text-sm text-muted-foreground">
              {draft.onceSchedules === 1
                ? `${agent}’s one-time schedule is not offered: it is tied to its date.`
                : `${agent}’s ${draft.onceSchedules} one-time schedules are not offered: each is tied to its date.`}
            </p>
          )}
        </CardForm>
      </SetupCard>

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
