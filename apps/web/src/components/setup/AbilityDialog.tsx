import type {
  ChatModelEntry,
  ModelsResponse,
  SpeakRequest,
  SpeechVoicesResponse,
} from '@bazilion/api-types'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import {
  agentCount,
  type Choosable,
  fallbackBlocked,
  fallbackConcerns,
  MEDIA,
  type MediaAbility,
  mediaChoice,
  readsLine,
  takingSetupFallback,
} from '../../lib/abilities'
import { api, apiFetch, errorMessage } from '../../lib/api'
import { modelName } from '../../lib/model-facts'
import { useResource } from '../../lib/use-resource'
import { cn } from '../../lib/utils'
import { Button } from '../Button'
import { Dialog, DialogActions } from '../Dialog'
import { SelectField } from '../ui/form'
import { Notice } from '../ui/parts'

const ROW =
  'm-0 flex min-h-[3.25rem] items-center gap-3 rounded-xl border px-3.5 py-2 text-left transition-colors'

/** The chooser of one ability, over the Models page. */
export function AbilityDialog({
  ability,
  route,
  models,
  onClose,
  onChanged,
  onConnect,
}: {
  ability: Choosable
  /** A way to start chosen, when it is ready: the one whose account was just connected. */
  route?: string
  models: ModelsResponse
  onClose: () => void
  /** Reload the page's data after a save. */
  onChanged: () => Promise<void>
  /** Connect the account a way needs, then come back to this chooser with it chosen. */
  onConnect: (ability: MediaAbility, route: { id: string; provider: string }) => void
}) {
  if (ability === 'fallback') {
    return <FallbackChooser models={models} onClose={onClose} onChanged={onChanged} />
  }
  if (ability === 'review') {
    return <ReviewChooser models={models} onClose={onClose} onChanged={onChanged} />
  }
  return (
    <MediaChooser
      ability={ability}
      {...(route ? { route } : {})}
      models={models}
      onClose={onClose}
      onChanged={onChanged}
      onConnect={onConnect}
    />
  )
}

/** Save a setting that names a model, or clear it; the page reloads, and the dialog closes. */
function useSave(field: string, onChanged: () => Promise<void>, onClose: () => void) {
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  async function save(value: string | null) {
    setSaving(true)
    setError(null)
    try {
      await api(`/api/config/fields/${field}`, {
        method: value ? 'PUT' : 'DELETE',
        ...(value ? { body: { value } } : {}),
      })
      await onChanged()
      onClose()
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setSaving(false)
    }
  }
  return { saving, error, save }
}

function Actions({
  saving,
  changed,
  onCancel,
  onSave,
}: {
  saving: boolean
  changed: boolean
  onCancel: () => void
  onSave: () => void
}) {
  return (
    <DialogActions>
      <Button variant="ghost" disabled={saving} onClick={onCancel}>
        Cancel
      </Button>
      <Button variant="primary" disabled={saving || !changed} onClick={onSave}>
        {saving ? 'Saving…' : 'Save'}
      </Button>
    </DialogActions>
  )
}

/** A choice of the list: a radio with what it is, and what to know about it. */
function Choice({
  name,
  value,
  picked,
  disabled = false,
  onPick,
  title,
  detail,
  tail,
  children,
}: {
  name: string
  value: string
  picked: string
  disabled?: boolean
  onPick: (value: string) => void
  title: ReactNode
  detail?: ReactNode
  tail?: ReactNode
  children?: ReactNode
}) {
  const chosen = picked === value
  return (
    <label
      className={cn(
        ROW,
        chosen ? 'border-primary bg-accent/40' : 'border-transparent',
        disabled ? 'cursor-default' : 'cursor-pointer hover:bg-accent/30',
      )}
    >
      <input
        type="radio"
        name={name}
        value={value}
        checked={chosen}
        disabled={disabled}
        onChange={() => onPick(value)}
        className="m-0 size-[18px] shrink-0 accent-[var(--color-sapphire)]"
      />
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-semibold text-foreground">{title}</span>
        {detail && <span className="block text-xs text-muted-foreground">{detail}</span>}
        {children}
      </span>
      {tail && <span className="shrink-0">{tail}</span>}
    </label>
  )
}

/** Images, video, music and sound, speech, transcription: one model for every Agent, or none. */
function MediaChooser({
  ability,
  route: start,
  models,
  onClose,
  onChanged,
  onConnect,
}: {
  ability: MediaAbility
  route?: string
  models: ModelsResponse
  onClose: () => void
  onChanged: () => Promise<void>
  onConnect: (ability: MediaAbility, route: { id: string; provider: string }) => void
}) {
  const info = MEDIA[ability]
  const choice = mediaChoice(models, ability)
  const [picked, setPicked] = useState(
    choice.routes.some((route) => route.id === start && route.ready)
      ? (start as string)
      : choice.selected,
  )
  const { saving, error, save } = useSave(info.field, onChanged, onClose)
  const savedReady = choice.routes.some((route) => route.id === choice.selected && route.ready)

  return (
    <Dialog
      title={info.name}
      description={`${info.description} One choice for every Agent.`}
      onClose={onClose}
      busy={saving}
      className="max-w-xl"
    >
      <fieldset className="m-0 grid gap-1 border-0 p-0">
        <legend className="mb-1 text-sm font-semibold text-foreground">{info.name} model</legend>
        <Choice
          name={`ability-${ability}`}
          value="off"
          picked={picked}
          onPick={setPicked}
          title="Off"
          detail={info.offText}
        />
        {choice.routes.map((route) => (
          <Choice
            key={route.id}
            name={`ability-${ability}`}
            value={route.id}
            picked={picked}
            disabled={!route.ready}
            onPick={setPicked}
            title={route.model}
            detail={`${route.providerName} · ${route.ready ? route.billing : `needs ${route.needs}`}`}
            tail={
              route.ready ? null : (
                <Button variant="ghost" onClick={() => onConnect(ability, route)}>
                  {route.provider === 'openai-codex' ? 'Sign in' : `Connect ${route.providerName}`}
                </Button>
              )
            }
          />
        ))}
      </fieldset>
      {ability === 'speech' && savedReady && picked === choice.selected && (
        <VoiceRow chosen={models.speech.voice} onChanged={onChanged} />
      )}
      {error && (
        <Notice role="alert" tone="danger">
          {error}
        </Notice>
      )}
      <Actions
        saving={saving}
        changed={picked !== choice.selected}
        onCancel={onClose}
        onSave={() => void save(picked)}
      />
    </Dialog>
  )
}

/** The voice the speech model reads in, from its provider's list, with a sample to hear. */
function VoiceRow({
  chosen,
  onChanged,
}: {
  chosen: string | null
  onChanged: () => Promise<void>
}) {
  const voices = useResource(
    (signal) => api<SpeechVoicesResponse>('/api/speech/voices', { signal }),
    [],
  )
  const [error, setError] = useState<string | null>(null)
  const [playing, setPlaying] = useState(false)
  const player = useRef<HTMLAudioElement | null>(null)
  useEffect(() => () => player.current?.pause(), [])
  const list = voices.data?.voices ?? []
  const current = chosen && list.some((voice) => voice.id === chosen) ? chosen : (list[0]?.id ?? '')

  async function choose(id: string) {
    setError(null)
    try {
      await api('/api/config/fields/BAZILION_SPEECH_VOICE', { method: 'PUT', body: { value: id } })
      await onChanged()
    } catch (cause) {
      setError(errorMessage(cause))
    }
  }

  async function sample() {
    const voice = list.find((entry) => entry.id === current)
    setError(null)
    setPlaying(true)
    try {
      const body: SpeakRequest = {
        text: `Hello, this is ${voice?.name ?? 'the voice you chose'}. This is how your Agents will sound.`,
        ...(current ? { voice: current } : {}),
      }
      const response = await apiFetch('/api/speech', { body })
      const url = URL.createObjectURL(await response.blob())
      player.current?.pause()
      const audio = new Audio(url)
      player.current = audio
      audio.onended = () => {
        URL.revokeObjectURL(url)
        setPlaying(false)
      }
      await audio.play()
    } catch (cause) {
      setError(errorMessage(cause))
      setPlaying(false)
    }
  }

  return (
    <div className="flex flex-wrap items-end gap-3">
      {voices.error ? (
        <p role="alert" className="m-0 text-sm text-danger">
          The voices could not be listed: {voices.error}
        </p>
      ) : (
        <>
          <SelectField
            label="Voice"
            value={current}
            disabled={!voices.data || list.length === 0}
            placeholder={voices.data ? 'No voices listed' : 'Loading the voices…'}
            options={list.map((voice) => ({
              value: voice.id,
              label: voice.name,
              ...(voice.detail ? { hint: voice.detail } : {}),
            }))}
            onChange={(id) => void choose(id)}
            className="min-w-56 flex-1"
          />
          <Button variant="ghost" disabled={!current || playing} onClick={() => void sample()}>
            {playing ? 'Playing…' : 'Play a sample'}
          </Button>
        </>
      )}
      {error && (
        <p role="alert" className="m-0 basis-full text-sm text-danger">
          {error}
        </p>
      )}
    </div>
  )
}

/** The chat models by account, in the order Chat lists them. */
function byAccount(chat: readonly ChatModelEntry[]): Array<[string, ChatModelEntry[]]> {
  const groups = new Map<string, ChatModelEntry[]>()
  for (const model of chat)
    groups.set(model.providerName, [...(groups.get(model.providerName) ?? []), model])
  return [...groups]
}

/**
 * None, or one of Chat's models, by account. A value that is not in Chat any more stays a choice,
 * so that what is saved is always shown.
 */
function ChatChoices({
  name,
  chat,
  saved,
  picked,
  onPick,
  noneDetail,
  note,
}: {
  name: string
  chat: readonly ChatModelEntry[]
  saved: string
  picked: string
  onPick: (value: string) => void
  noneDetail: string
  /** What to know about a model, under its name. */
  note?: (model: ChatModelEntry) => ReactNode
}) {
  return (
    <div className="grid max-h-[50dvh] gap-1 overflow-y-auto pr-1">
      <Choice
        name={name}
        value=""
        picked={picked}
        onPick={onPick}
        title="None"
        detail={noneDetail}
      />
      {saved && !chat.some((model) => model.value === saved) && (
        <Choice
          name={name}
          value={saved}
          picked={picked}
          onPick={onPick}
          title={saved}
          detail="Not in Chat any more"
        />
      )}
      {byAccount(chat).map(([account, entries]) => (
        <fieldset key={account} className="m-0 grid gap-1 border-0 p-0">
          <legend className="m-0 mt-2 px-1 font-body text-xs font-bold uppercase tracking-[0.08em] text-muted-foreground">
            {account}
          </legend>
          {entries.map((model) => (
            <Choice
              key={model.value}
              name={name}
              value={model.value}
              picked={picked}
              onPick={onPick}
              title={modelName(model)}
              detail={readsLine(model)}
            >
              {note?.(model)}
            </Choice>
          ))}
        </fieldset>
      ))}
    </div>
  )
}

/** Setup's fallback: the model that answers when a provider refuses a reply (BAZ-128). */
function FallbackChooser({
  models,
  onClose,
  onChanged,
}: {
  models: ModelsResponse
  onClose: () => void
  onChanged: () => Promise<void>
}) {
  const { chat, fallback } = models
  const saved = fallback.selected ?? ''
  const [picked, setPicked] = useState(saved)
  const { saving, error, save } = useSave('BAZILION_FALLBACK_MODEL', onChanged, onClose)
  const takers = takingSetupFallback(fallback)
  const chosen = chat.find((model) => model.value === picked)
  const concerns = chosen ? fallbackConcerns(chosen, chat, takers) : null
  const own = fallback.spread.filter((share) => share.own).reduce((n, s) => n + s.agents.length, 0)

  return (
    <Dialog
      title="Fallback model"
      description="When a provider refuses a reply (a usage limit, an outage, an expired sign-in), this model answers that turn once. The next turn starts on the Agent’s own model again."
      onClose={onClose}
      busy={saving}
      className="top-[6dvh] max-h-[88dvh] max-w-xl translate-y-0 content-start"
    >
      <fieldset className="m-0 grid gap-1 border-0 p-0">
        <legend className="mb-1 text-sm font-semibold text-foreground">
          {takers.length === 0
            ? 'For every Agent that does not choose its own'
            : takers.length === 1
              ? 'For the Agent that did not choose its own'
              : `For the ${takers.length} Agents that did not choose their own`}
        </legend>
        <ChatChoices
          name="fallback"
          chat={chat}
          saved={saved}
          picked={picked}
          onPick={setPicked}
          noneDetail="A refused reply fails, and the turn stops there."
          note={(model) => {
            const { sameAccount } = fallbackConcerns(model, chat, takers)
            const blocked = fallbackBlocked(model)
            return (
              <>
                {blocked && (
                  <span className="block text-xs font-semibold text-warning">{blocked}</span>
                )}
                {sameAccount > 0 && (
                  <span className="block text-xs font-semibold text-warning">
                    Same account as the model of {agentCount(sameAccount)}: a usage limit stops
                    both.
                  </span>
                )}
              </>
            )
          }}
        />
      </fieldset>
      {chosen && concerns && concerns.textOnly > 0 && (
        <Notice
          tone="warning"
          title={`${modelName(chosen)} ${chosen.images === false ? 'reads text only' : 'may read text only'}`}
        >
          When it answers for an Agent whose model reads pictures ({agentCount(concerns.textOnly)}
          ), the pictures in the conversation are left out of that turn.
        </Notice>
      )}
      {own > 0 && (
        <p className="m-0 text-sm text-muted-foreground">
          {agentCount(own)}{' '}
          {own === 1
            ? 'chose its own in the Agent tab, and keeps it.'
            : 'chose their own in the Agent tab, and keep it.'}
        </p>
      )}
      {error && (
        <Notice role="alert" tone="danger">
          {error}
        </Notice>
      )}
      <Actions
        saving={saving}
        changed={picked !== saved}
        onCancel={onClose}
        onSave={() => void save(picked || null)}
      />
    </Dialog>
  )
}

/** Command review: the model that looks at a dangerous command first, or none. */
function ReviewChooser({
  models,
  onClose,
  onChanged,
}: {
  models: ModelsResponse
  onClose: () => void
  onChanged: () => Promise<void>
}) {
  const { chat, commandReview } = models
  const saved = commandReview.selected ?? ''
  const [picked, setPicked] = useState(saved)
  const { saving, error, save } = useSave('BAZILION_COMMAND_REVIEW_MODEL', onChanged, onClose)
  const asked = commandReview.approvalMode === 'review'
  return (
    <Dialog
      title="Command review"
      description="The model that looks at a dangerous command first: it allows it, refuses it or passes it to you. A cheap, fast model is enough: it reads one command at a time."
      onClose={onClose}
      busy={saving}
      className="top-[6dvh] max-h-[88dvh] max-w-xl translate-y-0 content-start"
    >
      <fieldset className="m-0 grid gap-1 border-0 p-0">
        <legend className="mb-1 text-sm font-semibold text-foreground">Review model</legend>
        <ChatChoices
          name="review"
          chat={chat}
          saved={saved}
          picked={picked}
          onPick={setPicked}
          noneDetail="Risky commands wait for you."
        />
      </fieldset>
      {!asked && (
        <Notice tone="neutral">
          Commands (Setup → Tools) does not ask a review model now: choose “A review model first”
          there for this one to look first.
        </Notice>
      )}
      {error && (
        <Notice role="alert" tone="danger">
          {error}
        </Notice>
      )}
      <Actions
        saving={saving}
        changed={picked !== saved}
        onCancel={onClose}
        onSave={() => void save(picked || null)}
      />
    </Dialog>
  )
}
