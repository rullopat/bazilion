// An Agent's SOUL.md, ROLE.md and IDENTITY.md, which it reads on every turn and keeps up to date
// itself: read afresh when the sheet opens, and saved only over what the editor started from, so
// that what the Agent wrote meanwhile is never lost.

import {
  AGENT_HOME_FILES,
  type Agent,
  type AgentHomeFile,
  type FileContentResponse,
  type PutAgentHomeFileRequest,
} from '@bazilion/api-types'
import { useRouter } from '@tanstack/react-router'
import { ScrollText } from 'lucide-react'
import { type FormEvent, useEffect, useRef, useState } from 'react'
import { ApiError, api, errorMessage } from '../../lib/api'
import { Button } from '../Button'
import { UnsavedChangesGuard } from '../UnsavedChangesGuard'
import { FileTabs } from '../ui/FileTabs'
import { SaveBar, saveStatus } from '../ui/form'
import { MarkdownEditor } from '../ui/MarkdownEditor'
import { CardBody, CardForm, CardToolbar, Notice, SetupCard } from '../ui/parts'

type Texts = Record<AgentHomeFile, string>

const FILES = AGENT_HOME_FILES.map((name) => ({ key: name, name }))

function hintOf(file: AgentHomeFile, name: string): string {
  switch (file) {
    case 'SOUL.md':
      return 'Its personality, voice and boundaries. No other Agent reads it.'
    case 'ROLE.md':
      return 'What it does and the rules it keeps about how it works. The Agents that can message it read this, with its name and look, before asking it for something; those of other Teams read only the role at the top.'
    case 'IDENTITY.md':
      return `Its name, creature, vibe, emoji and avatar. A Name here other than ${name} is what it calls itself.`
  }
}

export function AgentHomeFiles({ agent }: { agent: Agent }) {
  const router = useRouter()
  const path = (file: AgentHomeFile) =>
    `/api/agents/${encodeURIComponent(agent.id)}/home/${encodeURIComponent(file)}`
  // What each file read when the sheet opened, or was last saved: a save checks it still does.
  const [base, setBase] = useState<Texts | null>(null)
  const [draft, setDraft] = useState<Texts | null>(null)
  const [open, setOpen] = useState<AgentHomeFile>('SOUL.md')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  // The Agent's own text of a file it wrote while the sheet was open: not saved over.
  const [theirs, setTheirs] = useState<Partial<Texts>>({})
  const tabs = useRef<Partial<Record<AgentHomeFile, HTMLButtonElement | null>>>({})

  // biome-ignore lint/correctness/useExhaustiveDependencies: once per Agent.
  useEffect(() => {
    let live = true
    Promise.all(AGENT_HOME_FILES.map((file) => api<FileContentResponse>(path(file))))
      .then((answers) => {
        if (!live) return
        const texts = Object.fromEntries(
          AGENT_HOME_FILES.map((file, index) => [file, answers[index]?.content ?? '']),
        ) as Texts
        setBase(texts)
        setDraft(texts)
      })
      .catch((cause) => live && setError(errorMessage(cause)))
    return () => {
      live = false
    }
  }, [agent.id])

  const edited = base && draft ? AGENT_HOME_FILES.filter((file) => draft[file] !== base[file]) : []
  const dirty = edited.length > 0

  function edit(file: AgentHomeFile, value: string) {
    setSaved(false)
    setError(null)
    setDraft((current) => current && { ...current, [file]: value })
  }

  async function save(event: FormEvent) {
    event.preventDefault()
    if (!base || !draft || !dirty || busy) return
    setBusy(true)
    setError(null)
    setTheirs({})
    // One request per file: one that was written stays written if another is refused.
    const written: Partial<Texts> = {}
    const clashed: Partial<Texts> = {}
    let failed: string | null = null
    for (const file of edited) {
      try {
        const body: PutAgentHomeFileRequest = { content: draft[file], expected: base[file] }
        await api(path(file), { method: 'PUT', body })
        written[file] = draft[file]
      } catch (cause) {
        try {
          if (!(cause instanceof ApiError && cause.code === 'home_file_changed')) throw cause
          clashed[file] = (await api<FileContentResponse>(path(file))).content
        } catch (problem) {
          failed = errorMessage(problem)
          break
        }
      }
    }
    setBase((current) => current && { ...current, ...written })
    setTheirs(clashed)
    setError(failed)
    const clash = AGENT_HOME_FILES.find((file) => clashed[file] !== undefined)
    if (clash) setOpen(clash)
    setSaved(!failed && !clash)
    setBusy(false)
    // Its emoji, creature and vibe show in the panel and the list.
    if (Object.keys(written).length > 0) void router.invalidate()
  }

  const clash = theirs[open]

  return (
    <SetupCard
      labelledBy="agent-home-files"
      icon={<ScrollText className="size-5" />}
      title="Soul and identity"
      description={`${agent.name} reads these at the start of every turn, and changes them itself as it learns. What you change here holds from its next turn.`}
    >
      <UnsavedChangesGuard when={dirty} subject={`changes to ${agent.name}’s files`} />
      {!base || !draft ? (
        <CardBody>
          {error ? (
            <Notice role="alert" title={`${agent.name}’s files could not be loaded.`}>
              {error}
            </Notice>
          ) : (
            <p role="status" className="m-0 text-sm text-muted-foreground">
              Loading…
            </p>
          )}
        </CardBody>
      ) : (
        <>
          <CardToolbar>
            <FileTabs
              label={`${agent.name}’s files`}
              idPrefix="agent-file"
              panelId="agent-file-panel"
              files={FILES}
              open={open}
              onOpen={setOpen}
              changed={(file) => draft[file] !== base[file]}
              refs={tabs}
            />
          </CardToolbar>
          <div id="agent-file-panel" role="tabpanel" aria-labelledby={`agent-file-${open}`}>
            <CardForm onSubmit={(event) => void save(event)}>
              <p className="m-0 text-sm text-muted-foreground">{hintOf(open, agent.name)}</p>
              <MarkdownEditor
                key={open}
                label={`${open} contents`}
                hideLabel
                value={draft[open]}
                disabled={busy}
                rows={22}
                onChange={(value) => edit(open, value)}
              />
              {/* Beside the Save just pressed, not above a long file. */}
              {clash !== undefined && (
                <Notice
                  role="alert"
                  title={`${agent.name} changed ${open} since you opened it.`}
                  actions={
                    <Button
                      variant="ghost"
                      onClick={() => {
                        setBase({ ...base, [open]: clash })
                        setDraft({ ...draft, [open]: clash })
                        setTheirs(({ [open]: _, ...rest }) => rest)
                      }}
                    >
                      Load its version (drops your edit)
                    </Button>
                  }
                >
                  Your edit of {open} was not saved. Copy what you wrote if you want to keep it,
                  then load its version and add it back.
                </Notice>
              )}
              <SaveBar
                busy={busy}
                disabled={!dirty}
                label={edited.length > 1 ? `Save ${edited.length} files` : 'Save'}
                status={saveStatus({
                  error,
                  dirty,
                  saved,
                  savedText: `Saved. ${agent.name} reads the change from its next turn.`,
                  footnote: 'Saving keeps every file you changed, not only the one in view.',
                })}
                extra={
                  dirty && (
                    <Button
                      variant="ghost"
                      disabled={busy}
                      onClick={() => {
                        setDraft(base)
                        setTheirs({})
                        setError(null)
                        // The button goes away with the changes: focus goes back to the file in view.
                        tabs.current[open]?.focus()
                      }}
                    >
                      Discard changes
                    </Button>
                  )
                }
              />
            </CardForm>
          </div>
        </>
      )}
    </SetupCard>
  )
}
