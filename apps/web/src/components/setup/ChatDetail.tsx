// The page of Chat, what Agents think with: the model behind every Agent's own, the models in
// use, and what each template and Agent runs on.

import type { ChatModelEntry, ModelsResponse } from '@bazilion/api-types'
import { Link } from '@tanstack/react-router'
import { Boxes, LifeBuoy, Plus } from 'lucide-react'
import { useCallback, useMemo, useState } from 'react'
import {
  agentCount,
  fallbackBlocked,
  fallbackConcerns,
  readsLine,
  takingSetupFallback,
} from '../../lib/abilities'
import { api, errorMessage } from '../../lib/api'
import { menuGroups, modelName, usedByLine } from '../../lib/model-facts'
import { fallbackHint } from '../agent/AgentModel'
import { ModelMenu } from '../ModelMenu'
import { NO_FALLBACK, setupFallbackLabel } from '../manage/AgentTemplateCards'
import { OVERRULED, SaveBar, saveStatus } from '../ui/form'
import { CardEmpty, CardForm, CardList, GroupHeader, ListRow, Notice, SetupCard } from '../ui/parts'
import type { Everyone } from './MediaDetail'
import { ChoiceDialog, type Chooser, WhoChoosesCard } from './WhoChooses'

export function ChatDetail({
  models,
  everyone,
  onChanged,
}: {
  models: ModelsResponse
  everyone: Everyone
  onChanged: () => Promise<void>
}) {
  const { chat } = models
  const [changing, setChanging] = useState<{ kind: Chooser['kind']; id: string } | null>(null)
  const change = useCallback((kind: Chooser['kind'], id: string) => setChanging({ kind, id }), [])
  const who = useMemo(() => whoRuns(models, everyone), [models, everyone])
  return (
    <>
      <FallbackCard key={models.fallback.selected ?? ''} models={models} onChanged={onChanged} />
      <SetupCard
        labelledBy="ability-models"
        icon={<Boxes className="size-5" />}
        title="Models you can choose from"
        description="Each comes from one of your accounts, where models are added and removed."
        action={
          <Link to="/config/accounts" search={{ pick: true }} className="ghost-btn no-underline">
            <Plus className="size-4" aria-hidden="true" />
            Add chat models
          </Link>
        }
      >
        {chat.length === 0 ? (
          <CardEmpty title="No chat model yet">
            Connect an account that gives one under Accounts and apps.
          </CardEmpty>
        ) : (
          menuGroups(chat).map((group) => (
            <section key={group.provider} aria-label={group.name}>
              <GroupHeader
                title={group.name}
                meta={group.trouble}
                action={
                  <Link to="/config/accounts" search={{ open: group.provider }}>
                    Open the account
                  </Link>
                }
              />
              <CardList>
                {group.models.map((model) => (
                  <ListRow
                    key={model.value}
                    title={modelName(model)}
                    meta={
                      <>
                        <span>{readsLine(model)}</span>
                        <span>{chatUse(model, models.fallback.selected)}</span>
                      </>
                    }
                  />
                ))}
              </CardList>
            </section>
          ))
        )}
      </SetupCard>
      <WhoChoosesCard
        who={who}
        description="A new Agent takes its template’s models. Each can have its own."
        onChange={change}
      />
      {changing && (
        <ChangeDialog
          key={`${changing.kind}:${changing.id}`}
          target={changing}
          models={models}
          everyone={everyone}
          onClose={() => setChanging(null)}
          onChanged={onChanged}
        />
      )}
    </>
  )
}

function chatUse(model: ChatModelEntry, setupFallback: string | null): string {
  const runs = model.usedBy.agents > 0 || model.usedBy.templates.length > 0
  const uses = [
    runs ? usedByLine(model.usedBy) : null,
    model.fallbackFor.length > 0
      ? `fallback for ${agentCount(model.fallbackFor.length)}`
      : model.value === setupFallback
        ? 'the fallback'
        : null,
  ].filter(Boolean)
  return uses.length > 0 ? uses.join(' · ') : 'Not used yet'
}

/** Every template and Agent, with the model it runs on and the one behind it. */
function whoRuns({ chat }: ModelsResponse, { templates, agents, teams }: Everyone): Chooser[] {
  const names = new Map(chat.map((model) => [model.value, modelName(model)]))
  const named = (value: string) => names.get(value) ?? `${value} (not in Chat)`
  const behind = (value: string | null) =>
    value === null ? '' : value === NO_FALLBACK ? ', no fallback' : `, then ${named(value)}`
  const byId = new Map(templates.map((template) => [template.id, template]))
  const teamNames = new Map(teams.map((team) => [team.id, team.name]))
  return [
    ...templates.map(
      ({ id, name, defaultModel, fallbackModel }): Chooser => ({
        kind: 'template',
        id,
        name: name || id,
        text: `${named(defaultModel)}${behind(fallbackModel)}`,
        own: true,
      }),
    ),
    ...agents.map(({ id, name, teamId, profileId, modelOverride, fallbackModel }): Chooser => {
      const template = byId.get(profileId)
      const team = teamNames.get(teamId)
      const model = modelOverride ?? template?.defaultModel ?? ''
      return {
        kind: 'agent',
        id,
        name,
        text: `${named(model)}${modelOverride ? '' : ', its template’s'}${behind(fallbackModel)}`,
        own: modelOverride !== null || fallbackModel !== null,
        ...(team ? { team } : {}),
      }
    }),
  ]
}

/** The model that answers when a provider refuses a reply, for whoever has none of their own. */
function FallbackCard({
  models,
  onChanged,
}: {
  models: ModelsResponse
  onChanged: () => Promise<void>
}) {
  const { chat, fallback } = models
  const saved = fallback.selected ?? ''
  const [picked, setPicked] = useState(saved)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [overruled, setOverruled] = useState(false)
  const takers = takingSetupFallback(fallback)
  const chosen = chat.find((model) => model.value === picked)
  const concerns = chosen ? fallbackConcerns(chosen, chat, takers) : null
  const blocked = fallbackBlocked(chosen)

  async function save(event: React.FormEvent) {
    event.preventDefault()
    if (picked === saved || busy) return
    setBusy(true)
    setError(null)
    try {
      await api('/api/config/fields/BAZILION_FALLBACK_MODEL', {
        method: picked ? 'PUT' : 'DELETE',
        ...(picked ? { body: { value: picked } } : {}),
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
      icon={<LifeBuoy className="size-5" />}
      title="For every Agent"
      description="Each Agent has a model of its own. This one answers a turn once when that one’s provider refuses it: a usage limit, an outage, a sign-in that ran out."
    >
      <CardForm onSubmit={save}>
        <div className="max-w-xl">
          <ModelMenu
            kit
            label="Fallback, when the provider refuses"
            value={picked}
            models={chat}
            inherited={{ label: 'None: a refused reply fails' }}
            disabled={busy}
            onChange={(value) => {
              setError(null)
              setOverruled(false)
              setPicked(value)
            }}
          />
        </div>
        {blocked && <Notice tone="warning">{blocked}</Notice>}
        {chosen && concerns && concerns.sameAccount > 0 && (
          <Notice tone="warning">
            It is on the same account as the model of {agentCount(concerns.sameAccount)}: a usage
            limit stops both.
          </Notice>
        )}
        {chosen && concerns && concerns.textOnly > 0 && (
          <Notice
            tone="warning"
            title={`${modelName(chosen)} ${chosen.images === false ? 'reads text only' : 'may read text only'}`}
          >
            When it answers for an Agent whose model reads pictures ({agentCount(concerns.textOnly)}
            ), the pictures in the conversation are left out of that turn.
          </Notice>
        )}
        <SaveBar
          busy={busy}
          disabled={picked === saved}
          status={
            overruled
              ? OVERRULED
              : saveStatus({
                  error,
                  dirty: picked !== saved,
                  saved: false,
                  footnote: 'For every Agent that did not choose its own.',
                })
          }
        />
      </CardForm>
    </SetupCard>
  )
}

function ChangeDialog({
  target,
  models,
  everyone,
  onClose,
  onChanged,
}: {
  target: { kind: Chooser['kind']; id: string }
  models: ModelsResponse
  everyone: Everyone
  onClose: () => void
  onChanged: () => Promise<void>
}) {
  const { chat } = models
  const template = everyone.templates.find((entry) => entry.id === target.id)
  const agent = everyone.agents.find((entry) => entry.id === target.id)
  const isTemplate = target.kind === 'template'
  const its = isTemplate
    ? undefined
    : everyone.templates.find((entry) => entry.id === agent?.profileId)
  const stored = {
    model: (isTemplate ? template?.defaultModel : agent?.modelOverride) ?? '',
    fallback: (isTemplate ? template?.fallbackModel : agent?.fallbackModel) ?? '',
  }
  const [model, setModel] = useState(stored.model)
  const [fallback, setFallback] = useState(stored.fallback)
  const own = model || its?.defaultModel || ''
  const behind =
    fallback === '' ? models.fallback.selected : fallback === NO_FALLBACK ? null : fallback
  if (isTemplate ? !template : !agent) return null
  const name = isTemplate ? template?.name || target.id : agent?.name
  return (
    <ChoiceDialog
      title={`Chat: ${name}`}
      description={
        isTemplate
          ? 'The Agents on its model move with it. The fallback is for the Agents you make from now on.'
          : 'For this Agent alone, from its next turn.'
      }
      dirty={model !== stored.model || fallback !== stored.fallback}
      onClose={onClose}
      onSave={async () => {
        await api(`/api/${isTemplate ? 'profiles' : 'agents'}/${encodeURIComponent(target.id)}`, {
          method: 'PATCH',
          body: {
            ...(model !== stored.model
              ? isTemplate
                ? { defaultModel: model }
                : { modelOverride: model || null }
              : {}),
            ...(fallback !== stored.fallback ? { fallbackModel: fallback || null } : {}),
          },
        })
        await onChanged()
      }}
    >
      <ModelMenu
        kit
        label="Model"
        value={model}
        models={chat}
        {...(isTemplate
          ? { required: true }
          : { inherited: { label: 'The template’s model', model: its?.defaultModel ?? '' } })}
        onChange={setModel}
      />
      <div className="grid gap-1.5">
        <ModelMenu
          kit
          label="Fallback"
          value={fallback}
          models={chat}
          inherited={{ label: setupFallbackLabel(models.fallback.selected, chat) }}
          none={{ value: NO_FALLBACK, label: 'None', detail: 'a refused reply fails' }}
          onChange={setFallback}
        />
        <p className="m-0 text-sm text-muted-foreground">{fallbackHint(own, behind, chat)}</p>
      </div>
    </ChoiceDialog>
  )
}
