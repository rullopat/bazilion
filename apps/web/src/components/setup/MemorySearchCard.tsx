// What memory search waits for, under the Memory search card: how notes are found now, the
// models the chosen search runs on and their downloads, and the notes still to embed. It says
// whether reranking fits this computer and offers to turn it on or off, and asks before models
// no longer in use are removed. `bazilion memory status` says the same.

import type {
  MemoryModel,
  MemorySearchMethod,
  MemorySearchStatus,
  SetFieldsResponse,
} from '@bazilion/api-types'
import { graphicsProcessorName } from '@bazilion/api-types'
import { BrainCircuit } from 'lucide-react'
import { useEffect, useState } from 'react'
import { api, errorMessage } from '../../lib/api'
import { useResource } from '../../lib/use-resource'
import { Button } from '../Button'
import { CardBody, Chip, Fact, Facts, Notice, SetupCard } from '../ui/parts'

/** How often an open page looks again while a model downloads or notes are embedded. */
const LOOK_AGAIN_MS = 2_000

const FOUND: Record<MemorySearchMethod, string> = {
  keywords: 'By their words',
  meaning: 'By meaning',
  reranked: 'By meaning, reranked',
}

/** A size as the setting's choices say theirs: in thousands, as file managers count. */
function size(bytes: number): string {
  if (bytes < 1000 ** 2) return `${Math.round(bytes / 1000)} KB`
  if (bytes < 1000 ** 3) return `${Math.round(bytes / 1000 ** 2)} MB`
  return `${(bytes / 1000 ** 3).toFixed(2)} GB`
}

function ModelState({ model }: { model: MemoryModel }) {
  switch (model.state) {
    case 'ready':
      return model.needed ? (
        <>Downloaded ({size(model.bytes)})</>
      ) : (
        <>Here ({size(model.bytes)}), not in use</>
      )
    case 'waiting':
      return <>Waiting to download</>
    case 'failed':
      return <>The download failed: {model.error ?? 'no reason was given'}</>
    case 'absent':
      return <>Not needed</>
    case 'downloading':
      return (
        <span className="grid gap-1.5">
          <span>
            Downloading, {size(model.bytes)}
            {model.total ? ` of ${size(model.total)}` : ''}
          </span>
          {model.total ? (
            <progress
              className="h-1.5 w-full max-w-80 accent-primary"
              value={model.bytes}
              max={model.total}
              aria-label={`${model.label}, downloaded`}
            />
          ) : null}
        </span>
      )
  }
}

/** What this computer has for the models, as the card says it. */
function ThisComputer({ status }: { status: MemorySearchStatus }) {
  const { graphicsProcessor } = status
  if (graphicsProcessor) {
    return <>A graphics processor the models can use ({graphicsProcessorName(graphicsProcessor)})</>
  }
  return (
    <>
      No graphics processor the models can use
      {status.chosen === 'meaning' ? ': reranking would take tens of seconds a search here' : ''}
    </>
  )
}

export function MemorySearchCard({
  onSettingChanged,
}: {
  /** After the card changed the search: the Tools page shows what is stored now. */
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
  const busy =
    status !== undefined &&
    (status.models.some((model) => model.state === 'downloading' || model.state === 'waiting') ||
      (status.waiting > 0 && status.inUse !== 'keywords' && !status.error))
  useEffect(() => {
    if (!busy) return
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void reload()
    }, LOOK_AGAIN_MS)
    return () => clearInterval(timer)
  }, [busy, reload])

  const shown = status?.models.filter((model) => model.needed || model.state !== 'absent') ?? []
  const failed = shown.some((model) => model.state === 'failed')
  const ready = status !== undefined && status.inUse === status.chosen
  const unused = shown.filter((model) => model.state === 'ready' && !model.needed)
  // Kept from when reranking was on: turning it on again downloads nothing.
  const rerankerHere =
    status?.models
      .filter((model) => model.role === 'rerank' || model.role === 'generate')
      .every((model) => model.state === 'ready') ?? false

  /** Does `work`, then shows what is so now; what fails is said on the card. */
  async function act(work: () => Promise<unknown>) {
    setProblem(null)
    setWorking(true)
    try {
      await work()
      await reload()
    } catch (error) {
      setProblem(errorMessage(error))
    } finally {
      setWorking(false)
    }
  }
  const choose = (method: MemorySearchMethod) =>
    act(async () => {
      await api<SetFieldsResponse>('/api/config/fields', {
        method: 'PUT',
        body: { values: { BAZILION_MEMORY_SEARCH: method } },
      })
      await onSettingChanged()
    })

  return (
    <SetupCard
      labelledBy="memory-search-status"
      icon={<BrainCircuit className="size-5" />}
      title="How notes are found now"
      description="Until the chosen search’s models are downloaded, Agents find notes by their words."
      action={
        status &&
        (failed ? (
          <Chip tone="warning">Download failed</Chip>
        ) : ready ? (
          <Chip tone="success">{FOUND[status.inUse]}</Chip>
        ) : (
          <Chip tone="neutral">Getting ready</Chip>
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
            {status.chosen !== status.inUse ? `, then ${FOUND[status.chosen].toLowerCase()}` : ''}
          </Fact>
          {status.embeddings && <Fact label="Embedding model">{status.embeddings}</Fact>}
          {shown.map((model) => (
            <Fact
              key={model.role}
              label={model.label}
              tone={model.state === 'failed' ? 'warning' : undefined}
            >
              <ModelState model={model} />
            </Fact>
          ))}
          <Fact label="Notes">
            {status.notes} in every Team’s memory
            {status.inUse !== 'keywords' && status.waiting > 0
              ? `, ${status.waiting} still to embed`
              : ''}
          </Fact>
          {status.error && (
            <Fact label="Embedding" tone="warning">
              {status.error}
            </Fact>
          )}
          {status.graphicsProcessor !== undefined && (
            <Fact label="This computer">
              <ThisComputer status={status} />
            </Fact>
          )}
        </Facts>
      )}
      {status?.chosen === 'meaning' && status.graphicsProcessor && (
        <CardBody>
          <Notice
            tone="neutral"
            title="Reranking fits this computer"
            actions={
              <Button variant="primary" disabled={working} onClick={() => choose('reranked')}>
                Turn on reranking
              </Button>
            }
          >
            With its graphics processor, reranking puts the note that best answers first, in a
            second or two a search.{' '}
            {rerankerHere
              ? 'Its models are already on this computer.'
              : 'It downloads about 1.9 GB more.'}
          </Notice>
        </CardBody>
      )}
      {status?.chosen === 'reranked' && status.graphicsProcessor === false && (
        <CardBody>
          <Notice
            title="Reranking is slow on this computer"
            actions={
              <Button variant="primary" disabled={working} onClick={() => choose('meaning')}>
                Turn off reranking
              </Button>
            }
          >
            Without a graphics processor the models can use, a search takes tens of seconds.
          </Notice>
        </CardBody>
      )}
      {unused.length > 0 && (
        <CardBody>
          <Notice
            tone="neutral"
            title="Models not in use"
            actions={
              <Button
                variant="danger"
                disabled={working}
                onClick={() =>
                  act(() =>
                    api<MemorySearchStatus>('/api/config/memory-search/models', {
                      method: 'DELETE',
                    }),
                  )
                }
              >
                Remove them
              </Button>
            }
          >
            The models marked not in use (
            {size(unused.reduce((sum, model) => sum + model.bytes, 0))}) stay on this computer from
            a search chosen before. Removing them frees the space; choosing that search again
            downloads them again.
          </Notice>
        </CardBody>
      )}
      {failed && (
        <CardBody>
          <Button
            variant="primary"
            disabled={working}
            onClick={() =>
              act(() =>
                api<MemorySearchStatus>('/api/config/memory-search/models', {
                  method: 'POST',
                }),
              )
            }
          >
            Try again
          </Button>
        </CardBody>
      )}
    </SetupCard>
  )
}
