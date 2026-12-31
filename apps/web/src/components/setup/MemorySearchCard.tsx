// What memory search runs on, under the Memory search card: how notes are found now, the
// provider's models the search asks and the ones behind them, the notes still to embed, and what
// the chosen search still needs. The models are chosen in the settings above it. `bazilion
// memory status` says the same.

import type { MemoryModelNeed, MemorySearchMethod, MemorySearchStatus } from '@bazilion/api-types'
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

/** What each kind of model is for, what its menu above is called, and who has one. */
const NEEDS: Record<
  MemoryModelNeed['kind'],
  {
    menu: string
    title: string
    until: string
    /** What the notes get when the model cannot answer and nothing stands behind it. */
    alone: string
    offered: (status: MemorySearchStatus) => string[]
    providers: (status: MemorySearchStatus) => string[]
  }
> = {
  embeddings: {
    menu: 'Embedding model',
    title: 'Searching by meaning needs an embedding model',
    until: 'Until one is chosen, Agents find notes by their words.',
    alone: 'When the embedding model cannot answer, notes are found by their words.',
    offered: (status) => status.offered.embeddings,
    providers: (status) => status.providers.embeddings,
  },
  reranking: {
    menu: 'Reranker',
    title: 'Reranking needs a reranker',
    until: 'Until one is chosen, notes come in the order their words and meaning give.',
    alone: 'When the reranker cannot answer, notes come in the order their words and meaning give.',
    offered: (status) => status.offered.rerankers,
    providers: (status) => status.providers.rerankers,
  },
}

/** Where a model comes from, when no connected provider says it has one. */
function whoHasOne(names: readonly string[]): string {
  const [have, which] = names.length === 1 ? ['has', 'it'] : ['have', 'one of them']
  return `${listed(names)} ${have} one: connect ${which} under Accounts and apps.`
}

/** A model with the one asked when it cannot answer. */
const withFallback = (model: string, fallback: string | undefined) =>
  fallback ? `${model}, then ${fallback}` : model

/**
 * What the search holds of the Agents' conversations (every message you and they wrote), how
 * an Agent finds its own, and which of the chosen models are not given them.
 */
function Conversations({ said }: { said: MemorySearchStatus['conversations'] }) {
  const found = FOUND[said.inUse].toLowerCase()
  return (
    <>
      {said.messages === 0
        ? 'No message yet. '
        : `${said.messages} message${said.messages === 1 ? '' : 's'} of ${said.count} conversation${said.count === 1 ? '' : 's'}. `}
      An Agent finds what its own conversations said {found}
      {said.inUse !== 'keywords' && said.waiting > 0 ? `, ${said.waiting} still to embed.` : '.'}
      {said.notSent.length > 0 &&
        ` They are not sent to ${said.notSent.join(' or ')}: what a conversation said goes only to models on your own servers.`}
    </>
  )
}

export function MemorySearchCard() {
  const data = useResource(
    (signal) => api<MemorySearchStatus>('/api/config/memory-search', { signal }),
    [],
  )
  const [problem, setProblem] = useState<string | null>(null)
  const [working, setWorking] = useState(false)
  const status = data.data
  const { reload } = data
  // Notes wait for the model, or for the one behind it, and so may what conversations said:
  // the card looks again until nothing does.
  const embedding =
    status !== undefined &&
    !status.error &&
    ((status.inUse !== 'keywords' && status.waiting + (status.fallbackWaiting ?? 0) > 0) ||
      (status.conversations.inUse !== 'keywords' && status.conversations.waiting > 0))
  useEffect(() => {
    if (!embedding) return
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void reload()
    }, LOOK_AGAIN_MS)
    return () => clearInterval(timer)
  }, [embedding, reload])

  const ready = status !== undefined && status.inUse === status.chosen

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
          {status.embeddings && (
            <Fact label="Embedding model">
              {withFallback(status.embeddings, status.fallbacks.embeddings)}
            </Fact>
          )}
          {status.reranker && (
            <Fact label="Reranker">{withFallback(status.reranker, status.fallbacks.reranker)}</Fact>
          )}
          <Fact label="Notes">
            {status.notes} in every Team’s memory
            {status.inUse !== 'keywords' && status.waiting > 0
              ? `, ${status.waiting} still to embed`
              : ''}
            {status.inUse !== 'keywords' && (status.fallbackWaiting ?? 0) > 0
              ? `, ${status.fallbackWaiting} still to embed for the fallback`
              : ''}
          </Fact>
          <Fact label="Conversations">
            <Conversations said={status.conversations} />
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
        const { menu, title, until, offered, providers } = NEEDS[need.kind]
        return (
          <CardBody key={need.kind}>
            <Notice tone="neutral" title={title}>
              {need.named ? `${need.why}. ` : ''}
              {until}{' '}
              {offered(status).length > 0
                ? `Choose one under ${menu} above.`
                : whoHasOne(providers(status))}
            </Notice>
          </CardBody>
        )
      })}
      {status?.unusable.map((need) => (
        <CardBody key={`fallback-${need.kind}`}>
          <Notice
            tone="warning"
            title={`The ${NEEDS[need.kind].menu.toLowerCase()}’s fallback cannot be used`}
          >
            {need.why}. {NEEDS[need.kind].alone}
          </Notice>
        </CardBody>
      ))}
    </SetupCard>
  )
}
