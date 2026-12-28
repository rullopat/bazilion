// The Agents and templates on an ability's page: what each follows or chose, and the dialog that
// changes it.

import { Users } from 'lucide-react'
import { memo, type ReactNode, useMemo, useState } from 'react'
import { errorMessage } from '../../lib/api'
import { matchesText } from '../../lib/web-services'
import { Button } from '../Button'
import { Dialog, DialogActions } from '../Dialog'
import {
  CardList,
  CardToolbar,
  GroupHeader,
  ListRow,
  Notice,
  SearchField,
  SetupCard,
} from '../ui/parts'

export interface Chooser {
  kind: 'template' | 'agent'
  id: string
  name: string
  /** What it has now, in a line. */
  text: string
  /** It chose for itself. */
  own: boolean
  /** An Agent's Team: two Teams may each have an Agent of one name. */
  team?: string
}

export function WhoChoosesCard({
  who,
  description,
  onChange,
}: {
  who: readonly Chooser[]
  description: string
  /** The same function at every render: a key typed in the search then draws no row that stays. */
  onChange: (kind: Chooser['kind'], id: string) => void
}) {
  const [query, setQuery] = useState('')
  const shown = useMemo(
    () => who.filter((entry) => matchesText([entry.name, entry.team, entry.text], query)),
    [who, query],
  )
  const group = (kind: Chooser['kind'], title: string) => {
    const entries = shown.filter((entry) => entry.kind === kind)
    // Those that chose come first: they are what differs from the default.
    const ordered = [
      ...entries.filter((entry) => entry.own),
      ...entries.filter((entry) => !entry.own),
    ]
    return (
      ordered.length > 0 && (
        <>
          <GroupHeader title={title} />
          <CardList aria-label={title}>
            {ordered.map((entry) => (
              <WhoRow key={entry.id} {...entry} onChange={onChange} />
            ))}
          </CardList>
        </>
      )
    )
  }
  if (who.length === 0) return null
  return (
    <SetupCard
      labelledBy="ability-who"
      icon={<Users className="size-5" />}
      title="Templates and Agents"
      description={description}
    >
      <CardToolbar>
        <SearchField
          label="Search templates and Agents"
          placeholder="Search by name or model"
          value={query}
          onChange={setQuery}
          className="flex-1"
        />
      </CardToolbar>
      {group('template', 'Agent templates')}
      {group('agent', 'Agents')}
      {shown.length === 0 && (
        <p className="m-0 border-t border-border px-4 py-4 text-sm text-muted-foreground sm:px-5">
          No template or Agent matches “{query}”.
        </p>
      )}
    </SetupCard>
  )
}

const WhoRow = memo(function WhoRow({
  kind,
  id,
  name,
  text,
  team,
  onChange,
}: Chooser & { onChange: (kind: Chooser['kind'], id: string) => void }) {
  return (
    <ListRow
      inline
      title={name}
      meta={
        <>
          {team && <span>{team}</span>}
          <span>{text}</span>
        </>
      }
      actions={
        <Button
          variant="ghost"
          aria-label={`Change the models of ${name}`}
          onClick={() => onChange(kind, id)}
        >
          Change
        </Button>
      }
    />
  )
})

/** The dialog that changes what one Agent or template has. */
export function ChoiceDialog({
  title,
  description,
  dirty,
  onSave,
  onClose,
  children,
}: {
  title: string
  description: string
  dirty: boolean
  /** Saves; resolves once the page has the new state. */
  onSave: () => Promise<void>
  onClose: () => void
  children: ReactNode
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  async function save() {
    setBusy(true)
    setError(null)
    try {
      await onSave()
      onClose()
    } catch (cause) {
      setError(errorMessage(cause))
      setBusy(false)
    }
  }
  return (
    <Dialog title={title} description={description} busy={busy} onClose={onClose}>
      {children}
      {error && (
        <Notice tone="warning" role="alert" title="Nothing was saved.">
          {error}
        </Notice>
      )}
      <DialogActions>
        <Button variant="ghost" disabled={busy} onClick={onClose}>
          Cancel
        </Button>
        <Button variant="primary" disabled={busy || !dirty} onClick={() => void save()}>
          {busy ? 'Saving…' : 'Save'}
        </Button>
      </DialogActions>
    </Dialog>
  )
}
