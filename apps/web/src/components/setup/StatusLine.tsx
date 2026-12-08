import type { ChatModelEntry, ProviderConfigEntry } from '@bazilion/api-types'
import { providerStatus } from '../../lib/model-facts'
import { Button } from '../Button'
import { Banner } from '../ui/parts'

/** The line above the cards: whether everything Agents rely on answers, and what does not. */
export function StatusLine({
  providers,
  chat,
  now,
  onOpen,
  onTestAll,
  testing,
}: {
  /** The providers on the page. */
  providers: ProviderConfigEntry[]
  chat: ChatModelEntry[]
  now: number
  onOpen: (id: string) => void
  onTestAll: () => void
  testing: boolean
}) {
  const on = providers.filter((provider) => provider.enabled)
  if (on.length === 0) return null
  const broken = on.filter(
    (provider) => provider.state === 'failing' || provider.state === 'incomplete',
  )
  const untested = on.filter(
    (provider) => provider.state === 'untested' && provider.models.length > 0,
  )

  if (broken.length > 0) {
    return (
      <div className="grid gap-2">
        {broken.map((provider) => {
          const models = chat.filter((model) => model.provider === provider.id)
          const agents = models.reduce((sum, model) => sum + model.usedBy.agents, 0)
          return (
            <Banner
              key={provider.id}
              tone="warning"
              lead={
                <>
                  {provider.check?.failure?.title ??
                    `${provider.displayName}: ${providerStatus(provider, now).label.toLowerCase()}`}
                  .
                </>
              }
              action={
                <Button variant="ghost" onClick={() => onOpen(provider.id)}>
                  Open {provider.displayName}
                </Button>
              }
            >
              {models.length === 0
                ? 'No chat model runs on it.'
                : `${models.length === 1 ? '1 chat model runs' : `${models.length} chat models run`} on it${
                    agents === 0 ? '' : `, used by ${agents === 1 ? '1 Agent' : `${agents} Agents`}`
                  }.`}
            </Banner>
          )
        })}
      </div>
    )
  }
  if (untested.length > 0) {
    return (
      <Banner
        tone="neutral"
        lead={
          untested.length === 1
            ? `${untested[0]?.displayName} has not been tested.`
            : `${untested.length} providers have not been tested.`
        }
        action={
          <Button variant="ghost" disabled={testing} onClick={onTestAll}>
            {testing ? 'Testing…' : untested.length === 1 ? 'Test it' : 'Test them'}
          </Button>
        }
      >
        A test sends one short message to the cheapest model of each.
      </Banner>
    )
  }
  const working = on.filter((provider) => provider.state === 'working')
  if (working.length === 0) return null
  return (
    <Banner
      tone="success"
      lead={working.length === 1 ? 'Your provider answers.' : 'Every provider answers.'}
      action={
        <Button variant="ghost" disabled={testing} onClick={onTestAll}>
          {testing ? 'Testing…' : 'Test again'}
        </Button>
      }
    >
      {chat.length === 1 ? '1 chat model' : `${chat.length} chat models`} for your Agents.
    </Banner>
  )
}
