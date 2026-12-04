// Export and Import on Manage → Team templates: the same JSON file `bazilion team-template
// export` writes and `import` reads (`teamTemplateFile`, `teamTemplateFromFile`).

import {
  type TeamTemplate,
  type TeamTemplateInput,
  teamTemplateFile,
  teamTemplateFromFile,
} from '@bazilion/api-types'
import { useState } from 'react'
import { api, errorMessage } from '../../lib/api'
import { count } from '../../lib/manage'
import { Button } from '../Button'
import { Dialog, DialogActions } from '../Dialog'
import { FileDrop } from '../ui/form'
import { Notice } from '../ui/parts'

/** The file's text, as the CLI prints it. */
export function teamTemplateFileText(template: TeamTemplate): string {
  return `${JSON.stringify(teamTemplateFile(template), null, 2)}\n`
}

/** Save the template's file through the browser: `<id>.json`, as one would name the CLI's. */
export function exportTeamTemplate(template: TeamTemplate): void {
  const url = URL.createObjectURL(
    new Blob([teamTemplateFileText(template)], { type: 'application/json' }),
  )
  const link = document.createElement('a')
  link.href = url
  link.download = `${template.id}.json`
  document.body.append(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(url)
}

export type ImportPlan =
  | { problem: string }
  | {
      input: TeamTemplateInput & { id: string }
      /** The template of the same ID that the file replaces; null when it makes a new one. */
      replaces: TeamTemplate | null
    }

/** What importing a file's text would do, or why it cannot be imported. */
export function importPlan(text: string, templates: readonly TeamTemplate[]): ImportPlan {
  let file: unknown
  try {
    file = JSON.parse(text)
  } catch {
    return { problem: 'The file is not JSON: choose one that Export or the CLI wrote.' }
  }
  const read = teamTemplateFromFile(file)
  if ('problem' in read) {
    return { problem: `${read.problem.charAt(0).toUpperCase()}${read.problem.slice(1)}.` }
  }
  return {
    input: read.input,
    replaces: templates.find((template) => template.id === read.input.id) ?? null,
  }
}

/** Import a Team template from a file: a new one, or the one of the same ID replaced. */
export function ImportTeamTemplateDialog({
  templates,
  onClose,
  onImported,
}: {
  templates: readonly TeamTemplate[]
  onClose: () => void
  /** Called after an import; resolves once the page has the new list. */
  onImported: () => Promise<void>
}) {
  const [file, setFile] = useState<File | null>(null)
  const [plan, setPlan] = useState<ImportPlan | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const ready = plan !== null && 'input' in plan

  async function choose(chosen: File | undefined) {
    if (!chosen) return
    setFile(chosen)
    setError(null)
    setPlan(null)
    try {
      setPlan(importPlan(await chosen.text(), templates))
    } catch (cause) {
      // A file the browser cannot read: said where the file was chosen.
      setPlan({ problem: `The file cannot be read: ${errorMessage(cause)}` })
    }
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    if (!plan || !('input' in plan) || busy) return
    setBusy(true)
    setError(null)
    try {
      const { input, replaces } = plan
      if (replaces) {
        await api(`/api/team-templates/${encodeURIComponent(input.id)}`, {
          method: 'PUT',
          body: input,
        })
      } else {
        await api('/api/team-templates', { body: input })
      }
      await onImported()
      onClose()
    } catch (cause) {
      setError(errorMessage(cause))
      setBusy(false)
    }
  }

  return (
    <Dialog
      title="Import a Team template"
      description="A file Export wrote, or bazilion team-template export. A template of the same ID is replaced."
      busy={busy}
      onClose={onClose}
      className="max-w-xl"
    >
      <form onSubmit={(event) => void submit(event)} className="grid gap-4">
        <FileDrop
          label="Choose a JSON file"
          accept=".json,application/json"
          file={file}
          disabled={busy}
          onChoose={(chosen) => void choose(chosen)}
        />
        {plan && 'problem' in plan && (
          <Notice tone="warning" role="alert" title="This file cannot be imported.">
            {plan.problem}
          </Notice>
        )}
        {plan && 'input' in plan && (
          <Notice tone={plan.replaces ? 'warning' : 'neutral'}>
            <span className="font-semibold">{plan.input.name}</span> (<code>{plan.input.id}</code>):{' '}
            {count(plan.input.slots?.length ?? 0, 'Agent')},{' '}
            {count(plan.input.edges?.length ?? 0, 'connection')}.
            {plan.replaces &&
              ` It replaces the ${plan.replaces.name} template; Teams already made from it keep their Agents.`}
          </Notice>
        )}
        {error && (
          <Notice tone="warning" role="alert" title="Nothing was imported.">
            {error}
          </Notice>
        )}
        <DialogActions>
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" disabled={busy || !ready}>
            {busy
              ? 'Importing…'
              : plan && 'input' in plan && plan.replaces
                ? `Replace ${plan.replaces.name}`
                : 'Import'}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  )
}
