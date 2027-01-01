// The page of an ability a model of its own does (images, video, music and sound, transcription,
// speech, and the ones only a model server of yours does: a voice described or cloned, a picture
// as SVG, decisions, moderation): the default and the one behind it, the models there are, and
// who chose apart.

import type {
  AbilityEntry,
  Agent,
  MediaAbility,
  MediaRouteEntry,
  ModelsResponse,
  Profile,
  SpeakRequest,
  SpeechVoicesResponse,
  Team,
} from '@bazilion/api-types'
import { Link } from '@tanstack/react-router'
import { AudioLines, Boxes, Globe2 } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { followed, MEDIA, mediaModelName, OFF, routeUse } from '../../lib/abilities'
import { api, apiFetch, errorMessage } from '../../lib/api'
import { useResource } from '../../lib/use-resource'
import { Button } from '../Button'
import { OVERRULED, SaveBar, SelectField, saveStatus } from '../ui/form'
import {
  CardBody,
  CardForm,
  CardList,
  Chip,
  GroupHeader,
  ListRow,
  Notice,
  SetupCard,
} from '../ui/parts'
import { MediaChoice, type MediaDraft, mediaBody, mediaDraft } from './MediaChoice'
import { ChoiceDialog, type Chooser, WhoChoosesCard } from './WhoChooses'

/** Who can choose for themselves. Nobody before first run is settled. */
export interface Everyone {
  templates: Profile[]
  agents: Agent[]
  teams: Team[]
}

export function MediaDetail({
  ability,
  models,
  everyone,
  route,
  onChanged,
}: {
  ability: MediaAbility
  models: ModelsResponse
  everyone: Everyone
  /** A model to start chosen: the one whose account was just connected for it. */
  route?: string
  onChanged: () => Promise<void>
}) {
  const entry = models[ability]
  // Proposed once: what is saved after it is the owner's own choice.
  const proposed = useRef(route)
  const [changing, setChanging] = useState<{ kind: Chooser['kind']; id: string } | null>(null)
  const change = useCallback((kind: Chooser['kind'], id: string) => setChanging({ kind, id }), [])
  const who = useMemo(() => whoChooses(entry, everyone), [entry, everyone])
  const setup = { model: entry.selected, fallback: entry.fallback }
  const target = changing && targetOf(changing, everyone)
  return (
    <>
      <DefaultCard
        // Saved, it starts again from what is stored; so it does once the account just connected
        // for a model is there, which the page may hear of a moment after it opens.
        key={`${entry.selected}:${entry.fallback}:${proposed.current ?? ''}:${entry.routes.some((each) => each.id === proposed.current && each.ready)}`}
        ability={ability}
        entry={entry}
        route={proposed.current}
        onChanged={async () => {
          proposed.current = undefined
          await onChanged()
        }}
      />
      {ability === 'speech' &&
        entry.routes.some((each) => each.id === entry.selected && each.ready) && (
          <VoiceCard key={entry.selected} chosen={models.speech.voice} onChanged={onChanged} />
        )}
      <ModelsCard ability={ability} entry={entry} />
      <WhoChoosesCard
        who={who}
        description="Each follows the default until you choose for it. A new Agent follows its template."
        onChange={change}
      />
      {target && (
        <ChangeDialog
          key={`${target.kind}:${target.id}`}
          ability={ability}
          entry={entry}
          target={target}
          follows={followed(setup, target.template?.abilityModels[ability])}
          stored={mediaDraft(
            entry.chosenBy.find((each) => each.kind === target.kind && each.id === target.id),
          )}
          onClose={() => setChanging(null)}
          onChanged={onChanged}
        />
      )}
    </>
  )
}

interface Target {
  kind: Chooser['kind']
  id: string
  name: string
  /** An Agent's template. */
  template?: Profile
}

function targetOf(
  { kind, id }: { kind: Chooser['kind']; id: string },
  everyone: Everyone,
): Target | null {
  if (kind === 'template') {
    const template = everyone.templates.find((each) => each.id === id)
    return template ? { kind, id, name: template.name || template.id } : null
  }
  const agent = everyone.agents.find((each) => each.id === id)
  if (!agent) return null
  const template = everyone.templates.find((each) => each.id === agent.profileId)
  return { kind, id, name: agent.name, ...(template ? { template } : {}) }
}

/** Every template and Agent with what it chose, or that it follows. */
function whoChooses(entry: AbilityEntry, { templates, agents, teams }: Everyone): Chooser[] {
  const chosen = new Map(entry.chosenBy.map((each) => [`${each.kind}:${each.id}`, each]))
  const team = new Map(teams.map((each) => [each.id, each.name]))
  const line = (kind: Chooser['kind'], id: string, follows: string) => {
    const choice = chosen.get(`${kind}:${id}`)
    if (!choice) return { text: follows, own: false }
    if (choice.model === OFF) return { text: 'None', own: true }
    const model = choice.model ? mediaModelName(entry, choice.model) : follows
    const behind = choice.fallback
      ? choice.fallback === OFF
        ? 'no fallback'
        : `then ${mediaModelName(entry, choice.fallback)}`
      : null
    return { text: [model, behind].filter(Boolean).join(', '), own: true }
  }
  return [
    ...templates.map(
      ({ id, name }): Chooser => ({
        kind: 'template',
        id,
        name: name || id,
        ...line('template', id, 'Follows the default'),
      }),
    ),
    ...agents.map(({ id, name, teamId, profileId }): Chooser => {
      const teamName = team.get(teamId)
      return {
        kind: 'agent',
        id,
        name,
        ...line(
          'agent',
          id,
          chosen.has(`template:${profileId}`) ? 'Follows its template' : 'Follows the default',
        ),
        ...(teamName ? { team: teamName } : {}),
      }
    }),
  ]
}

function DefaultCard({
  ability,
  entry,
  route,
  onChanged,
}: {
  ability: MediaAbility
  entry: AbilityEntry
  route?: string
  onChanged: () => Promise<void>
}) {
  const info = MEDIA[ability]
  const stored: MediaDraft = { model: entry.selected, fallback: entry.fallback }
  const [draft, setDraft] = useState<MediaDraft>(() => {
    if (!entry.routes.some((each) => each.id === route && each.ready)) return stored
    // Its account was connected for this ability: it does what nothing does yet.
    return entry.selected === OFF || entry.selected === route
      ? { ...stored, model: route as string }
      : { ...stored, fallback: route as string }
  })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [overruled, setOverruled] = useState(false)
  const dirty = draft.model !== stored.model || draft.fallback !== stored.fallback
  const ready = entry.routes.some((each) => each.ready)

  async function save(event: React.FormEvent) {
    event.preventDefault()
    if (!dirty || busy) return
    setBusy(true)
    setError(null)
    try {
      await api('/api/config/fields', {
        method: 'PUT',
        body: { values: { [info.field]: draft.model, [info.fallbackField]: draft.fallback } },
      })
      await onChanged()
      // Saved, this form is replaced by one with the new choice, unless something overrules it.
      setOverruled(true)
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setBusy(false)
    }
  }

  return (
    <SetupCard
      labelledBy="ability-default"
      icon={<Globe2 className="size-5" />}
      title="For every Agent"
      description="Unless a template or an Agent chooses its own below."
    >
      <CardForm onSubmit={save}>
        {!ready && entry.selected === OFF ? (
          entry.routes.length > 0 ? (
            <Notice tone="neutral" title="None of your accounts can do this yet.">
              Connect one of the accounts below.
            </Notice>
          ) : (
            // Nothing hosted does it: only a model of the owner's own server.
            <Notice tone="neutral" title="None of your accounts has a model for this.">
              A llama-swap server of your own gives one. Connect it under{' '}
              <Link to="/config/accounts" className="underline underline-offset-2">
                Accounts and apps
              </Link>
              , or add such a model to the server you connected.
            </Notice>
          )
        ) : (
          <>
            <MediaChoice
              ability={ability}
              entry={entry}
              value={draft}
              whose="every Agent that did not choose"
              disabled={busy}
              onChange={(next) => {
                setError(null)
                setOverruled(false)
                setDraft(next)
              }}
            />
            {draft.model === OFF && (
              <p className="m-0 text-sm text-muted-foreground">{info.offText}</p>
            )}
            <SaveBar
              busy={busy}
              disabled={!dirty}
              status={
                overruled
                  ? OVERRULED
                  : saveStatus({
                      error,
                      dirty,
                      saved: false,
                      footnote:
                        'The fallback steps in when the provider cannot take a request: a usage limit, an outage, a sign-in that ran out. Not when it refuses what was asked for.',
                    })
              }
            />
          </>
        )}
      </CardForm>
    </SetupCard>
  )
}

/** The models an account of yours gives, and what each does; then the ones another would give. */
function ModelsCard({ ability, entry }: { ability: MediaAbility; entry: AbilityEntry }) {
  const ready = entry.routes.filter((route) => route.ready)
  const others = new Map<string, MediaRouteEntry[]>()
  for (const route of entry.routes) {
    if (!route.ready) others.set(route.provider, [...(others.get(route.provider) ?? []), route])
  }
  // Nothing to choose from and no account that would give one: no empty list.
  if (entry.routes.length === 0) return null
  return (
    <SetupCard
      labelledBy="ability-models"
      icon={<Boxes className="size-5" />}
      title="Models you can choose from"
      description="Each comes from one of your accounts."
    >
      <CardList aria-label="Models you can choose from">
        {ready.map((route) => {
          const use = routeUse(entry, route.id)
          return (
            <ListRow
              key={route.id}
              title={route.model}
              chip={use !== 'Not used yet' && <Chip tone="success">{use}</Chip>}
              meta={
                <>
                  <span>
                    <Link to="/config/accounts" search={{ open: route.provider }}>
                      {route.providerName}
                    </Link>
                  </span>
                  <span>{route.billing}</span>
                  {use === 'Not used yet' && <span>{use}</span>}
                </>
              }
            />
          )
        })}
      </CardList>
      {others.size > 0 && (
        <>
          <GroupHeader title="Add from another account" />
          <CardList aria-label="Add from another account">
            {[...others].map(([provider, routes]) => (
              <ListRow
                key={provider}
                title={routes[0]?.providerName}
                meta={
                  <>
                    <span>{routes.map((route) => route.model).join(', ')}</span>
                    <span>needs {routes[0]?.needs}</span>
                  </>
                }
                actions={
                  <Link
                    to="/config/accounts"
                    search={{
                      add: provider,
                      back: ability,
                      ...(routes[0] ? { route: routes[0].id } : {}),
                    }}
                    className="ghost-btn no-underline"
                  >
                    {provider === 'openai-codex' ? 'Sign in' : `Connect ${routes[0]?.providerName}`}
                  </Link>
                }
              />
            ))}
          </CardList>
        </>
      )}
    </SetupCard>
  )
}

function ChangeDialog({
  ability,
  entry,
  target,
  follows,
  stored,
  onClose,
  onChanged,
}: {
  ability: MediaAbility
  entry: AbilityEntry
  target: Target
  follows: ReturnType<typeof followed>
  stored: MediaDraft
  onClose: () => void
  onChanged: () => Promise<void>
}) {
  const [draft, setDraft] = useState(stored)
  const template = target.kind === 'template'
  return (
    <ChoiceDialog
      title={`${MEDIA[ability].name}: ${target.name}`}
      description={
        template
          ? 'For the Agents of this template that did not choose their own.'
          : 'For this Agent alone.'
      }
      dirty={draft.model !== stored.model || draft.fallback !== stored.fallback}
      onClose={onClose}
      onSave={async () => {
        await api(`/api/${template ? 'profiles' : 'agents'}/${encodeURIComponent(target.id)}`, {
          method: 'PATCH',
          body: { abilityModels: { [ability]: mediaBody(draft) } },
        })
        await onChanged()
      }}
    >
      <MediaChoice
        ability={ability}
        entry={entry}
        value={draft}
        follows={follows}
        whose={template ? 'its Agents' : 'this Agent'}
        onChange={setDraft}
      />
    </ChoiceDialog>
  )
}

/** The voice the default speech model reads in, from its provider's list, with a sample. */
function VoiceCard({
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
    <SetupCard
      labelledBy="ability-voice"
      icon={<AudioLines className="size-5" />}
      title="Voice"
      description="What the default model reads in. Another model speaks in its own first voice."
    >
      <CardBody>
        {voices.error ? (
          <Notice role="alert" title="The voices could not be listed.">
            {voices.error}
          </Notice>
        ) : (
          <div className="flex flex-wrap items-end gap-3">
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
              className="min-w-56"
            />
            <Button variant="ghost" disabled={!current || playing} onClick={() => void sample()}>
              {playing ? 'Playing…' : 'Play a sample'}
            </Button>
          </div>
        )}
        {error && (
          <p role="alert" className="m-0 text-sm text-danger">
            {error}
          </p>
        )}
      </CardBody>
    </SetupCard>
  )
}
