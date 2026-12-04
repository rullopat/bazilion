import { type Team, type TeamTemplate, teamNameProblem, teamNameTaken } from '@bazilion/api-types'
import { useState } from 'react'
import { api, errorMessage } from '../lib/api'
import { count, slugify, slugProblem } from '../lib/manage'
import { MODE_SENTENCE } from '../lib/team-policy'
import { Button } from './Button'
import { Dialog, DialogActions } from './Dialog'
import { ChoiceCards, SelectField, SwitchRow, TextField } from './ui/form'
import { Notice } from './ui/parts'

type Target = 'new' | 'existing'

/** Use a Team template: add its Agents and connections to a new Team or one that exists. */
export function SpawnTeamModal({
  template,
  teams,
  initialTeamId = '',
  onClose,
  onSpawned,
}: {
  template: TeamTemplate
  teams: Team[]
  /** Offers this Team first, as the Team tab does for its own Team. */
  initialTeamId?: string
  onClose: () => void
  onSpawned: (teamSlug: string) => void
}) {
  const known = teams.some((team) => team.id === initialTeamId)
  const [target, setTarget] = useState<Target>(known ? 'existing' : 'new')
  const [existing, setExisting] = useState(known ? initialTeamId : (teams[0]?.id ?? ''))
  // The new Team is named as Create a Team names one: its name, and the ID made from it until the
  // ID is typed in itself.
  const [newName, setNewName] = useState(template.name)
  const [newId, setNewId] = useState(known ? '' : initialTeamId)
  const [idTouched, setIdTouched] = useState(!known && initialTeamId !== '')
  const [userMd, setUserMd] = useState(template.userMd ?? '')
  const [readsAboutYou, setReadsAboutYou] = useState(template.readsAboutYou)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const shownId = idTouched ? newId : slugify(newName)
  const teamId = target === 'existing' ? existing : shownId.trim()
  const idProblem =
    target === 'new'
      ? (slugProblem(teamId) ??
        (teams.some((team) => team.id === teamId)
          ? 'A Team with this ID exists: choose it under “A Team that exists”.'
          : !teamId && newName.trim()
            ? 'The name has no letters or digits to make an ID from: type one.'
            : undefined))
      : undefined
  const nameProblem =
    target === 'new' && newName.trim()
      ? (teamNameProblem(newName) ??
        (teamNameTaken(teams, newName) ? 'Another Team has this name: choose another.' : undefined))
      : undefined
  const ready = teamId !== '' && !idProblem && !nameProblem && template.slots.length > 0

  async function spawn(event: React.FormEvent) {
    event.preventDefault()
    if (!ready || busy) return
    setBusy(true)
    setError(null)
    try {
      await api(`/api/team-templates/${encodeURIComponent(template.id)}/spawn`, {
        // Left out when unchanged, so the daemon starts from the template's own.
        body: {
          teamId,
          // A name left blank is the ID, as when a Team is created.
          ...(target === 'new' && newName.trim() ? { teamName: newName.trim() } : {}),
          ...(target === 'new' && userMd !== (template.userMd ?? '') ? { userMd } : {}),
          // Always said for a new Team: what the dialog shows, not what the template says now.
          ...(target === 'new' ? { readsAboutYou } : {}),
        },
      })
      onSpawned(teamId)
    } catch (cause) {
      setError(errorMessage(cause))
      setBusy(false)
    }
  }

  return (
    <Dialog
      title={`Use ${template.name}`}
      description={`Creates ${count(template.slots.length, 'Agent')} and ${count(template.edges.length, 'connection')} between them.`}
      busy={busy}
      onClose={onClose}
      className="max-w-xl"
    >
      <form onSubmit={(event) => void spawn(event)} className="grid gap-4">
        <ChoiceCards
          legend="Into"
          name="spawn-team-target"
          value={target}
          disabled={busy}
          options={[
            {
              value: 'new',
              label: 'A new Team',
              hint: `${MODE_SENTENCE[template.policyMode]}, as in the template.`,
            },
            {
              value: 'existing',
              label: 'A Team that exists',
              hint: 'The Agents join it; it keeps its own messaging rules.',
            },
          ]}
          onChange={setTarget}
        />
        {target === 'new' ? (
          <>
            <div className="grid items-start gap-x-3 gap-y-4 sm:grid-cols-2">
              <TextField
                label="Name"
                value={newName}
                disabled={busy}
                placeholder="Launch"
                className="max-w-none"
                problem={nameProblem}
                onChange={setNewName}
              />
              <TextField
                label="ID"
                value={shownId}
                disabled={busy}
                placeholder="launch"
                mono
                className="max-w-none"
                hint="Used in commands and addresses; it cannot change later."
                problem={idProblem}
                onChange={(value) => {
                  setIdTouched(true)
                  setNewId(value)
                }}
              />
            </div>
            <div>
              <label
                htmlFor="spawn-team-user-md"
                className="m-0 text-sm font-semibold text-foreground"
              >
                About you in this Team
              </label>
              <textarea
                id="spawn-team-user-md"
                rows={4}
                value={userMd}
                disabled={busy}
                onChange={(event) => setUserMd(event.target.value)}
                className="mt-1.5 font-mono text-sm leading-[1.55]"
              />
              <span className="mt-1 block text-xs text-muted-foreground">
                What holds in the new Team only. It starts from the template’s.
              </span>
            </div>
            <SwitchRow
              label="Read About you"
              description="Its Agents are told About you, which every Team shares. It starts as the template says."
              checked={readsAboutYou}
              disabled={busy}
              onChange={setReadsAboutYou}
            />
          </>
        ) : (
          <SelectField
            label="Team"
            value={existing}
            options={teams.map((team) => ({ value: team.id, label: team.name }))}
            disabled={busy}
            className="max-w-none"
            onChange={setExisting}
          />
        )}
        {template.slots.length === 0 && (
          <Notice tone="warning">This template has no Agents yet: add some to it first.</Notice>
        )}
        {error && (
          <Notice tone="warning" role="alert" title="The Agents were not added.">
            {error}
          </Notice>
        )}
        <DialogActions>
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" disabled={busy || !ready}>
            {busy ? 'Adding…' : `Add ${count(template.slots.length, 'Agent')}`}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  )
}
