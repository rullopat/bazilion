// A Team's settings that are set once and left: its name, where its files are and how its
// commands run in Docker, the names of its Telegram topics, and a copy of the Team as a reusable
// template.

import {
  builtInTopicNameFormat,
  type ProfileSummary,
  renderTopicNameFormat,
  type SaveTeamAsTemplateRequest,
  type Team,
  type TeamPolicy,
  type TeamTemplate,
} from '@bazilion/api-types'
import { useNavigate, useRouter } from '@tanstack/react-router'
import { FolderOpen, LayoutTemplate, MessagesSquare } from 'lucide-react'
import { type FormEvent, useState } from 'react'
import { api, errorMessage } from '../../lib/api'
import { slugify, slugProblem, templateName } from '../../lib/manage'
import { useResource } from '../../lib/use-resource'
import { Button } from '../Button'
import { CodingDefaultsCard } from '../CodingDefaultsCard'
import { CopyButton } from '../CopyButton'
import { UnsavedChangesGuard } from '../UnsavedChangesGuard'
import { CheckboxRow, SaveBar, saveStatus, TextField } from '../ui/form'
import { CardForm, Fact, Facts, SetupCard } from '../ui/parts'
import { TeamName } from './TeamName'

export function TeamSettings({ team, sampleAgent }: { team: Team; sampleAgent: string }) {
  return (
    <div className="grid gap-5">
      <TeamName team={team} />
      <SetupCard
        labelledBy="team-workspace"
        icon={<FolderOpen className="size-5" />}
        title="Workspace"
        description="Where this Team’s Agents read and write files."
      >
        <Facts>
          <Fact label="Folder">
            <span className="flex min-w-0 items-center gap-1.5">
              <code className="min-w-0 break-all font-mono text-sm">{team.path}</code>
              <CopyButton value={team.path} ariaLabel="Copy the folder" title="Copy the folder" />
            </span>
          </Fact>
        </Facts>
        <CodingDefaultsCard teamId={team.id} />
      </SetupCard>
      <TopicNames team={team} sampleAgent={sampleAgent} />
      <SaveAsTemplate team={team} />
    </div>
  )
}

function TopicNames({ team, sampleAgent }: { team: Team; sampleAgent: string }) {
  const router = useRouter()
  const [format, setFormat] = useState(team.telegramTopicNameFormat ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const trimmed = format.trim()
  const dirty = (team.telegramTopicNameFormat ?? '') !== format
  const problem =
    trimmed && !trimmed.includes('{agent.name}')
      ? 'Put {agent.name} in it, so each member’s topic has its own name.'
      : undefined
  // What the daemon names topics by when the field is empty, which the empty field shows.
  const builtIn = builtInTopicNameFormat(team.id)
  const preview = renderTopicNameFormat(trimmed || builtIn, {
    agentName: sampleAgent,
    teamName: team.name,
    teamSlug: team.id,
  })

  async function save(clear: boolean) {
    setBusy(true)
    setError(null)
    try {
      await api(`/api/teams/${encodeURIComponent(team.id)}/topic-format`, {
        method: 'PUT',
        body: { format: clear ? null : format },
      })
      if (clear) setFormat('')
      await router.invalidate({ sync: true })
      setSaved(true)
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setBusy(false)
    }
  }

  return (
    <SetupCard
      labelledBy="team-topic-names"
      icon={<MessagesSquare className="size-5" />}
      title="Telegram topic names"
      description="What each member’s forum topic is called in the Telegram group."
    >
      <UnsavedChangesGuard when={dirty} subject="topic name changes" />
      <CardForm
        onSubmit={(event: FormEvent) => {
          event.preventDefault()
          void save(false)
        }}
      >
        <TextField
          label="Topic name"
          value={format}
          mono
          disabled={busy}
          placeholder={builtIn}
          problem={problem}
          hint={
            <>
              Empty: the built-in name, <code>{builtIn}</code>. Use <code>{'{agent.name}'}</code>,{' '}
              <code>{'{team.name}'}</code> and <code>{'{team.slug}'}</code>. Saving renames the
              topics you have not renamed in Telegram yourself.
            </>
          }
          onChange={(value) => {
            setFormat(value)
            setSaved(false)
          }}
        />
        <p className="m-0 text-sm text-muted-foreground">
          {sampleAgent}’s topic would read{' '}
          <span className="font-semibold text-foreground">{preview}</span>.
        </p>
        <SaveBar
          busy={busy}
          disabled={!dirty || trimmed.length === 0 || Boolean(problem)}
          status={saveStatus({ error, dirty, saved })}
          extra={
            team.telegramTopicNameFormat && (
              <Button variant="ghost" onClick={() => void save(true)} disabled={busy}>
                Use the built-in name
              </Button>
            )
          }
        />
      </CardForm>
    </SetupCard>
  )
}

function SaveAsTemplate({ team }: { team: Team }) {
  const navigate = useNavigate()
  const [name, setName] = useState(`${team.name} template`)
  const [id, setId] = useState('')
  const [idTouched, setIdTouched] = useState(false)
  // Each Agent becomes a template of its own as it is, unless ticked off: then its slot names
  // the template it was spawned from (BAZ-140).
  const [kept, setKept] = useState<ReadonlySet<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const shownId = idTouched ? id : slugify(name)
  const idProblem = shownId ? slugProblem(shownId) : null
  const members = useResource(
    async (signal) => {
      const [policy, templates] = await Promise.all([
        api<TeamPolicy>(`/api/teams/${encodeURIComponent(team.id)}/policy`, { signal }),
        api<ProfileSummary[]>('/api/profiles', { signal }),
      ])
      return { agents: policy.members, templates }
    },
    [team.id],
  )

  async function save(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const template = await api<TeamTemplate>(
        `/api/teams/${encodeURIComponent(team.id)}/policy/save-as-template`,
        {
          body: {
            id: shownId,
            name: name.trim(),
            ...(kept.size > 0 ? { keepTemplates: [...kept] } : {}),
          } satisfies SaveTeamAsTemplateRequest,
        },
      )
      await navigate({ to: '/templates/teams/$id', params: { id: template.id } })
    } catch (cause) {
      setError(errorMessage(cause))
      setBusy(false)
    }
  }

  return (
    <SetupCard
      labelledBy="team-save-template"
      icon={<LayoutTemplate className="size-5" />}
      title="Save as a Team template"
      description="Its Agents as they are, who may message whom, and its notes about you, ready to start another Team."
    >
      <CardForm onSubmit={(event) => void save(event)}>
        <div className="grid items-start gap-x-3 gap-y-4 sm:grid-cols-2">
          <TextField
            label="Template name"
            value={name}
            disabled={busy}
            className="max-w-none"
            onChange={setName}
          />
          <TextField
            label="ID"
            value={shownId}
            mono
            disabled={busy}
            className="max-w-none"
            hint="Used in commands; it cannot change later."
            problem={idProblem ?? undefined}
            onChange={(value) => {
              setIdTouched(true)
              setId(value)
            }}
          />
        </div>
        {members.data && members.data.agents.length > 0 && (
          <fieldset className="m-0 grid min-w-0 gap-2.5 border-0 p-0">
            <legend className="mb-2 p-0 text-sm font-semibold text-foreground">Its Agents</legend>
            <p className="m-0 text-xs text-muted-foreground">
              A ticked Agent becomes an Agent template of its own, as it is: its files, models,
              skills and schedules. An Agent left unticked is the template it was spawned from.
            </p>
            {members.data.agents.map((agent) => {
              const from = members.data?.templates.find((entry) => entry.id === agent.profileId)
              const taken = !kept.has(agent.id)
              return (
                <CheckboxRow
                  key={agent.id}
                  checked={taken}
                  disabled={busy}
                  label={
                    <span className="min-w-0">
                      <span className="font-semibold">{agent.name}</span>
                      <span className="text-muted-foreground">
                        {' '}
                        ·{' '}
                        {taken
                          ? 'a new template made from it'
                          : `the ${from ? templateName(from) : agent.profileId} template`}
                      </span>
                    </span>
                  }
                  onChange={(checked) =>
                    setKept((current) => {
                      const next = new Set(current)
                      if (checked) next.delete(agent.id)
                      else next.add(agent.id)
                      return next
                    })
                  }
                />
              )
            })}
          </fieldset>
        )}
        {members.error && (
          <p role="alert" className="m-0 text-sm text-warning">
            Its Agents could not be loaded: {members.error}
          </p>
        )}
        <SaveBar
          busy={busy}
          disabled={!name.trim() || !shownId || Boolean(idProblem)}
          label="Save as a template"
          busyLabel="Saving…"
          status={saveStatus({ error, dirty: false, saved: false })}
        />
      </CardForm>
    </SetupCard>
  )
}
