import type {
  Ability,
  ChatModelEntry,
  ModelsResponse,
  ProviderConfigEntry,
  SetProviderModelsResponse,
} from '@bazilion/api-types'
import { Plus, Settings } from 'lucide-react'
import { memo, useState } from 'react'
import { ABILITY_NAMES, agentCount, MEDIA_ORDER, mediaChoice, readsLine } from '../../lib/abilities'
import { api, errorMessage } from '../../lib/api'
import {
  aliasLine,
  credentialLine,
  formatContext,
  modelName,
  providerStatus,
  usedByLine,
  windowLine,
} from '../../lib/model-facts'
import { cn } from '../../lib/utils'
import { Button } from '../Button'
import { ConfirmDialog } from '../ConfirmDialog'
import { CARD_ROW as ROW, SetupCard } from '../ui/parts'
import { ModelWindowDialog } from './ModelWindowDialog'
import { ProviderAvatar, StateChip } from './provider-parts'

/**
 * Accounts: where the models come from. Each says what it gives (in use, or could), and its chat
 * models are listed inside it with what each reads and who runs on it.
 */
export function AccountsSection({
  providers,
  models,
  total,
  now,
  onOpen,
  onAdd,
  onPick,
  onChanged,
}: {
  /** The providers on the page. */
  providers: ProviderConfigEntry[]
  models: ModelsResponse
  /** How many providers Bazilion knows. */
  total: number
  now: number
  /** Open a provider's settings. */
  onOpen: (id: string) => void
  onAdd: () => void
  /** Add chat models from one provider. */
  onPick: (id: string) => void
  onChanged: () => Promise<void>
}) {
  const inUse = usedAbilities(models)
  return (
    <section aria-labelledby="setup-accounts" className="grid min-w-0 gap-3">
      <div className="flex flex-wrap items-end gap-x-4 gap-y-2 pt-2">
        <div className="min-w-0 flex-1 basis-64">
          <h2
            id="setup-accounts"
            className="m-0 scroll-mt-24 font-body text-lg font-semibold text-foreground"
          >
            Accounts
          </h2>
          <p className="m-0 text-sm text-muted-foreground">
            Where the models come from. Each account says what it gives, and its chat models live
            inside it.
          </p>
        </div>
        <Button variant="primary" onClick={onAdd}>
          <Plus className="size-4" aria-hidden="true" />
          Add a provider
        </Button>
      </div>
      {providers.map((provider) => (
        <AccountCard
          key={provider.id}
          provider={provider}
          chat={models.chat}
          inUse={inUse.get(provider.id) ?? NONE}
          now={now}
          onOpen={onOpen}
          onPick={onPick}
          onChanged={onChanged}
        />
      ))}
      {providers.length === 0 && (
        <div className="rounded-2xl border border-border bg-card px-5 py-5 text-sm text-muted-foreground">
          No account yet. Add one to give your Agents a model.
        </div>
      )}
      <p className="m-0 text-sm text-muted-foreground">
        {total - providers.length} more can be added: a ChatGPT plan, API keys from OpenAI,
        Anthropic, Google and many others, or a model server on this computer.
      </p>
    </section>
  )
}

const NONE: ReadonlySet<Ability | 'fallback'> = new Set()

/** What each provider is doing for Agents now: chat, the fallback, a media ability. */
function usedAbilities(models: ModelsResponse): Map<string, Set<Ability | 'fallback'>> {
  const used = new Map<string, Set<Ability | 'fallback'>>()
  const add = (provider: string, ability: Ability | 'fallback') =>
    used.set(provider, new Set([...(used.get(provider) ?? []), ability]))
  for (const model of models.chat) {
    if (model.usedBy.agents > 0 || model.usedBy.templates.length > 0) add(model.provider, 'chat')
    if (model.fallbackFor.length > 0) add(model.provider, 'fallback')
  }
  for (const ability of MEDIA_ORDER) {
    const choice = mediaChoice(models, ability)
    const route = choice.routes.find((entry) => entry.id === choice.selected && entry.ready)
    if (route) add(route.provider, ability)
  }
  return used
}

const AccountCard = memo(function AccountCard({
  provider,
  chat,
  inUse,
  now,
  onOpen,
  onPick,
  onChanged,
}: {
  provider: ProviderConfigEntry
  chat: ChatModelEntry[]
  inUse: ReadonlySet<Ability | 'fallback'>
  now: number
  onOpen: (id: string) => void
  onPick: (id: string) => void
  onChanged: () => Promise<void>
}) {
  const models = chat.filter((model) => model.provider === provider.id)
  const status = providerStatus(provider, now)
  const gives: Array<Ability | 'fallback'> = [
    ...provider.gives,
    ...(inUse.has('fallback') ? (['fallback'] as const) : []),
  ]
  const chats = provider.gives.includes('chat')
  return (
    <SetupCard
      labelledBy={`account-${provider.id}`}
      icon={<ProviderAvatar name={provider.displayName} tone={status.tone} />}
      title={provider.displayName}
      description={credentialLine(provider)}
      action={
        <div className="flex items-center gap-2">
          <StateChip provider={provider} now={now} />
          <Button
            variant="ghost"
            aria-label={`Settings of ${provider.displayName}`}
            onClick={() => onOpen(provider.id)}
          >
            <Settings className="size-4" aria-hidden="true" />
            Settings
          </Button>
        </div>
      }
    >
      <div className={cn(ROW, 'gap-y-2 py-2.5')}>
        <span className="text-xs font-bold uppercase tracking-[0.08em] text-muted-foreground">
          Gives
        </span>
        <ul
          aria-label={`What ${provider.displayName} gives`}
          className="m-0 flex list-none flex-wrap gap-1.5 p-0"
        >
          {gives.map((ability) => (
            <li key={ability}>
              <GiveChip
                label={ability === 'fallback' ? 'Fallback' : ABILITY_NAMES[ability]}
                used={inUse.has(ability)}
              />
            </li>
          ))}
        </ul>
      </div>
      {chats && provider.enabled && (
        <ChatModels provider={provider} models={models} onChanged={onChanged} />
      )}
      {chats && provider.enabled && (
        <div className={cn(ROW, 'py-2')}>
          <Button variant="ghost" onClick={() => onPick(provider.id)}>
            <Plus className="size-4" aria-hidden="true" />
            Add a model from {provider.displayName}
          </Button>
        </div>
      )}
    </SetupCard>
  )
})

/** An ability an account gives: filled while Agents use it from here, outlined while it could. */
function GiveChip({ label, used }: { label: string; used: boolean }) {
  return (
    <span
      className={cn(
        'inline-flex min-h-7 items-center rounded-full border px-3 text-xs font-semibold',
        used
          ? 'border-primary bg-primary text-primary-foreground'
          : 'border-primary/30 bg-accent/40 text-accent-foreground',
      )}
    >
      {label}
      <span className="sr-only">{used ? ', in use from this account' : ', not used from it'}</span>
    </span>
  )
}

/** An account's chat models: what each reads, its window, who runs on it. */
function ChatModels({
  provider,
  models,
  onChanged,
}: {
  provider: ProviderConfigEntry
  models: ChatModelEntry[]
  onChanged: () => Promise<void>
}) {
  const [removing, setRemoving] = useState<ChatModelEntry | null>(null)
  const [sizing, setSizing] = useState<ChatModelEntry | null>(null)
  const [error, setError] = useState<string | null>(null)
  const down = provider.state === 'failing' || provider.state === 'incomplete'

  async function remove(model: ChatModelEntry) {
    const kept = models.filter((entry) => entry.id !== model.id).map((entry) => entry.id)
    await api<SetProviderModelsResponse>(
      `/api/config/providers/${encodeURIComponent(model.provider)}/models`,
      { method: 'PUT', body: { models: kept } },
    )
    await onChanged()
  }
  function askToRemove(model: ChatModelEntry) {
    setError(null)
    // A model nobody runs on leaves at once; one in use is asked about first.
    if (inUse(model)) setRemoving(model)
    else remove(model).catch((cause) => setError(errorMessage(cause)))
  }

  if (models.length === 0) {
    return (
      <div className={cn(ROW, 'py-4 text-sm text-muted-foreground')}>
        No chat model from {provider.displayName} yet.
      </div>
    )
  }
  return (
    <>
      <div
        aria-hidden="true"
        className={`${ROW} hidden bg-muted/50 py-2 text-xs font-bold uppercase tracking-[0.08em] text-muted-foreground lg:flex`}
      >
        <span className="min-w-0 flex-[2] basis-52">Chat model</span>
        <span className="w-36 shrink-0">Reads</span>
        <span className="w-24 shrink-0">Reasoning</span>
        <span className="min-w-0 flex-[1.4] basis-40">Window</span>
        <span className="min-w-0 flex-[1.4] basis-40">In use</span>
        <span className="w-20 shrink-0" />
      </div>
      {models.map((model) => (
        <ModelLine
          key={model.value}
          model={model}
          down={down}
          onSize={setSizing}
          onRemove={askToRemove}
        />
      ))}
      {error && (
        <div role="alert" className={`${ROW} py-3 text-sm text-danger`}>
          {error}
        </div>
      )}
      <ModelWindowDialog model={sizing} onClose={() => setSizing(null)} onSaved={onChanged} />
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open) setRemoving(null)
        }}
        title={`Remove ${removing ? modelName(removing) : ''} from Chat?`}
        description={removing && <RemovingWhat model={removing} />}
        confirmLabel="Remove from Chat"
        onConfirm={async () => {
          if (removing) await remove(removing)
        }}
      />
    </>
  )
}

function inUse(model: ChatModelEntry): boolean {
  return (
    model.usedBy.agents > 0 || model.usedBy.templates.length > 0 || model.fallbackFor.length > 0
  )
}

/** Who loses what when a model leaves Chat. */
function RemovingWhat({ model }: { model: ChatModelEntry }) {
  const runs = model.usedBy.agents > 0 || model.usedBy.templates.length > 0
  return (
    <p className="m-0">
      {runs && <>It is used by {usedByLine(model.usedBy)}. </>}
      {model.usedBy.agents > 0 &&
        'Those Agents are refused until you give them another model in their Agent tab. '}
      {model.usedBy.templates.length > 0 &&
        'An Agent template on it moves to another model by itself. '}
      {model.fallbackFor.length > 0 &&
        `It is the fallback of ${agentCount(model.fallbackFor.length)}, who have none while it is out of Chat.`}
    </p>
  )
}

/** "4 Agents, Default template · fallback for 14", or that nobody uses it. */
function inUseLine(model: ChatModelEntry): string {
  const runs = model.usedBy.agents > 0 || model.usedBy.templates.length > 0
  const fallbacks = model.fallbackFor.length
  if (!runs) return fallbacks > 0 ? `Fallback for ${agentCount(fallbacks)}` : 'Not used yet'
  return fallbacks > 0
    ? `${usedByLine(model.usedBy)} · fallback for ${agentCount(fallbacks)}`
    : usedByLine(model.usedBy)
}

const ModelLine = memo(function ModelLine({
  model,
  down,
  onSize,
  onRemove,
}: {
  model: ChatModelEntry
  down: boolean
  onSize: (model: ChatModelEntry) => void
  onRemove: (model: ChatModelEntry) => void
}) {
  const window = windowLine(model.window)
  const name = modelName(model)
  return (
    <div className={`${ROW} min-h-16 py-2.5`}>
      <div className="min-w-0 flex-[2] basis-52">
        <div className="text-base font-semibold text-foreground">{name}</div>
        {model.name && (
          <div className="break-all font-mono text-xs text-muted-foreground">{model.id}</div>
        )}
        {model.aliasOf && (
          <div className="text-xs text-muted-foreground">{aliasLine(model.aliasOf)}</div>
        )}
      </div>
      <div className="w-36 shrink-0 text-sm text-muted-foreground">
        <span className="lg:hidden">Reads </span>
        {readsLine(model)}
      </div>
      <div className="w-24 shrink-0 text-sm text-muted-foreground">
        <span className="lg:hidden">Reasoning: </span>
        {model.reasoning === true ? 'Yes' : model.reasoning === false ? 'No' : 'Not known'}
      </div>
      <div
        className={cn(
          'flex min-w-0 flex-[1.4] basis-40 flex-wrap items-center gap-x-2 gap-y-1 text-sm',
          down || window?.missing ? 'font-semibold text-warning' : 'text-muted-foreground',
        )}
      >
        <span>
          {down
            ? `${model.providerName} is not working`
            : (window?.text ?? `${formatContext(model.contextWindow) ?? 'Not known'} context`)}
        </span>
        {model.window.settable && (
          <Button
            variant="ghost"
            className="min-h-8 px-3 py-1 text-xs"
            aria-label={`${model.window.set ? 'Change' : 'Set'} the context window of ${name}`}
            onClick={() => onSize(model)}
          >
            {model.window.set ? 'Change' : 'Set'}
          </Button>
        )}
      </div>
      <div className="min-w-0 flex-[1.4] basis-40 text-sm text-muted-foreground">
        {inUseLine(model)}
      </div>
      <Button
        variant="danger"
        className="min-h-8 w-20 shrink-0 px-3 py-1 text-xs"
        aria-label={`Remove ${name} from Chat`}
        onClick={() => onRemove(model)}
      >
        Remove
      </Button>
    </div>
  )
})
