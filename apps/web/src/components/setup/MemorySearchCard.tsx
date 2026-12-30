// What memory search runs on, under the Memory search card: how notes are found now, the
// provider's models the search asks, the notes still to embed, and what the chosen search still
// needs, with the models the connected providers have for it. `bazilion memory status` says the
// same.

import type {
  MemoryModelNeed,
  MemorySearchMethod,
  MemorySearchStatus,
  SetFieldsResponse,
} from '@bazilion/api-types'
import { BrainCircuit } from 'lucide-react'
import { useEffect, useState } from 'react'
import { api, errorMessage } from '../../lib/api'
import { listed } from '../../lib/manage'
import { useResource } from '../../lib/use-resource'
import { Button } from '../Button'
import { CardBody, Chip, Fact, Facts, Notice, SetupCard } from '../ui/parts'

/** How often an open page looks again while notes are embedded. */
const LOOK_AGAIN_MS = 2_000

const FOUND: Record<MemorySearchMethod, string> = {
  keywords: 'By their words',
  meaning: 'By meaning',
  reranked: 'By meaning, reranked',
}

/** What each kind of model is for, the setting that names it, and who has one. */
const NEEDS: Record<
  MemoryModelNeed['kind'],
  {
    setting: string
    title: string
    until: string
    offered: (status: MemorySearchStatus) => string[]
    providers: (status: MemorySearchStatus) => string[]
  }
> = {
  embeddings: {
    setting: 'BAZILION_MEMORY_EMBEDDINGS',
    title: 'Searching by meaning needs an embedding model',
    until: 'Until one is chosen, Agents find notes by their words.',
    offered: (status) => status.offered.embeddings,
    providers: (status) => status.providers.embeddings,
  },
  reranking: {
    setting: 'BAZILION_MEMORY_RERANKER',
    title: 'Reranking needs a reranker',
    until: 'Until one is chosen, notes come in the order their words and meaning give.',
    offered: (status) => status.offered.rerankers,
    providers: (status) => status.providers.rerankers,
  },
}

/** Where a model comes from, when no connected provider says it has one. */
function whoHasOne(names: readonly string[]): string {
  const [have, which] = names.length === 1 ? ['has', 'it'] : ['have', 'one of them']
  return `${listed(names)} ${have} one: connect ${which} under Accounts and apps, then name its model above as provider:model.`
}

export function MemorySearchCard({
  onSettingChanged,
}: {
  /** After the card changed a setting: Setup shows what is stored now. */
  onSettingChanged: () => Promise<void>
}) {
  const data = useResource(
    (signal) => api<MemorySearchStatus>('/api/config/memory-search', { signal }),
    [],
  )
  const [problem, setProblem] = useState<string | null>(null)
  const [working, setWorking] = useState(false)
  const status = data.data
  const { reload } = data
  const embedding =
    status !== undefined && status.inUse !== 'keywords' && status.waiting > 0 && !status.error
  useEffect(() => {
    if (!embedding) return
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void reload()
    }, LOOK_AGAIN_MS)
    return () => clearInterval(timer)
  }, [embedding, reload])

  const ready = status !== undefined && status.inUse === status.chosen

  /** Names a model in its setting, then shows what is so now; what fails is said on the card. */
  async function choose(setting: string, model: string) {
    setProblem(null)
    setWorking(true)
    try {
      await api<SetFieldsResponse>('/api/config/fields', {
        method: 'PUT',
        body: { values: { [setting]: model } },
      })
      await onSettingChanged()
      await reload()
    } catch (error) {
      setProblem(errorMessage(error))
    } finally {
      setWorking(false)
    }
  }

  /** Embeds the notes that wait, after a run failed and its cause was put right. */
  async function embedAgain() {
    setProblem(null)
    setWorking(true)
    try {
      await api<MemorySearchStatus>('/api/config/memory-search/embed', { method: 'POST' })
      await reload()
    } catch (error) {
      setProblem(errorMessage(error))
    } finally {
      setWorking(false)
    }
  }

  return (
    <SetupCard
      labelledBy="memory-search-status"
      icon={<BrainCircuit className="size-5" />}
      title="How notes are found now"
      description="The models are your providers’: Bazilion runs none itself."
      action={
        status &&
        (status.error ? (
          <Chip tone="warning">Embedding failed</Chip>
        ) : ready ? (
          <Chip tone="success">{FOUND[status.inUse]}</Chip>
        ) : (
          <Chip tone="neutral">{FOUND[status.inUse]} for now</Chip>
        ))
      }
    >
      {(data.error || problem) && (
        <div className="border-t border-border px-4 py-3 sm:px-5">
          <Notice role="alert" title="That did not work.">
            {data.error ?? problem}
          </Notice>
        </div>
      )}
      {status && (
        <Facts>
          <Fact label="Notes are found" tone={ready ? 'success' : undefined}>
            {FOUND[status.inUse]}
          </Fact>
          {status.embeddings && <Fact label="Embedding model">{status.embeddings}</Fact>}
          {status.reranker && <Fact label="Reranker">{status.reranker}</Fact>}
          <Fact label="Notes">
            {status.notes} in every Team’s memory
            {status.inUse !== 'keywords' && status.waiting > 0
              ? `, ${status.waiting} still to embed`
              : ''}
          </Fact>
        </Facts>
      )}
      {status?.error && (
        <CardBody>
          <Notice
            title="The notes could not be embedded"
            actions={
              <Button variant="primary" disabled={working} onClick={embedAgain}>
                Try again
              </Button>
            }
          >
            {status.error}. Until they are, a note that waits is found by its words. Bazilion tries
            again by itself when an Agent next searches.
          </Notice>
        </CardBody>
      )}
      {status?.missing.map((need) => {
        const { setting, title, until, offered, providers } = NEEDS[need.kind]
        const models = offered(status)
        return (
          <CardBody key={need.kind}>
            <Notice
              tone="neutral"
              title={title}
              actions={
                models.length > 0
                  ? models.map((model, place) => (
                      <Button
                        key={model}
                        variant={place === 0 ? 'primary' : 'ghost'}
                        disabled={working}
                        onClick={() => choose(setting, model)}
                      >
                        Use {model}
                      </Button>
                    ))
                  : undefined
              }
            >
              {need.named ? `${need.why}. ` : ''}
              {until}{' '}
              {models.length > 0 ? 'Your providers have these:' : whoHasOne(providers(status))}
            </Notice>
          </CardBody>
        )
      })}
    </SetupCard>
  )
}
