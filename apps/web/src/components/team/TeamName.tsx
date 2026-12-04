// A Team's name, which can change; its ID, which cannot (commands, addresses and its folder use
// it). The daemon refuses a name another Team has, whatever its case, as it does on making one.

import { type Team, teamNameProblem, teamNameTaken } from '@bazilion/api-types'
import { useRouter } from '@tanstack/react-router'
import { Tag } from 'lucide-react'
import { type FormEvent, useState } from 'react'
import { api, errorMessage } from '../../lib/api'
import { UnsavedChangesGuard } from '../UnsavedChangesGuard'
import { SaveBar, saveStatus, TextField } from '../ui/form'
import { CardForm, SetupCard } from '../ui/parts'
import { useWorkspaceOptional } from '../workspace/context'

/** Why `name` cannot be the Team's new name, or undefined; nothing while it is unchanged. */
export function renameProblem(
  team: Pick<Team, 'id' | 'name'>,
  name: string,
  teams: readonly Pick<Team, 'id' | 'name'>[],
): string | undefined {
  if (name.trim() === team.name) return undefined
  const problem = teamNameProblem(name)
  if (problem) return problem
  if (teamNameTaken(teams, name, team.id)) return 'Another Team has this name: choose another.'
  return undefined
}

export function TeamName({ team }: { team: Team }) {
  const router = useRouter()
  const teams = useWorkspaceOptional()?.teams ?? []
  const [name, setName] = useState(team.name)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const dirty = name.trim() !== team.name
  const problem = renameProblem(team, name, teams)

  async function save(event: FormEvent) {
    event.preventDefault()
    if (!dirty || problem || busy) return
    setBusy(true)
    setError(null)
    try {
      await api(`/api/teams/${encodeURIComponent(team.id)}`, {
        method: 'PATCH',
        body: { name: name.trim() },
      })
      await router.invalidate({ sync: true })
      setName(name.trim())
      setSaved(true)
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setBusy(false)
    }
  }

  return (
    <SetupCard
      labelledBy="team-name"
      icon={<Tag className="size-5" />}
      title="Name"
      description="What the workspace, its Agents and Telegram call this Team."
    >
      <UnsavedChangesGuard when={dirty} subject="the Team’s new name" />
      <CardForm onSubmit={(event: FormEvent) => void save(event)}>
        <TextField
          label="Name"
          value={name}
          disabled={busy}
          problem={problem}
          hint={
            <>
              Its ID, <code>{team.id}</code>, stays: commands and addresses use it.
            </>
          }
          onChange={(value) => {
            setName(value)
            setSaved(false)
            setError(null)
          }}
        />
        <SaveBar
          busy={busy}
          label="Rename"
          busyLabel="Renaming…"
          disabled={!dirty || Boolean(problem)}
          status={saveStatus({ error, dirty, saved, savedText: 'Renamed.' })}
        />
      </CardForm>
    </SetupCard>
  )
}
