// An Agent as a new template would take it (BAZ-140), as the save pages show it: the draft they
// edit, what is wrong with it, the request it becomes and the parts of the form. Nothing is saved
// but by the page's own Save: until then the draft is the page's alone.

import {
  type AgentAsTemplate,
  type AgentAsTemplateSchedule,
  type ChatModelEntry,
  type CreateProfileRequest,
  REASONING_LEVELS,
  type ReasoningLevel,
} from '@bazilion/api-types'
import { CalendarClock, FileCode2, SlidersHorizontal, Sparkles } from 'lucide-react'
import type { ReactNode } from 'react'
import { slugify, slugProblem } from '../../lib/manage'
import { describeSchedule } from '../../lib/schedules'
import { ModelMenu } from '../ModelMenu'
import {
  type Abilities,
  type AbilityDrafts,
  AbilityRows,
  abilityChanges,
  abilityDrafts,
} from '../setup/AbilityRows'
import {
  CheckboxRow,
  FieldGroup,
  SelectField,
  SwitchRow,
  TextAreaField,
  TextField,
} from '../ui/form'
import { MarkdownEditor } from '../ui/MarkdownEditor'
import { Chip } from '../ui/parts'
import { NO_FALLBACK, setupFallbackLabel } from './AgentTemplateCards'

/** One of the Agent's schedules, as the template would take it. */
export interface ScheduleChoice {
  /** Its place in the Agent's list, which never changes on the page. */
  key: string
  /** When it runs, in words, numbered where two run at the same times. */
  label: string
  schedule: AgentAsTemplateSchedule
  taken: boolean
  message: string
  notify: boolean
}

export interface AgentDraft {
  name: string
  /** The ID typed; until one is, the page proposes one made from the name. */
  id: string | null
  model: string
  fallback: string
  reasoning: ReasoningLevel
  abilities: AbilityDrafts
  skills: ReadonlySet<string>
  soul: string
  role: string
  identity: string
  bootstrap: boolean
  schedules: readonly ScheduleChoice[]
}

/**
 * What the template takes at first: everything but the skills it wrote and the schedules it set
 * for itself (a template that names such a skill keeps the Agent from rewriting it, and each new
 * Agent would get such a schedule as one you set), and no BOOTSTRAP.md, since it knows who it is.
 */
export function agentDraft(from: AgentAsTemplate): AgentDraft {
  const words = from.schedules.map((schedule) => describeSchedule(schedule).text)
  return {
    name: from.name,
    id: null,
    model: from.defaultModel,
    fallback: from.fallbackModel ?? '',
    reasoning: from.reasoningLevel,
    abilities: abilityDrafts(from.abilityModels),
    skills: new Set(from.skills.filter((skill) => !skill.writtenByIt).map((skill) => skill.name)),
    soul: from.files.soul,
    role: from.files.role,
    identity: from.files.identity,
    bootstrap: false,
    schedules: from.schedules.map((schedule, at) => {
      const text = words[at] ?? ''
      const same = words.filter((other) => other === text).length
      const nth = words.slice(0, at + 1).filter((other) => other === text).length
      return {
        key: `schedule-${at}`,
        label: same > 1 ? `${text} (${nth})` : text,
        schedule,
        taken: !schedule.setByIt,
        message: schedule.message,
        notify: schedule.notify !== false,
      }
    }),
  }
}

/** `base`, or `base-2`…: an ID no Agent template has. */
export function freeId(base: string, taken: ReadonlySet<string>): string {
  if (!base || !taken.has(base)) return base
  let suffix = 2
  while (taken.has(`${base}-${suffix}`)) suffix++
  return `${base}-${suffix}`
}

/**
 * The ID the draft is saved under: the one typed, or one made from its name (after `prefix`, the
 * Team template's ID on a Team's page) that none has.
 */
export function draftId(draft: AgentDraft, taken: ReadonlySet<string>, prefix?: string): string {
  if (draft.id !== null) return draft.id
  const base = slugify(draft.name)
  return freeId(prefix && base ? `${prefix}-${base}` : base, taken)
}

export interface DraftProblems {
  name?: string
  id?: string
  /** A schedule ticked without a message. */
  messages: boolean
  model: boolean
}

export function draftProblems(
  draft: AgentDraft,
  id: string,
  taken: ReadonlySet<string>,
  /** The IDs of the new templates above it on the same page. */
  newAbove: ReadonlySet<string> = new Set(),
): DraftProblems {
  const idProblem = !id
    ? 'Give the template an ID.'
    : taken.has(id)
      ? 'An Agent template has this ID.'
      : newAbove.has(id)
        ? 'A new template above has this ID.'
        : slugProblem(id)
  return {
    ...(draft.name.trim() ? {} : { name: 'A template needs a name.' }),
    ...(idProblem ? { id: idProblem } : {}),
    messages: draft.schedules.some((choice) => choice.taken && !choice.message.trim()),
    model: draft.model === '',
  }
}

export const draftReady = (problems: DraftProblems): boolean =>
  !problems.name && !problems.id && !problems.messages && !problems.model

/** What is wrong, in a few words, for a draft shown folded. */
export function problemWords(problems: DraftProblems): string[] {
  return [
    ...(problems.name ? ['a name'] : []),
    ...(problems.id ? ['an ID no template has'] : []),
    ...(problems.model ? ['a model'] : []),
    ...(problems.messages ? ['a message for each schedule ticked'] : []),
  ]
}

const FOLLOWS = abilityDrafts({})

export function draftRequest(draft: AgentDraft, id: string): CreateProfileRequest {
  const abilityModels = abilityChanges(FOLLOWS, draft.abilities)
  return {
    id,
    name: draft.name.trim(),
    defaultModel: draft.model,
    fallbackModel: draft.fallback || null,
    reasoningLevel: draft.reasoning,
    ...(abilityModels ? { abilityModels } : {}),
    skillsMode: 'selected',
    defaultSkills: [...draft.skills],
    soul: draft.soul,
    role: draft.role,
    identity: draft.identity,
    // Omitted, the daemon writes the built-in one.
    ...(draft.bootstrap ? {} : { bootstrap: null }),
    schedules: draft.schedules
      .filter((choice) => choice.taken)
      .map(({ schedule: { setByIt: _, ...schedule }, message, notify }) => ({
        ...schedule,
        message: message.trim(),
        notify,
      })),
  }
}

/** A part of the form, which the page frames: a card of its own, or a section of a card. */
export interface DraftSection {
  key: 'settings' | 'skills' | 'files' | 'schedules'
  title: string
  description: string
  icon: ReactNode
  body: ReactNode
}

const lowerFirst = (words: string) => `${words.charAt(0).toLowerCase()}${words.slice(1)}`

export function agentDraftSections({
  from,
  draft,
  id,
  problems,
  tried,
  busy,
  chat,
  setupFallback,
  abilities,
  onChange,
}: {
  from: AgentAsTemplate
  draft: AgentDraft
  /** The ID it is saved under, shown in its field. */
  id: string
  problems: DraftProblems
  /** Save was pressed: every problem is shown. */
  tried: boolean
  busy: boolean
  chat: readonly ChatModelEntry[]
  setupFallback: string | null
  abilities: Abilities
  onChange: (change: (draft: AgentDraft) => AgentDraft) => void
}): DraftSection[] {
  const agent = from.name
  const set = (fields: Partial<AgentDraft>) => onChange((current) => ({ ...current, ...fields }))
  const setSchedule = (index: number, fields: Partial<ScheduleChoice>) =>
    onChange((current) => ({
      ...current,
      schedules: current.schedules.map((choice, at) =>
        at === index ? { ...choice, ...fields } : choice,
      ),
    }))
  return [
    {
      key: 'settings',
      title: 'Settings',
      icon: <SlidersHorizontal className="size-5" />,
      description: `What it is called, and the models and reasoning its Agents start with: ${agent}’s, unless changed.`,
      body: (
        <div className="grid items-start gap-x-3 gap-y-4 sm:grid-cols-2">
          <TextField
            label="Name"
            value={draft.name}
            disabled={busy}
            required
            className="max-w-none"
            problem={tried || !draft.name.trim() ? problems.name : undefined}
            onChange={(name) => set({ name })}
          />
          <TextField
            label="ID"
            value={id}
            mono
            disabled={busy}
            className="max-w-none"
            hint="Used in commands; it cannot change later."
            problem={tried || id ? problems.id : undefined}
            onChange={(value) => set({ id: value })}
          />
          <ModelMenu
            kit
            label="Default model"
            value={draft.model}
            models={chat}
            required
            onChange={(model) => set({ model })}
          />
          <ModelMenu
            kit
            label="Fallback"
            value={draft.fallback}
            models={chat}
            inherited={{ label: setupFallbackLabel(setupFallback, chat) }}
            none={{ value: NO_FALLBACK, label: 'None', detail: 'a refused reply fails' }}
            onChange={(fallback) => set({ fallback })}
          />
          <SelectField<ReasoningLevel>
            label="Reasoning"
            value={draft.reasoning}
            options={REASONING_LEVELS.map((level) => ({ value: level, label: level }))}
            disabled={busy}
            className="max-w-none"
            onChange={(reasoning) => set({ reasoning })}
          />
          <FieldGroup label="Pictures, sound and speech" className="sm:col-span-2">
            <AbilityRows
              abilities={abilities}
              value={draft.abilities}
              whose="its Agents"
              disabled={busy}
              onChange={(ability, value) =>
                onChange((current) => ({
                  ...current,
                  abilities: { ...current.abilities, [ability]: value },
                }))
              }
            />
          </FieldGroup>
        </div>
      ),
    },
    {
      key: 'skills',
      title: 'Skills',
      icon: <Sparkles className="size-5" />,
      description: 'The skills attached to each Agent it spawns.',
      body:
        from.skills.length === 0 ? (
          <p className="m-0 text-sm text-muted-foreground">{agent} has no skills attached.</p>
        ) : (
          <fieldset className="m-0 grid min-w-0 gap-2.5 border-0 p-0">
            <legend className="sr-only">Skills it takes</legend>
            {from.skills.map((skill) => (
              <CheckboxRow
                key={skill.name}
                checked={draft.skills.has(skill.name)}
                disabled={busy}
                label={
                  <span className="min-w-0">
                    <span className="font-mono text-[0.9em] font-semibold">{skill.name}</span>
                    {skill.writtenByIt && (
                      <span className="text-muted-foreground">
                        {' '}
                        · {agent} wrote it for itself. A template that names it keeps {agent} from
                        rewriting it.
                      </span>
                    )}
                  </span>
                }
                onChange={(checked) =>
                  onChange((current) => {
                    const skills = new Set(current.skills)
                    if (checked) skills.add(skill.name)
                    else skills.delete(skill.name)
                    return { ...current, skills }
                  })
                }
              />
            ))}
          </fieldset>
        ),
    },
    {
      key: 'files',
      title: 'Files',
      icon: <FileCode2 className="size-5" />,
      description: `${agent}’s own, as they are now. Each Agent spawned from the template gets a copy.`,
      body: (
        <>
          <MarkdownEditor
            label="SOUL.md"
            value={draft.soul}
            disabled={busy}
            rows={16}
            onChange={(soul) => set({ soul })}
          />
          <MarkdownEditor
            label="ROLE.md"
            value={draft.role}
            disabled={busy}
            rows={10}
            onChange={(role) => set({ role })}
          />
          <MarkdownEditor
            label="IDENTITY.md"
            value={draft.identity}
            disabled={busy}
            rows={8}
            onChange={(identity) => set({ identity })}
          />
          <SwitchRow
            label="Ask who it is in its first conversation"
            description="Adds the built-in BOOTSTRAP.md: each new Agent asks you for its name and fills in IDENTITY.md."
            checked={draft.bootstrap}
            disabled={busy}
            onChange={(bootstrap) => set({ bootstrap })}
          />
        </>
      ),
    },
    {
      key: 'schedules',
      title: 'Schedules',
      icon: <CalendarClock className="size-5" />,
      description: `Each Agent spawned from the template starts with the ones ticked, as schedules you set. One ${agent} set for itself starts unticked.`,
      body: (
        <>
          {draft.schedules.length === 0 && (
            <p className="m-0 text-sm text-muted-foreground">
              {agent} has no schedules that repeat.
            </p>
          )}
          {draft.schedules.map((choice, index) => {
            const inSentence = lowerFirst(choice.label)
            return (
              <div key={choice.key} className="grid gap-3 rounded-xl border border-border p-3.5">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                  <CheckboxRow
                    checked={choice.taken}
                    disabled={busy}
                    label={<span className="min-w-0 font-semibold">{choice.label}</span>}
                    onChange={(taken) => setSchedule(index, { taken })}
                  />
                  <span className="flex flex-wrap gap-1.5">
                    <Chip tone="neutral">
                      {choice.schedule.setByIt ? `Set by ${agent} itself` : 'Set by you'}
                    </Chip>
                    {choice.schedule.enabled === false && <Chip tone="neutral">Starts paused</Chip>}
                    {!choice.taken && !choice.notify && <Chip tone="neutral">No notification</Chip>}
                  </span>
                </div>
                {choice.taken ? (
                  <>
                    <TextAreaField
                      label={`Message, ${inSentence}`}
                      value={choice.message}
                      rows={2}
                      disabled={busy}
                      problem={
                        tried && !choice.message.trim()
                          ? 'Write the message each Agent gets.'
                          : undefined
                      }
                      onChange={(message) => setSchedule(index, { message })}
                    />
                    <CheckboxRow
                      checked={choice.notify}
                      disabled={busy}
                      label={
                        <>
                          Notify my devices when each run ends
                          <span className="sr-only">, {inSentence}</span>
                        </>
                      }
                      onChange={(notify) => setSchedule(index, { notify })}
                    />
                  </>
                ) : (
                  <figure className="m-0 grid gap-1">
                    <figcaption className="text-xs font-semibold text-muted-foreground">
                      Its message
                    </figcaption>
                    <p className="m-0 whitespace-pre-wrap break-words rounded-xl bg-muted/50 px-3 py-2 text-sm text-foreground">
                      {choice.message}
                    </p>
                  </figure>
                )}
              </div>
            )
          })}
          {from.onceSchedules > 0 && (
            <p className="m-0 text-sm text-muted-foreground">
              {from.onceSchedules === 1
                ? `${agent}’s one-time schedule is not offered: it is tied to its date.`
                : `${agent}’s ${from.onceSchedules} one-time schedules are not offered: each is tied to its date.`}
            </p>
          )}
        </>
      ),
    },
  ]
}
