// A Team's settings that are set once and left: its name, where its files are and how its
// commands run in Docker, the names of its Telegram topics, a copy of the Team as a reusable
// template, and deleting it.

import { builtInTopicNameFormat, renderTopicNameFormat, type Team } from '@bazilion/api-types'
import { Link, useRouter } from '@tanstack/react-router'
import { FolderOpen, LayoutTemplate, MessagesSquare, Trash2 } from 'lucide-react'
import { type FormEvent, useState } from 'react'
import { api, errorMessage } from '../../lib/api'
import { Button } from '../Button'
import { CodingDefaultsCard } from '../CodingDefaultsCard'
import { CopyButton } from '../CopyButton'
import { UnsavedChangesGuard } from '../UnsavedChangesGuard'
import { SaveBar, saveStatus, TextField } from '../ui/form'
import { CardForm, Fact, Facts, SetupCard } from '../ui/parts'
import { DeleteTeamDialog } from './DeleteTeamDialog'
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
      <DeleteTeam team={team} />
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
  return (
    <SetupCard
      labelledBy="team-save-template"
      icon={<LayoutTemplate className="size-5" />}
      title="Save as a Team template"
      description="Its Agents, who may message whom, and its notes about you, ready to start another Team. You choose what goes in before anything is saved."
      action={
        <Link
          to="/templates/teams/from/$teamId"
          params={{ teamId: team.id }}
          className="ghost-btn no-underline"
        >
          Save as a template…
        </Link>
      }
    />
  )
}

function DeleteTeam({ team }: { team: Team }) {
  const router = useRouter()
  const [asking, setAsking] = useState(false)
  return (
    <SetupCard
      labelledBy="team-delete"
      icon={<Trash2 className="size-5" />}
      title="Delete this Team"
      description="With its Agents, its notes about you, its memory and its folder. You are shown what goes before anything does."
      action={
        <Button variant="danger" onClick={() => setAsking(true)}>
          Delete…
        </Button>
      }
    >
      {asking && (
        <DeleteTeamDialog
          team={team}
          onClose={() => setAsking(false)}
          // Its page is no more: the overview is where nothing of it is.
          onDeleted={() => router.navigate({ to: '/', search: {} })}
        />
      )}
    </SetupCard>
  )
}
