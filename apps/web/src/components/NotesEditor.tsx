import type { ReactNode } from 'react'
import { type FormEvent, useEffect, useState } from 'react'
import { ApiError, errorMessage } from '../lib/api'
import { Button } from './Button'
import { UnsavedChangesGuard } from './UnsavedChangesGuard'
import { SaveBar, saveStatus } from './ui/form'
import { MarkdownEditor } from './ui/MarkdownEditor'
import { CardBody, CardForm, Notice, SetupCard } from './ui/parts'

/** The daemon's cap, in bytes, for each text: both go into every turn's instructions. */
const LIMIT = 12_000
const bytes = (text: string) => new TextEncoder().encode(text).length

/**
 * The card that edits what Agents are told about the operator: About you, or one Team's own
 * notes. The operator writes the text and Agents add to it as they learn about them, so a save
 * refuses to overwrite what an Agent wrote since the editor opened.
 */
export function NotesEditor({
  labelledBy,
  icon,
  title,
  description,
  name,
  fieldLabel,
  placeholder,
  savedText,
  source,
  load,
  save,
  changedCode,
  settings,
}: {
  labelledBy: string
  icon: ReactNode
  title: string
  description: ReactNode
  /** What the text is called in the card's messages: "About you", "This Team's notes". */
  name: string
  fieldLabel: string
  placeholder: string
  savedText: string
  /** Changes when the card is to read another text: the Team's id. */
  source: string
  load: () => Promise<string>
  /** Saves the text, saying what the editor started from. */
  save: (text: string, expected: string) => Promise<void>
  /** The `code` of the refusal when the text changed since the editor opened. */
  changedCode: string
  /** The card's other settings, shown above the text and saved with it. */
  settings?: { controls: ReactNode; dirty: boolean; save: () => Promise<void> }
}) {
  // What the text read when the editor opened (or was last saved): the save checks it still does.
  const [base, setBase] = useState<string | null>(null)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [changed, setChanged] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const textDirty = base !== null && text !== base
  const dirty = textDirty || Boolean(settings?.dirty)
  const size = bytes(text)
  const tooLong = size > LIMIT

  // The page's copy may be older than an Agent's last write: read it afresh.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per text.
  useEffect(() => {
    let live = true
    load()
      .then((fresh) => {
        if (!live) return
        setBase(fresh)
        setText(fresh)
      })
      .catch((cause) => live && setError(errorMessage(cause)))
    return () => {
      live = false
    }
  }, [source])

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (base === null) return
    setBusy(true)
    setError(null)
    setChanged(null)
    try {
      if (settings?.dirty) await settings.save()
      if (textDirty) {
        await save(text, base)
        setBase(text)
      }
      setSaved(true)
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === changedCode) {
        setChanged(await load().catch(() => null))
      } else {
        setError(errorMessage(cause))
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <SetupCard labelledBy={labelledBy} icon={icon} title={title} description={description}>
      <UnsavedChangesGuard when={dirty} subject={`changes to ${name}`} />
      {base === null ? (
        <CardBody>
          {error ? (
            <Notice role="alert" title={`${name} could not be loaded.`}>
              {error}
            </Notice>
          ) : (
            <p role="status" className="m-0 text-sm text-muted-foreground">
              Loading…
            </p>
          )}
        </CardBody>
      ) : (
        <CardForm onSubmit={(event) => void submit(event)}>
          {changed !== null && (
            <Notice
              role="alert"
              title={`An Agent changed ${name} since you opened it.`}
              actions={
                <Button
                  variant="ghost"
                  onClick={() => {
                    setBase(changed)
                    setText(changed)
                    setChanged(null)
                  }}
                >
                  Load their version (drops your edit)
                </Button>
              }
            >
              The text was not saved. Copy what you wrote if you want to keep it, then load their
              version and add it back.
            </Notice>
          )}
          {settings?.controls}
          <MarkdownEditor
            label={fieldLabel}
            value={text}
            rows={16}
            disabled={busy}
            placeholder={placeholder}
            problem={
              tooLong
                ? `Keep it under ${LIMIT.toLocaleString()} bytes; it is ${size.toLocaleString()}.`
                : undefined
            }
            hint={`${size.toLocaleString()} of ${LIMIT.toLocaleString()} bytes. Markdown.`}
            onChange={(value) => {
              setText(value)
              setSaved(false)
            }}
          />
          <SaveBar
            busy={busy}
            disabled={!dirty || tooLong}
            status={saveStatus({ error, dirty, saved, savedText })}
          />
        </CardForm>
      )}
    </SetupCard>
  )
}
