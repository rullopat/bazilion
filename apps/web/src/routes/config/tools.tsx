import type { ServiceCard, ToolsResponse } from '@bazilion/api-types'
import { createFileRoute, useRouter } from '@tanstack/react-router'
import { createServerFn } from '@tanstack/react-start'
import { Fragment, useState } from 'react'
import { ConfigPage } from '../../components/ConfigPage'
import { ChromeExtensionCard } from '../../components/setup/ChromeExtensionCard'
import { CommandRulesCard } from '../../components/setup/CommandRulesCard'
import { ToolCard } from '../../components/setup/ToolCard'
import { daemonClient } from '../../lib/daemon-client'

const fetchTools = createServerFn({ method: 'GET' }).handler(() =>
  daemonClient().get<ToolsResponse>('/api/config/tools'),
)

export const Route = createFileRoute('/config/tools')({
  loader: () => fetchTools(),
  component: ToolsPage,
})

/** Agents have a browser, and reach the owner's Chrome through the extension. */
function usesExtension(card: ServiceCard): boolean {
  const effective = (envVar: string) =>
    card.fields.find((field) => field.envVar === envVar)?.effective ?? ''
  return (
    effective('BAZILION_BROWSER_ENABLED') !== 'false' && !effective('BAZILION_BROWSER_ATTACH_URL')
  )
}

function ToolsPage() {
  const { tools } = Route.useLoaderData()
  const router = useRouter()
  // A saved card starts again from what is stored now; the others keep what was typed in them.
  const [saves, setSaves] = useState<Record<string, number>>({})
  const [lastSaved, setLastSaved] = useState<string | null>(null)

  return (
    <ConfigPage
      title="Tools"
      description="What Agents can do besides thinking: search, read pages, browse and run commands. Every setting here applies to all Agents."
    >
      {tools.map((card) => (
        <Fragment key={card.id}>
          <ToolCard
            key={`${card.id}:${saves[card.id] ?? 0}`}
            card={card}
            justSaved={lastSaved === card.id}
            onSaved={async () => {
              await router.invalidate({ sync: true })
              setLastSaved(card.id)
              setSaves((current) => ({ ...current, [card.id]: (current[card.id] ?? 0) + 1 }))
            }}
          />
          {/* The rules belong with the commands they let run. */}
          {card.id === 'commands' && <CommandRulesCard />}
          {/* How Agents reach the owner's Chrome, unless a browser's own address is given. */}
          {card.id === 'browser' && usesExtension(card) && <ChromeExtensionCard />}
        </Fragment>
      ))}
    </ConfigPage>
  )
}
