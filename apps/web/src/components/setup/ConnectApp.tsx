// Connecting an app your Agents work in: a common one (Microsoft 365, Google Workspace, Slack,
// Notion), each a third-party MCP server run on this computer that asks only for what it needs, or
// any other by its command or its address.

import {
  type McpPreset,
  type McpServer,
  type McpServerInput,
  presetServer,
} from '@bazilion/api-types'
import { ExternalLink } from 'lucide-react'
import { useState } from 'react'
import { api, errorMessage } from '../../lib/api'
import { EMPTY_MCP_DRAFT, type McpDraft, mcpServerForm, nameProblem } from '../../lib/mcp-form'
import { Button } from '../Button'
import { DialogActions } from '../Dialog'
import { CheckboxRow, ChoiceCards, SecretField, TextField } from '../ui/form'
import { Notice } from '../ui/parts'

/** `base`, or `base_2`…: a name no app has. */
function freeName(base: string, taken: readonly string[]): string {
  let name = base
  for (let suffix = 2; taken.includes(name); suffix++) name = `${base}_${suffix}`
  return name
}

/** A common app: asks only for what it needs. */
export function ConnectPreset({
  preset,
  taken,
  onAdded,
}: {
  preset: McpPreset
  taken: readonly string[]
  /** Told the new app's id. */
  onAdded: (id: string) => Promise<void>
}) {
  const [name, setName] = useState(() => freeName(preset.id, taken))
  const [values, setValues] = useState<Record<string, string>>({})
  const [chosen, setChosen] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const made = presetServer(preset, { name, chosen, values })
  const problem = nameProblem(name.trim(), taken)
  const missing = preset.fields.filter((field) => !values[field.name]?.trim())

  async function add(event: React.FormEvent) {
    event.preventDefault()
    if (problem || missing.length > 0) return
    setBusy(true)
    setError(null)
    try {
      const body: McpServerInput = {
        name: made.name,
        transport: 'stdio',
        command: made.command,
        args: made.args,
        env: made.env,
      }
      const { server } = await api<{ server: McpServer }>('/api/mcp-servers', { body })
      await onAdded(server.id)
    } catch (cause) {
      setError(errorMessage(cause))
      setBusy(false)
    }
  }

  return (
    <form onSubmit={(event) => void add(event)} className="grid gap-4">
      <p className="m-0 text-sm text-mocha">{preset.signIn}</p>
      {preset.needs && (
        <p className="m-0 text-sm text-mocha">
          Needs on this computer: <strong className="text-foreground">{preset.needs}</strong>
        </p>
      )}
      {preset.caveat && <Notice tone="warning">{preset.caveat}</Notice>}
      {preset.fields.map((field) =>
        field.secret ? (
          <SecretField
            key={field.name}
            label={field.label}
            saved={false}
            value={values[field.name] ?? ''}
            hint={field.hint}
            disabled={busy}
            onChange={(value) => setValues((current) => ({ ...current, [field.name]: value }))}
          />
        ) : (
          <TextField
            key={field.name}
            label={field.label}
            value={values[field.name] ?? ''}
            hint={field.hint}
            mono
            disabled={busy}
            className="max-w-none"
            onChange={(value) => setValues((current) => ({ ...current, [field.name]: value }))}
          />
        ),
      )}
      {preset.options.map((option) => (
        <div key={option.id}>
          <CheckboxRow
            label={option.label}
            checked={chosen.includes(option.id)}
            disabled={busy}
            onChange={(checked) =>
              setChosen((current) =>
                checked ? [...current, option.id] : current.filter((id) => id !== option.id),
              )
            }
          />
          <p className="m-0 mt-1 pl-7 text-xs text-muted-foreground">{option.hint}</p>
        </div>
      ))}
      <TextField
        label="Name"
        value={name}
        mono
        disabled={busy}
        hint="Its tools are named mcp__<name>__<tool>."
        problem={problem}
        className="max-w-none"
        onChange={setName}
      />
      <p className="m-0 text-xs text-muted-foreground">
        It runs <code>{[made.command, ...made.args].join(' ')}</code>.{' '}
        <a
          href={preset.guide}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-0.5"
        >
          Its guide
          <ExternalLink className="size-3" aria-hidden="true" />
        </a>
      </p>
      {error && (
        <Notice tone="warning" role="alert" title="It was not added.">
          {error}
        </Notice>
      )}
      <DialogActions>
        <Button
          variant="primary"
          type="submit"
          disabled={busy || problem !== undefined || missing.length > 0}
        >
          {busy ? 'Connecting…' : `Connect ${preset.title}`}
        </Button>
      </DialogActions>
    </form>
  )
}

const TRANSPORTS = [
  {
    value: 'stdio',
    label: 'A command',
    hint: 'Bazilion runs it on this computer, and talks to it there.',
  },
  { value: 'http', label: 'An address', hint: 'It runs elsewhere, and Bazilion calls it.' },
] as const

/** Any MCP server: a command Bazilion starts, or an address it calls. */
export function ConnectOtherApp({
  taken,
  onAdded,
}: {
  taken: readonly string[]
  /** Told the new app's id. */
  onAdded: (id: string) => Promise<void>
}) {
  const [draft, setDraft] = useState<McpDraft>(EMPTY_MCP_DRAFT)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const form = mcpServerForm(draft)
  const used = draft.name.trim() ? nameProblem(draft.name.trim(), taken) : undefined
  const edit = (change: Partial<McpDraft>) => {
    setError(null)
    setDraft((current) => ({ ...current, ...change }))
  }

  async function add(event: React.FormEvent) {
    event.preventDefault()
    if (!form.body || used || busy) return
    setBusy(true)
    setError(null)
    try {
      const { server } = await api<{ server: McpServer }>('/api/mcp-servers', { body: form.body })
      await onAdded(server.id)
    } catch (cause) {
      setError(errorMessage(cause))
      setBusy(false)
    }
  }

  return (
    <form onSubmit={(event) => void add(event)} className="grid gap-4">
      <p className="m-0 text-sm text-mocha">
        Any server of the Model Context Protocol (MCP): its tools are then offered to every Agent.
      </p>
      <ChoiceCards
        legend="How it is reached"
        name="app-transport"
        value={draft.transport}
        options={TRANSPORTS}
        disabled={busy}
        onChange={(transport) => edit({ transport })}
      />
      <TextField
        label="Name"
        value={draft.name}
        disabled={busy}
        placeholder="files"
        mono
        className="max-w-none"
        hint="Its tools are named mcp__<name>__<tool>: a short one leaves room for theirs."
        problem={used}
        onChange={(name) => edit({ name })}
      />
      {draft.transport === 'stdio' ? (
        <>
          <TextField
            label="Command"
            value={draft.command}
            disabled={busy}
            placeholder="npx"
            mono
            className="max-w-none"
            onChange={(command) => edit({ command })}
          />
          <TextField
            label="Arguments"
            value={draft.args}
            disabled={busy}
            placeholder="-y @modelcontextprotocol/server-filesystem /srv/data"
            mono
            className="max-w-none"
            hint="Separated by spaces. Its keys and variables are given to it on its page, once it is added."
            onChange={(args) => edit({ args })}
          />
        </>
      ) : (
        <>
          <TextField
            label="Address"
            value={draft.url}
            disabled={busy}
            placeholder="https://mcp.example.com/mcp"
            mono
            inputMode="url"
            className="max-w-none"
            problem={form.problems.url}
            onChange={(url) => edit({ url })}
          />
          <SecretField
            label="Bearer token (optional)"
            saved={false}
            value={draft.token}
            disabled={busy}
            onChange={(token) => edit({ token })}
          />
        </>
      )}
      {error && (
        <Notice tone="warning" role="alert" title="It was not added.">
          {error}
        </Notice>
      )}
      <DialogActions>
        {form.missing && (
          <p role="status" className="m-0 mr-auto self-center text-sm text-muted-foreground">
            {form.missing}
          </p>
        )}
        <Button variant="primary" type="submit" disabled={busy || !form.body || used !== undefined}>
          {busy ? 'Connecting…' : 'Connect'}
        </Button>
      </DialogActions>
    </form>
  )
}
