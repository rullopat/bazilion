// The cards of an Agent template's page: its settings, and its files.

import {
  type ChatModelEntry,
  type LoadedProfile,
  type ProfileTemplates,
  REASONING_LEVELS,
  type ReasoningLevel,
  type SkillInfo,
  type SkillsMode,
} from '@bazilion/api-types'
import { FileCode2, SlidersHorizontal } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { api, errorMessage } from '../../lib/api'
import { modelName } from '../../lib/model-facts'
import { Button } from '../Button'
import { ModelMenu } from '../ModelMenu'
import { type Abilities, AbilityRows, abilityChanges, abilityDrafts } from '../setup/AbilityRows'
import { FileTabs } from '../ui/FileTabs'
import { FieldGroup, SaveBar, SelectField, saveStatus, TextField } from '../ui/form'
import { MarkdownEditor } from '../ui/MarkdownEditor'
import { CardForm, CardToolbar, SetupCard } from '../ui/parts'
import { type FileKey, SkillsChoice, TEMPLATE_FILES } from './AgentTemplateParts'

const profilePath = (id: string) => `/api/profiles/${encodeURIComponent(id)}`

function sameSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  return a.size === b.size && [...a].every((name) => b.has(name))
}

/** A template's or an Agent's choice of no fallback (BAZ-128). */
export const NO_FALLBACK = 'off'

/** "Setup's: <model>", as the fallback menu offers Setup's own. */
export function setupFallbackLabel(setup: string | null, chat: readonly ChatModelEntry[]): string {
  if (!setup) return 'Setup’s: none'
  const entry = chat.find((model) => model.value === setup)
  return entry ? `Setup’s: ${modelName(entry)} (${entry.providerName})` : `Setup’s: ${setup}`
}

/** Name, default model, fallback, reasoning and skills, saved together. */
export function TemplateSettingsCard({
  loaded,
  chat,
  setupFallback,
  abilities,
  skills,
  onDirtyChange,
  onSaved,
}: {
  loaded: LoadedProfile
  chat: readonly ChatModelEntry[]
  /** Setup's fallback model, which a template without its own gives its Agents. */
  setupFallback: string | null
  /** Setup's models for the abilities but chat. */
  abilities: Abilities
  skills: readonly SkillInfo[]
  onDirtyChange: (dirty: boolean) => void
  /** Called after a save; resolves once the page has the new template. */
  onSaved: () => Promise<void>
}) {
  const { profile } = loaded
  const [stored, setStored] = useState(() => ({
    name: profile.name,
    model: profile.defaultModel,
    // '' for Setup's.
    fallback: profile.fallbackModel ?? '',
    reasoning: profile.reasoningLevel,
    abilities: abilityDrafts(profile.abilityModels),
    mode: profile.skillsMode,
    picked: new Set(loaded.defaultSkills),
  }))
  const [name, setName] = useState(stored.name)
  const [model, setModel] = useState(stored.model)
  const [fallback, setFallback] = useState(stored.fallback)
  const [reasoning, setReasoning] = useState<ReasoningLevel>(stored.reasoning)
  const [others, setOthers] = useState(stored.abilities)
  const [mode, setMode] = useState<SkillsMode>(stored.mode)
  const [picked, setPicked] = useState<Set<string>>(() => new Set(stored.picked))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const dirty =
    name.trim() !== stored.name ||
    model !== stored.model ||
    fallback !== stored.fallback ||
    reasoning !== stored.reasoning ||
    abilityChanges(stored.abilities, others) !== undefined ||
    mode !== stored.mode ||
    (mode === 'selected' && !sameSet(picked, stored.picked))
  useEffect(() => onDirtyChange(dirty), [dirty, onDirtyChange])

  const touched = () => {
    setSaved(false)
    setError(null)
  }

  async function save(event: React.FormEvent) {
    event.preventDefault()
    if (!dirty || busy || !model || !name.trim()) return
    setBusy(true)
    setError(null)
    try {
      // The chosen list is sent only with "Chosen skills": under "All skills" it is kept as it
      // was, for a later switch back.
      const next = {
        name: name.trim(),
        model,
        fallback,
        reasoning,
        abilities: others,
        mode,
        picked: mode === 'selected' ? new Set(picked) : stored.picked,
      }
      const skillsChanged =
        next.mode !== stored.mode ||
        (next.mode === 'selected' && !sameSet(next.picked, stored.picked))
      const abilityModels = abilityChanges(stored.abilities, next.abilities)
      await api(profilePath(profile.id), {
        method: 'PATCH',
        body: {
          ...(next.name !== stored.name ? { name: next.name } : {}),
          ...(next.model !== stored.model ? { defaultModel: next.model } : {}),
          ...(next.fallback !== stored.fallback ? { fallbackModel: next.fallback || null } : {}),
          ...(next.reasoning !== stored.reasoning ? { reasoningLevel: next.reasoning } : {}),
          ...(abilityModels ? { abilityModels } : {}),
          ...(skillsChanged
            ? {
                skillsMode: next.mode,
                ...(next.mode === 'selected' ? { defaultSkills: [...next.picked] } : {}),
              }
            : {}),
        },
      })
      setStored(next)
      setName(next.name)
      setPicked(new Set(next.picked))
      setSaved(true)
      await onSaved()
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setBusy(false)
    }
  }

  return (
    <SetupCard
      labelledBy="template-settings"
      icon={<SlidersHorizontal className="size-5" />}
      title="Settings"
      description="What it is called, and the models, reasoning and skills its Agents start with."
    >
      <CardForm onSubmit={save}>
        <div className="grid items-start gap-x-3 gap-y-4 sm:grid-cols-2">
          <TextField
            label="Name"
            value={name}
            disabled={busy}
            required
            placeholder={profile.id}
            className="max-w-none"
            problem={name.trim() ? undefined : 'A template needs a name.'}
            onChange={(value) => {
              touched()
              setName(value)
            }}
          />
          <ModelMenu
            kit
            label="Default model"
            value={model}
            models={chat}
            required
            onChange={(value) => {
              touched()
              setModel(value)
            }}
          />
          <ModelMenu
            kit
            label="Fallback"
            value={fallback}
            models={chat}
            inherited={{ label: setupFallbackLabel(setupFallback, chat) }}
            none={{ value: NO_FALLBACK, label: 'None', detail: 'a refused reply fails' }}
            onChange={(value) => {
              touched()
              setFallback(value)
            }}
          />
          <SelectField<ReasoningLevel>
            label="Reasoning"
            value={reasoning}
            options={REASONING_LEVELS.map((level) => ({ value: level, label: level }))}
            disabled={busy}
            className="max-w-none"
            onChange={(value) => {
              touched()
              setReasoning(value)
            }}
          />
        </div>
        <FieldGroup label="Pictures, sound and speech">
          <AbilityRows
            abilities={abilities}
            value={others}
            whose="its Agents"
            disabled={busy}
            onChange={(ability, value) => {
              touched()
              setOthers((current) => ({ ...current, [ability]: value }))
            }}
          />
        </FieldGroup>
        <SkillsChoice
          mode={mode}
          picked={picked}
          skills={skills}
          disabled={busy}
          onModeChange={(value) => {
            touched()
            setMode(value)
          }}
          onPickedChange={(value) => {
            touched()
            setPicked(value)
          }}
        />
        <SaveBar
          busy={busy}
          disabled={!dirty || !model || !name.trim()}
          status={saveStatus({
            error,
            dirty,
            saved,
            savedText: 'Saved. Agents spawned from now on get these.',
            footnote: 'Agents already spawned keep their own fallback, reasoning and skills.',
          })}
        />
      </CardForm>
    </SetupCard>
  )
}

type Contents = Record<FileKey, string | null>

function contentsOf(files: LoadedProfile['files']): Contents {
  return {
    soul: files.soul,
    role: files.role,
    identity: files.identity,
    bootstrap: files.bootstrap,
  }
}

/** The template's files, one at a time, saved together. */
export function TemplateFilesCard({
  loaded,
  starter,
  onDirtyChange,
}: {
  loaded: LoadedProfile
  starter: ProfileTemplates
  onDirtyChange: (dirty: boolean) => void
}) {
  const id = loaded.profile.id
  const [stored, setStored] = useState<Contents>(() => contentsOf(loaded.files))
  const [draft, setDraft] = useState<Contents>(() => contentsOf(loaded.files))
  const [open, setOpen] = useState<FileKey>('soul')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const edited = TEMPLATE_FILES.filter((file) => draft[file.key] !== stored[file.key])
  const dirty = edited.length > 0
  useEffect(() => onDirtyChange(dirty), [dirty, onDirtyChange])
  const file = TEMPLATE_FILES.find((entry) => entry.key === open) ?? TEMPLATE_FILES[0]
  const content = file ? draft[file.key] : null

  function edit(key: FileKey, value: string) {
    setSaved(false)
    setError(null)
    setDraft((current) => ({ ...current, [key]: value }))
  }

  const tabs = useRef<Partial<Record<FileKey, HTMLButtonElement | null>>>({})
  // A file added with its button is ready to be typed in.
  const [added, setAdded] = useState<FileKey | null>(null)

  async function save(event: React.FormEvent) {
    event.preventDefault()
    if (!dirty || busy) return
    setBusy(true)
    setError(null)
    // One request per file: those that were written stay written if a later one fails.
    const written: Partial<Contents> = {}
    try {
      for (const entry of edited) {
        const value = draft[entry.key]
        if (value === null) continue
        await api(`${profilePath(id)}/files/${encodeURIComponent(entry.name)}`, {
          method: 'PUT',
          body: { content: value },
        })
        written[entry.key] = value
      }
      setSaved(true)
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setStored((current) => ({ ...current, ...written }))
      setBusy(false)
    }
  }

  return (
    <SetupCard
      labelledBy="template-files"
      icon={<FileCode2 className="size-5" />}
      title="Files"
      description="Each Agent spawned from this template gets its own copy of these, and may change it."
    >
      <CardToolbar>
        <FileTabs
          label="Template files"
          idPrefix="template-file"
          panelId="template-file-panel"
          files={TEMPLATE_FILES}
          open={open}
          onOpen={setOpen}
          changed={(key) => draft[key] !== stored[key]}
          absent={(key) => draft[key] === null}
          refs={tabs}
        />
      </CardToolbar>
      <div id="template-file-panel" role="tabpanel" aria-labelledby={`template-file-${open}`}>
        <CardForm onSubmit={save}>
          {file && content === null ? (
            <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-border bg-muted/30 px-4 py-8 text-center">
              <p className="m-0 text-base font-semibold text-foreground">
                This template has no {file.name}
              </p>
              <p className="m-0 max-w-md text-sm text-muted-foreground">
                {file.hint} It starts from the built-in text and is saved with the other files.
              </p>
              <Button
                variant="ghost"
                className="mt-2"
                disabled={busy}
                onClick={() => {
                  setAdded(file.key)
                  edit(file.key, starter[file.key])
                }}
              >
                Add {file.name}
              </Button>
            </div>
          ) : (
            file && (
              <>
                <p className="m-0 text-sm text-muted-foreground">{file.hint}</p>
                <MarkdownEditor
                  key={file.key}
                  label={`${file.name} contents`}
                  hideLabel
                  // It appears in place of the button pressed to add it.
                  autoFocus={added === file.key}
                  value={content ?? ''}
                  disabled={busy}
                  rows={22}
                  onChange={(value) => edit(file.key, value)}
                />
              </>
            )
          )}
          <SaveBar
            busy={busy}
            disabled={!dirty}
            label={edited.length > 1 ? `Save ${edited.length} files` : 'Save'}
            status={saveStatus({
              error,
              dirty,
              saved,
              savedText: 'Saved. Agents spawned from now on get these files.',
              footnote: 'Saving keeps every file you changed, not only the one in view.',
            })}
            extra={
              dirty && (
                <Button
                  variant="ghost"
                  disabled={busy}
                  onClick={() => {
                    setDraft(stored)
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
    </SetupCard>
  )
}
