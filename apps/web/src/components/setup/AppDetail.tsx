// An app your Agents work in (an MCP server), on a page of its own: how it is and signing in to it
// again, its tools and which ask first, its settings, and Delete.

import {
  MCP_TOOL_NAME_MAX,
  type McpCheckResponse,
  type McpServer,
  type McpSignInResponse,
  type McpToolInfo,
  mcpToolName,
} from '@bazilion/api-types'
import { ExternalLink, KeyRound, SlidersHorizontal, Trash2, Wrench } from 'lucide-react'
import { memo, useCallback, useEffect, useRef, useState } from 'react'
import { api, errorMessage } from '../../lib/api'
import { appChanges, appDraft, argsText } from '../../lib/mcp-form'
import { appStatus, presetOf, skippedByReason, toolCount } from '../../lib/mcp-status'
import { Button } from '../Button'
import { ConfigDetail } from '../ConfigPage'
import { ConfirmDialog } from '../ConfirmDialog'
import { CopyButton } from '../CopyButton'
import { CheckboxRow, SaveBar, SecretField, SwitchRow, saveStatus, TextField } from '../ui/form'
import { Banner, CardBody, CardForm, Notice, SetupCard, Waiting } from '../ui/parts'

const serverPath = (id: string) => `/api/mcp-servers/${encodeURIComponent(id)}`

/** How often a page that waits for a sign-in looks whether it is there. */
const LOOK_AGAIN_MS = 2_000

const BACK = { to: '/config/accounts', label: 'Accounts and apps' } as const

export function AppDetail({
  server: stored,
  taken,
  onChanged,
  onGone,
}: {
  server: McpServer
  /** The names of the other apps. */
  taken: readonly string[]
  onChanged: () => Promise<void>
  /** It was deleted: back to the list. */
  onGone: () => void
}) {
  // What the last look found; the page's own data says what is stored.
  const [found, setFound] = useState<McpCheckResponse | null>(null)
  const [looking, setLooking] = useState<'check' | 'test' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [busy, setBusy] = useState(false)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])
  const path = serverPath(stored.id)
  const status = found?.server.status ?? stored.status
  const server: McpServer = { ...stored, status }
  const preset = presetOf(server)

  const look = useCallback(
    async (how: 'check' | 'test', body: { signedIn?: boolean } = {}) => {
      setLooking(how)
      setError(null)
      try {
        const next = await api<McpCheckResponse>(`${path}/${how}`, { body })
        if (alive.current) setFound(next)
        return next.server.status.state
      } catch (cause) {
        if (alive.current) setError(errorMessage(cause))
        return null
      } finally {
        if (alive.current) setLooking(null)
      }
    },
    [path],
  )
  // An app is asked how it is when its page is opened, and never on a timer.
  const enabled = stored.enabled
  useEffect(() => {
    if (enabled) void look('check')
  }, [enabled, look])

  async function change(body: Record<string, unknown>) {
    setBusy(true)
    setError(null)
    try {
      await api(path, { method: 'PATCH', body })
      await onChanged()
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setBusy(false)
    }
  }
  /** After its settings changed: what is stored now, and how it is with it. */
  const saved = async () => {
    await onChanged()
    if (enabled) void look('check')
  }

  const skipped = skippedByReason(status)
  const tools = found?.tools ?? []
  return (
    <ConfigDetail
      back={BACK}
      title={server.name}
      description={
        preset
          ? `${preset.title}: ${preset.does}`
          : server.transport === 'stdio'
            ? 'An MCP server that runs on this computer.'
            : 'An MCP server Bazilion calls at its address.'
      }
      status={looking ? { label: 'Looking…', tone: 'neutral' } : appStatus(server)}
    >
      {!enabled ? (
        <Banner
          tone="neutral"
          lead="Turned off."
          action={
            <Button
              variant="primary"
              disabled={busy}
              onClick={() => void change({ enabled: true })}
            >
              Turn on
            </Button>
          }
        >
          Agents do not have its tools. What is saved stays saved.
        </Banner>
      ) : looking && !status ? (
        <Banner tone="neutral" lead="Looking how it is…">
          The first start of an app can take a minute, while it is downloaded.
        </Banner>
      ) : status?.state === 'signed-out' ? (
        <SignIn
          server={server}
          busy={looking !== null}
          onLook={(signedIn) => look('check', signedIn ? { signedIn: true } : {})}
          onTest={() => void look('test')}
        />
      ) : status?.state === 'failing' ? (
        <Banner
          tone="warning"
          role="alert"
          lead="It does not work."
          action={<TestButton looking={looking} onTest={() => void look('test')} />}
        >
          {status.detail}
        </Banner>
      ) : status ? (
        <Banner
          tone="success"
          lead={status.account ? `Signed in as ${status.account}.` : 'It works.'}
          action={<TestButton looking={looking} onTest={() => void look('test')} />}
        >
          {status.tools !== undefined && `Agents have ${toolCount(status.tools)} of it.`}
        </Banner>
      ) : null}
      {error && (
        <Notice tone="warning" role="alert" title="That did not work.">
          {error}
        </Notice>
      )}
      {skipped['name-too-long'].length > 0 && (
        <Notice
          tone="warning"
          title={`Agents do not get ${toolCount(skipped['name-too-long'].length)} of it.`}
        >
          With “{server.name}” in front,{' '}
          {skipped['name-too-long'].length === 1 ? 'its name is' : 'their names are'} longer than
          the {MCP_TOOL_NAME_MAX} characters models take. A shorter name below keeps{' '}
          {skipped['name-too-long'].length === 1 ? 'it' : 'them'}.
          <ToolNames names={skipped['name-too-long']} />
        </Notice>
      )}
      {skipped.unusable.length > 0 && (
        <Notice tone="neutral" title={`${toolCount(skipped.unusable.length)} cannot be used.`}>
          No model takes the name or the description.
          <ToolNames names={skipped.unusable} />
        </Notice>
      )}

      {enabled && (
        <SetupCard
          labelledBy="app-tools"
          icon={<Wrench className="size-5" />}
          title="Tools"
          description="Offered to every Agent. One that sends or changes something asks you first, unless you say otherwise."
        >
          <CardBody>
            {tools.length > 0 ? (
              <AskEditor
                key={JSON.stringify(server.ask ?? {})}
                server={server}
                tools={tools}
                onSaved={saved}
              />
            ) : looking ? (
              <Waiting>Asking for its tools…</Waiting>
            ) : (
              <p className="m-0 text-sm text-muted-foreground">
                They are listed here once it answers.
              </p>
            )}
          </CardBody>
        </SetupCard>
      )}

      <SettingsCard
        key={`${server.name} ${server.command} ${argsText(server.args)} ${server.url} ${server.hasAuthToken}`}
        server={server}
        taken={taken}
        busy={busy}
        onSaved={saved}
        onEnabled={(next) => void change({ enabled: next })}
      />
      {server.transport === 'stdio' && (
        <SetupCard
          labelledBy="app-variables"
          icon={<KeyRound className="size-5" />}
          title="Keys and variables"
          description="What it is given in its environment, such as a token: this app’s alone, never read back."
        >
          <CardBody>
            <VariablesEditor server={server} onSaved={saved} />
          </CardBody>
        </SetupCard>
      )}
      <SetupCard
        labelledBy="app-delete"
        icon={<Trash2 className="size-5" />}
        title={`Delete ${server.name}`}
        description="Removes it with its saved keys. Agents lose its tools."
        action={
          <Button variant="danger" disabled={busy} onClick={() => setDeleting(true)}>
            Delete
          </Button>
        }
      />
      <ConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        title={`Delete ${server.name}?`}
        description={
          <p className="m-0">
            This removes the app with its stored token and variables, closes its connection and
            takes its tools from later turns of every Agent.
          </p>
        }
        confirmLabel={`Delete ${server.name}`}
        onConfirm={async () => {
          await api(path, { method: 'DELETE' })
          await onChanged()
          onGone()
        }}
      />
    </ConfigDetail>
  )
}

function ToolNames({ names }: { names: readonly string[] }) {
  return (
    <details className="mt-1.5">
      <summary className="cursor-pointer font-semibold">Which</summary>
      <p className="m-0 mt-1 break-words font-mono text-xs">{names.join(', ')}</p>
    </details>
  )
}

function TestButton({ looking, onTest }: { looking: 'check' | 'test' | null; onTest: () => void }) {
  return (
    <Button variant="ghost" disabled={looking !== null} onClick={onTest}>
      {looking ? 'Testing…' : 'Test'}
    </Button>
  )
}

/** Signing in again, the app's own way: a code, an address or a link. */
function SignIn({
  server,
  busy,
  onLook,
  onTest,
}: {
  server: McpServer
  busy: boolean
  /** Look how the app is now; `signedIn` when the operator says they did sign in. */
  onLook: (signedIn: boolean) => Promise<string | null>
  onTest: () => void
}) {
  const [step, setStep] = useState<McpSignInResponse | null>(null)
  const [email, setEmail] = useState('')
  const [asking, setAsking] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const latest = useRef(onLook)
  // What was pressed is gone: the keyboard goes on at what took its place.
  const next = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (step) next.current?.querySelector<HTMLElement>('a, input')?.focus()
  }, [step])
  latest.current = onLook
  const waiting = step?.state === 'waiting' && step.way !== 'email'
  // It says itself when it is signed in: looked at while the page waits for that, and shown then.
  useEffect(() => {
    if (!waiting) return
    let stopped = false
    let timer: ReturnType<typeof setTimeout>
    const again = async () => {
      if (document.visibilityState === 'visible') await latest.current(false)
      if (!stopped) timer = setTimeout(again, LOOK_AGAIN_MS)
    }
    timer = setTimeout(again, LOOK_AGAIN_MS)
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [waiting])

  async function begin(address?: string) {
    setAsking(true)
    setError(null)
    try {
      const next = await api<McpSignInResponse>(`${serverPath(server.id)}/sign-in`, {
        body: address ? { email: address } : {},
      })
      setStep(next)
      if (next.state === 'signed-in') await latest.current(false)
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setAsking(false)
    }
  }

  return (
    <SetupCard
      labelledBy="app-sign-in"
      icon={<KeyRound className="size-5" />}
      title="It is signed out"
      description="It runs, but its service has no sign-in for it: every call an Agent makes fails until you sign in again."
      action={
        server.status?.signIn ? (
          !step && (
            <Button variant="primary" disabled={asking} onClick={() => void begin()}>
              {asking ? 'Asking…' : 'Sign in'}
            </Button>
          )
        ) : (
          <Button variant="ghost" disabled={busy} onClick={onTest}>
            {busy ? 'Testing…' : 'Test'}
          </Button>
        )
      }
    >
      {(step || error || !server.status?.signIn) && (
        <CardBody ref={next}>
          {error && (
            <Notice tone="warning" role="alert" title="The sign-in did not start.">
              {error}
            </Notice>
          )}
          {!server.status?.signIn && (
            <p className="m-0 text-sm text-foreground">
              {server.status?.detail ??
                'It does not say how to sign in. Look at its keys and variables below.'}
            </p>
          )}
          {step?.state === 'needs-email' && (
            <form
              className="flex flex-wrap items-end gap-3"
              onSubmit={(event) => {
                event.preventDefault()
                if (email.trim()) void begin(email.trim())
              }}
            >
              <div className="min-w-0 flex-1 basis-64">
                <TextField
                  label="Address to sign in with"
                  value={email}
                  placeholder="lena@example.com"
                  disabled={asking}
                  onChange={setEmail}
                />
              </div>
              <Button variant="primary" type="submit" disabled={asking || !email.trim()}>
                {asking ? 'Asking…' : 'Continue'}
              </Button>
            </form>
          )}
          {step?.state === 'waiting' && (
            <>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
                <a
                  href={step.url}
                  target="_blank"
                  rel="noreferrer"
                  className="btn-primary inline-flex items-center gap-1.5 no-underline"
                >
                  Open the sign-in page
                  <ExternalLink className="size-4" aria-hidden="true" />
                </a>
                {step.code && (
                  <span className="flex items-center gap-2 text-sm text-foreground">
                    and enter the code
                    <code className="select-all text-base font-bold">{step.code}</code>
                    <CopyButton value={step.code} ariaLabel="Copy the code" title="Copy the code" />
                  </span>
                )}
              </div>
              {waiting ? (
                <Waiting>Waiting for you to sign in there…</Waiting>
              ) : (
                <div className="flex flex-wrap items-center gap-3">
                  <Button variant="ghost" disabled={busy} onClick={() => void onLook(true)}>
                    I have signed in
                  </Button>
                  <span className="text-sm text-muted-foreground">It cannot say so itself.</span>
                </div>
              )}
              <p className="m-0 text-sm text-muted-foreground">
                Did the page expire, or was it the wrong one?{' '}
                <Button variant="ghost" disabled={asking} onClick={() => void begin()}>
                  {asking ? 'Asking…' : 'Start again'}
                </Button>
              </p>
            </>
          )}
        </CardBody>
      )}
    </SetupCard>
  )
}

/** Its name, and the command or address it answers at. */
function SettingsCard({
  server,
  taken,
  busy: changing,
  onSaved,
  onEnabled,
}: {
  server: McpServer
  taken: readonly string[]
  busy: boolean
  onSaved: () => Promise<void>
  onEnabled: (enabled: boolean) => void
}) {
  const [draft, setDraft] = useState(() => appDraft(server))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const { problems, body } = appChanges(server, draft, taken)
  const dirty = body === null || Object.keys(body).length > 0
  const edit = (change: Partial<typeof draft>) => {
    setError(null)
    setDraft((current) => ({ ...current, ...change }))
  }

  async function save(event: React.FormEvent) {
    event.preventDefault()
    if (!body || !dirty || busy) return
    setBusy(true)
    setError(null)
    try {
      await api(serverPath(server.id), { method: 'PATCH', body })
      // A token is never read back: once saved, nothing is left to save of it.
      edit({ token: '', removeToken: false })
      await onSaved()
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setBusy(false)
    }
  }

  return (
    <SetupCard
      labelledBy="app-settings"
      icon={<SlidersHorizontal className="size-5" />}
      title="Settings"
      description={
        server.transport === 'stdio'
          ? 'What it is called, and the command that starts it.'
          : 'What it is called, and the address it answers at.'
      }
    >
      <CardForm onSubmit={save}>
        <TextField
          label="Name"
          value={draft.name}
          mono
          disabled={busy}
          hint={`Its tools are named after it: ${mcpToolName(draft.name.trim() || server.name, 'tool')}.`}
          problem={problems.name}
          onChange={(name) => edit({ name })}
        />
        {server.transport === 'stdio' ? (
          <div className="grid items-start gap-x-3 gap-y-4 sm:grid-cols-[12rem_minmax(0,1fr)]">
            <TextField
              label="Command"
              value={draft.command}
              mono
              disabled={busy}
              className="max-w-none"
              problem={problems.command}
              onChange={(command) => edit({ command })}
            />
            <TextField
              label="Arguments"
              value={draft.args}
              mono
              disabled={busy}
              hint="Separated by spaces; one with a space in it goes in double quotes."
              className="max-w-none"
              onChange={(args) => edit({ args })}
            />
          </div>
        ) : (
          <>
            <TextField
              label="Address"
              value={draft.url}
              mono
              inputMode="url"
              disabled={busy}
              problem={problems.url}
              onChange={(url) => edit({ url })}
            />
            <SecretField
              label="Bearer token (optional)"
              saved={server.hasAuthToken}
              value={draft.token}
              removed={draft.removeToken}
              disabled={busy}
              onChange={(token) => edit({ token, removeToken: false })}
              onRemove={(removeToken) => edit({ removeToken, token: '' })}
            />
          </>
        )}
        <SaveBar
          busy={busy}
          disabled={!body || !dirty}
          status={saveStatus({ error, dirty, saved: false })}
        />
      </CardForm>
      <CardBody>
        <SwitchRow
          label="Agents have its tools"
          description="Turn off to pause it without removing what is saved."
          checked={server.enabled}
          disabled={changing || busy}
          onChange={onEnabled}
        />
      </CardBody>
    </SetupCard>
  )
}

/**
 * The tools of an app, with the ones that ask the operator before each call ticked. What differs from the
 * default rule is saved as a choice; every other tool, one the server adds later too, keeps
 * following the rule.
 */
function AskEditor({
  server,
  tools,
  onSaved,
}: {
  server: McpServer
  tools: McpToolInfo[]
  onSaved: () => Promise<void>
}) {
  const byDefault = (tool: McpToolInfo) => tool.asksByDefault ?? false
  const [asking, setAsking] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(
      tools.map((tool) => [tool.name, server.ask?.[tool.name] ?? byDefault(tool)]),
    ),
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // One tool ticked draws that tool's row, not every tool of the server.
  const tick = useCallback(
    (name: string, checked: boolean) => setAsking((current) => ({ ...current, [name]: checked })),
    [],
  )
  async function save(ask: Record<string, boolean> | null) {
    setBusy(true)
    setError(null)
    try {
      await api(serverPath(server.id), { method: 'PATCH', body: { ask } })
      await onSaved()
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setBusy(false)
    }
  }
  if (tools.length === 0) return null
  const choices = Object.fromEntries(
    tools.flatMap((tool) => {
      const asks = asking[tool.name] ?? byDefault(tool)
      return asks === byDefault(tool) ? [] : [[tool.name, asks] as const]
    }),
  )
  const unchanged = JSON.stringify(choices) === JSON.stringify(server.ask ?? {})
  return (
    <fieldset className="m-0 grid gap-2 border-0 p-0">
      <legend className="mb-2 text-sm font-semibold text-foreground">
        Ask me before each call of
      </legend>
      {tools.map((tool) => (
        <ToolChoice
          key={tool.name}
          name={tool.name}
          checked={asking[tool.name] ?? byDefault(tool)}
          chosen={(asking[tool.name] ?? byDefault(tool)) !== byDefault(tool)}
          disabled={busy}
          onChange={tick}
        />
      ))}
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" disabled={busy || unchanged} onClick={() => void save(choices)}>
          Save
        </Button>
        <Button
          variant="ghost"
          disabled={busy || Object.keys(server.ask ?? {}).length === 0}
          onClick={() => void save(null)}
        >
          Back to the default
        </Button>
      </div>
      {error && (
        <Notice tone="warning" role="alert">
          {error}
        </Notice>
      )}
    </fieldset>
  )
}

/** One tool of a tested server: whether a call of it asks first. */
const ToolChoice = memo(function ToolChoice({
  name,
  checked,
  chosen,
  disabled,
  onChange,
}: {
  name: string
  checked: boolean
  /** It differs from the server's default rule. */
  chosen: boolean
  disabled: boolean
  onChange: (name: string, checked: boolean) => void
}) {
  return (
    <CheckboxRow
      label={
        <>
          <code className="break-all">{name}</code>
          {chosen && <span className="text-xs text-muted-foreground">your choice</span>}
        </>
      }
      checked={checked}
      disabled={disabled}
      onChange={(value) => onChange(name, value)}
    />
  )
})

/**
 * A stdio server's own variables (a token, a client id): shown by name, replaced or removed, never
 * read back. Saving one restarts the server on its next use.
 */
function VariablesEditor({ server, onSaved }: { server: McpServer; onSaved: () => Promise<void> }) {
  const [name, setName] = useState('')
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const names = server.envNames ?? []
  const nameProblem =
    name.trim() && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name.trim())
      ? 'Letters, digits and underscores, not starting with a digit.'
      : undefined
  async function change(env: Record<string, string | null>) {
    setBusy(true)
    setError(null)
    try {
      await api(serverPath(server.id), { method: 'PATCH', body: { env } })
      setName('')
      setValue('')
      await onSaved()
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="grid gap-4">
      {names.length > 0 ? (
        <ul className="m-0 grid list-none gap-1.5 p-0">
          {names.map((envName) => (
            <li key={envName} className="flex items-center justify-between gap-3 text-sm">
              <code className="min-w-0 break-all">{envName}</code>
              <Button
                variant="ghost"
                disabled={busy}
                aria-label={`Remove ${envName} from ${server.name}`}
                onClick={() => void change({ [envName]: null })}
              >
                Remove
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="m-0 text-sm text-muted-foreground">No variables of its own.</p>
      )}
      <form
        className="grid gap-3"
        onSubmit={(event) => {
          event.preventDefault()
          if (name.trim() && value && !nameProblem) void change({ [name.trim()]: value })
        }}
      >
        <TextField
          label="Variable"
          value={name}
          mono
          disabled={busy}
          placeholder="NOTION_TOKEN"
          hint="A name it already has gets the new value."
          problem={nameProblem}
          onChange={setName}
        />
        <SecretField
          label="Value"
          saved={false}
          value={value}
          disabled={busy}
          hint="Stored encrypted and given to this server only."
          onChange={setValue}
        />
        <div>
          <Button
            variant="primary"
            type="submit"
            disabled={busy || !name.trim() || !value || nameProblem !== undefined}
          >
            {busy ? 'Saving…' : 'Save the variable'}
          </Button>
        </div>
      </form>
      {error && (
        <Notice tone="warning" role="alert">
          {error}
        </Notice>
      )}
    </div>
  )
}
