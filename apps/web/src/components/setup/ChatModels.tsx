import type {
  ChatModelEntry,
  ProviderConfigEntry,
  SetProviderModelsResponse,
} from '@bazilion/api-types'
import { memo, useCallback, useRef, useState } from 'react'
import { agentCount, readsLine } from '../../lib/abilities'
import { api, errorMessage } from '../../lib/api'
import {
  aliasLine,
  formatContext,
  modelName,
  selectorLine,
  usedByLine,
  windowLine,
} from '../../lib/model-facts'
import { cn } from '../../lib/utils'
import { Button } from '../Button'
import { ConfirmDialog } from '../ConfirmDialog'
import { CARD_ROW as ROW } from '../ui/parts'
import { ModelWindowDialog } from './ModelWindowDialog'

/** An account's chat models: what each reads, its window, who runs on it. */
export function ChatModels({
  provider,
  models,
  unlisted,
  onChanged,
}: {
  provider: ProviderConfigEntry
  models: ChatModelEntry[]
  /** The ones its server's list, read just now, no longer has. */
  unlisted: ReadonlySet<string>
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
  const latest = useRef(remove)
  latest.current = remove
  // The same function for the life of the list: a dialog opened over it draws none of its rows.
  const askToRemove = useCallback((model: ChatModelEntry) => {
    setError(null)
    // A model nobody runs on leaves at once; one in use is asked about first.
    if (inUse(model)) setRemoving(model)
    else latest.current(model).catch((cause) => setError(errorMessage(cause)))
  }, [])

  if (models.length === 0) {
    return (
      <div className={cn(ROW, 'py-4 text-sm text-muted-foreground')}>
        {provider.enabled || provider.models.length === 0
          ? 'None of its models is in Chat.'
          : `${provider.models.join(', ')}: out of Chat while this is turned off.`}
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
          unlisted={unlisted.has(model.id)}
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
  unlisted,
  onSize,
  onRemove,
}: {
  model: ChatModelEntry
  down: boolean
  unlisted: boolean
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
        {unlisted && (
          <div className="text-xs font-semibold text-warning">No longer listed by the server</div>
        )}
        {model.aliasOf && (
          <div className="text-xs text-muted-foreground">{aliasLine(model.aliasOf)}</div>
        )}
        {model.description && (
          <div className="text-xs text-muted-foreground">{model.description}</div>
        )}
        {model.oneOf && (
          <div className="text-xs text-muted-foreground">{selectorLine(model.oneOf)}</div>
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
