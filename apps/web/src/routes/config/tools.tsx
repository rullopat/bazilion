import type { ToolsResponse } from '@bazilion/api-types'
import { createFileRoute, useRouter } from '@tanstack/react-router'
import { createServerFn } from '@tanstack/react-start'
import { Fragment, useState } from 'react'
import { ConfigPage } from '../../components/ConfigPage'
import {
  ChromeExtensionCard,
  usesChromeExtension,
} from '../../components/setup/ChromeExtensionCard'
import { CommandRulesCard } from '../../components/setup/CommandRulesCard'
import { MemorySearchCard } from '../../components/setup/MemorySearchCard'
import { ToolCard } from '../../components/setup/ToolCard'
import { daemonClient } from '../../lib/daemon-client'

const fetchTools = createServerFn({ method: 'GET' }).handler(() =>
  daemonClient().get<ToolsResponse>('/api/config/tools'),
)

export const Route = createFileRoute('/config/tools')({
  loader: () => fetchTools(),
  component: ToolsPage,
})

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
      {tools.map((card) => {
        const saved = async () => {
          await router.invalidate({ sync: true })
          setLastSaved(card.id)
          setSaves((current) => ({ ...current, [card.id]: (current[card.id] ?? 0) + 1 }))
        }
        return (
          <Fragment key={card.id}>
            <ToolCard
              key={`${card.id}:${saves[card.id] ?? 0}`}
              card={card}
              justSaved={lastSaved === card.id}
              onSaved={saved}
            />
            {/* The rules belong with the commands they let run. */}
            {card.id === 'commands' && <CommandRulesCard />}
            {/* How Agents reach the owner's Chrome, unless a browser's own address is given. */}
            {card.id === 'browser' && usesChromeExtension(card) && <ChromeExtensionCard />}
            {/* The models the chosen search downloads, and how far they are. */}
            {card.id === 'memory-search' && (
              <MemorySearchCard key={saves[card.id] ?? 0} onSettingChanged={saved} />
            )}
          </Fragment>
        )
      })}
    </ConfigPage>
  )
}
