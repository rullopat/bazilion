// Deleting a Team. What goes with it is said first, its Agents by name, the archived ones too;
// only those shown are deleted, since the daemon refuses once they are no longer the Team's.

import type { Agent, DeleteTeamRequest, Team } from '@bazilion/api-types'
import { useState } from 'react'
import { ApiError, api, errorMessage } from '../../lib/api'
import { useResource } from '../../lib/use-resource'
import { AgentAvatar } from '../AgentAvatar'
import { Button } from '../Button'
import { Dialog, DialogActions } from '../Dialog'

/** "its Agent", "its 3 Agents". */
const theirs = (count: number) => (count === 1 ? 'its Agent' : `its ${count} Agents`)

export function DeleteTeamDialog({
  team,
  onClose,
  onDeleted,
}: {
  team: Team
  onClose: () => void
  /** The Team is gone: its caller goes where it is not, or reads its lists again. */
  onDeleted: (team: Team) => void | Promise<void>
}) {
  // Read when the dialog opens: the list beside it holds no archived Agent, and may be a while old.
  const all = useResource(
    (signal) => api<Agent[]>('/api/agents?includeArchived=true', { signal }),
    [team.id],
  )
  const members = all.data?.filter((agent) => agent.teamId === team.id)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function confirm() {
    if (!members) return
    setBusy(true)
    setError(null)
    try {
      const body: DeleteTeamRequest = { agents: members.map((agent) => agent.id) }
      await api(`/api/teams/${encodeURIComponent(team.id)}`, { method: 'DELETE', body })
      await onDeleted(team)
      onClose()
    } catch (cause) {
      // Its Agents are other ones now: show them as they are before anything is asked again.
      const changed = cause instanceof ApiError && cause.code === 'team_agents_changed'
      setError(
        changed
          ? `The Agents of ${team.name} changed while this was open, so nothing was deleted. The list above shows them as they are now.`
          : errorMessage(cause),
      )
      setBusy(false)
      if (changed) void all.reload()
    }
  }

  const count = members?.length ?? 0
  return (
    <Dialog
      busy={busy}
      onClose={onClose}
      title={count > 0 ? `Delete ${team.name} and ${theirs(count)}?` : `Delete ${team.name}?`}
      description={
        <div className="grid gap-3">
          {members === undefined ? (
            <p className="m-0">{all.error ?? 'Looking at its Agents…'}</p>
          ) : (
            count > 0 && (
              <>
                <p className="m-0">
                  {count === 1 ? 'This Agent is' : 'These Agents are'} deleted with it, with{' '}
                  {count === 1 ? 'its' : 'their'} conversations, messages, schedules and private
                  files:
                </p>
                <ul
                  aria-label={`Agents of ${team.name}`}
                  className="m-0 grid max-h-52 list-none gap-1.5 overflow-y-auto rounded-md border border-border bg-muted/40 p-2"
                >
                  {members.map((agent) => (
                    <li key={agent.id} className="flex min-w-0 items-center gap-2">
                      <AgentAvatar identity={agent.identity} size={22} />
                      <span className="min-w-0 truncate font-semibold text-foreground">
                        {agent.name}
                      </span>
                      {agent.status === 'archived' && (
                        <span className="shrink-0 text-xs text-muted-foreground">archived</span>
                      )}
                    </li>
                  ))}
                </ul>
              </>
            )
          )}
          <p className="m-0">
            The Team’s notes about you, its memory, the files saved for it and its folder in the
            Bazilion home go{count > 0 ? ' too' : ''}. A project folder it links to is kept.
          </p>
          <p className="m-0 font-semibold text-foreground">This cannot be undone.</p>
        </div>
      }
      className="max-w-md"
    >
      {error && (
        <p role="alert" className="rounded-md bg-danger/10 px-3 py-2 text-sm text-danger">
          {error}
        </p>
      )}
      <DialogActions>
        <Button variant="ghost" disabled={busy} onClick={onClose}>
          Cancel
        </Button>
        <Button
          variant="danger"
          disabled={busy || members === undefined}
          onClick={() => void confirm()}
        >
          {busy
            ? 'Deleting…'
            : count > 0
              ? `Delete the Team and ${theirs(count)}`
              : 'Delete the Team'}
        </Button>
      </DialogActions>
    </Dialog>
  )
}
