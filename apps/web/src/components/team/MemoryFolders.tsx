// What each folder of a Team's memory holds: said once here (or by an Agent with memory_folder),
// and given with every search hit in the folder. `bazilion memory folder` does the same.

import type { DescribeMemoryFolderRequest, MemoryFolder } from '@bazilion/api-types'
import { FolderOpen, Plus } from 'lucide-react'
import { type FormEvent, useState } from 'react'
import { api, errorMessage } from '../../lib/api'
import { useResource } from '../../lib/use-resource'
import { Button } from '../Button'
import { SaveBar, saveStatus, TextField } from '../ui/form'
import { CardEmpty, CardForm, CardList, ListRow, Notice, SetupCard } from '../ui/parts'

interface Draft {
  /** The folder described, or none for a new description. */
  editing: string | null
  path: string
  description: string
}

export function MemoryFolders({ teamId }: { teamId: string }) {
  const base = `/api/teams/${encodeURIComponent(teamId)}/memory-folders`
  const data = useResource((signal) => api<MemoryFolder[]>(base, { signal }), [base])
  const folders = data.data ?? []
  const [draft, setDraft] = useState<Draft | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const original = folders.find((folder) => folder.path === draft?.editing)?.description ?? ''
  const dirty =
    draft !== null &&
    (draft.editing === null
      ? draft.path.trim() !== '' || draft.description.trim() !== ''
      : draft.description !== original)

  async function describe(path: string, description: string | null) {
    setBusy(true)
    setError(null)
    try {
      const body: DescribeMemoryFolderRequest = { path, description }
      await api<MemoryFolder[]>(base, { method: 'PUT', body })
      setDraft(null)
      await data.reload()
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setBusy(false)
    }
  }

  function save(event: FormEvent) {
    event.preventDefault()
    if (!draft) return
    void describe(draft.editing ?? draft.path, draft.description.trim() || null)
  }

  return (
    <SetupCard
      labelledBy="team-memory-folders"
      icon={<FolderOpen className="size-5" />}
      title="Folders"
      description="Say what a folder holds: every search hit in it says so too."
      action={
        draft === null && (
          <Button
            variant="ghost"
            onClick={() => setDraft({ editing: null, path: '', description: '' })}
          >
            <Plus className="size-4" aria-hidden="true" />
            Describe a folder
          </Button>
        )
      }
    >
      {(error || data.error) && (
        <div className="border-t border-border px-4 py-3 sm:px-5">
          <Notice role="alert" title="That did not work.">
            {error ?? data.error}
          </Notice>
        </div>
      )}
      {draft !== null ? (
        <CardForm onSubmit={save}>
          {draft.editing === null ? (
            <TextField
              label="Folder"
              value={draft.path}
              mono
              disabled={busy}
              placeholder="recipes/"
              hint="A folder of the notes, such as recipes/; / is the whole memory."
              onChange={(path) => setDraft({ ...draft, path })}
            />
          ) : (
            <span className="font-mono text-sm text-foreground">{draft.editing}</span>
          )}
          <TextField
            label="What it holds"
            value={draft.description}
            disabled={busy}
            placeholder="Dishes we cooked and liked, one note each"
            onChange={(description) => setDraft({ ...draft, description })}
          />
          <SaveBar
            busy={busy}
            disabled={
              !dirty || !draft.description.trim() || (draft.editing === null && !draft.path.trim())
            }
            status={saveStatus({ dirty, saved: false })}
            extra={
              <Button variant="ghost" disabled={busy} onClick={() => setDraft(null)}>
                Cancel
              </Button>
            }
          />
        </CardForm>
      ) : folders.length === 0 ? (
        <CardEmpty title="No folder is described">
          A description tells whoever finds a note what kind of note it is.
        </CardEmpty>
      ) : (
        <CardList className="border-t border-border">
          {folders.map((folder) => (
            <ListRow
              key={folder.path}
              title={<span className="font-mono text-sm">{folder.path}</span>}
              meta={folder.description}
              actions={
                <>
                  <Button
                    variant="ghost"
                    aria-label={`Edit what ${folder.path} holds`}
                    onClick={() =>
                      setDraft({
                        editing: folder.path,
                        path: folder.path,
                        description: folder.description,
                      })
                    }
                  >
                    Edit
                  </Button>
                  <Button
                    variant="ghost"
                    disabled={busy}
                    aria-label={`Remove what ${folder.path} holds`}
                    onClick={() => void describe(folder.path, null)}
                  >
                    Remove
                  </Button>
                </>
              }
            />
          ))}
        </CardList>
      )}
    </SetupCard>
  )
}
