// Setup → What Agents can do: one line for each ability and what does it. A line opens
// everything about that ability.

import type {
  Agent,
  MediaAbility,
  ModelsResponse,
  Profile,
  Team,
  ToolsResponse,
} from '@bazilion/api-types'
import { ApiClientError } from '@bazilion/client'
import { createFileRoute, useRouter } from '@tanstack/react-router'
import { createServerFn } from '@tanstack/react-start'
import {
  AppWindow,
  AudioLines,
  AudioWaveform,
  Brain,
  Clapperboard,
  FileText,
  Images,
  type LucideIcon,
  MessageSquare,
  MicVocal,
  Music,
  Scale,
  Search,
  Shapes,
  ShieldCheck,
  Speech,
  SquareTerminal,
} from 'lucide-react'
import { useState } from 'react'
import { ConfigDetail, ConfigPage } from '../../components/ConfigPage'
import { ChatDetail } from '../../components/setup/ChatDetail'
import {
  ChromeExtensionCard,
  usesChromeExtension,
} from '../../components/setup/ChromeExtensionCard'
import { CommandRulesCard } from '../../components/setup/CommandRulesCard'
import { MediaDetail } from '../../components/setup/MediaDetail'
import { MemorySearchCard } from '../../components/setup/MemorySearchCard'
import { ReviewModelCard } from '../../components/setup/ReviewModelCard'
import { ToolCard, toolStatus } from '../../components/setup/ToolCard'
import { IconTile, Notice, OpenList, OpenRow } from '../../components/ui/parts'
import { abilityListed, chatState, isMediaAbility, MEDIA, mediaState } from '../../lib/abilities'
import { daemonClient } from '../../lib/daemon-client'

/** The abilities a tool of Bazilion's does, by the id of its settings. */
const TOOLS = ['web-search', 'web-pages', 'browser', 'commands', 'memory-search'] as const
type ToolAbility = (typeof TOOLS)[number]
type AbilityId = 'chat' | ToolAbility | MediaAbility

const isTool = (value: unknown): value is ToolAbility =>
  (TOOLS as readonly unknown[]).includes(value)

const ICONS: Record<AbilityId, LucideIcon> = {
  chat: MessageSquare,
  'web-search': Search,
  'web-pages': FileText,
  browser: AppWindow,
  commands: SquareTerminal,
  'memory-search': Brain,
  images: Images,
  video: Clapperboard,
  audio: Music,
  transcription: AudioLines,
  speech: Speech,
  'voice-design': AudioWaveform,
  'voice-cloning': MicVocal,
  svg: Shapes,
  decisions: Scale,
  moderation: ShieldCheck,
}

const GROUPS: readonly { id: string; title: string; abilities: readonly AbilityId[] }[] = [
  {
    id: 'abilities-think',
    title: 'Think and act',
    abilities: ['chat', ...TOOLS, 'decisions', 'moderation'],
  },
  { id: 'abilities-make', title: 'Make', abilities: ['images', 'svg', 'video', 'audio'] },
  {
    id: 'abilities-listen',
    title: 'Listen and speak',
    abilities: ['transcription', 'speech', 'voice-design', 'voice-cloning'],
  },
]

interface AbilitiesSearch {
  /** The ability whose page is open. */
  open?: AbilityId
  /** On a media ability's page: the model to start chosen, whose account was just connected. */
  route?: string
}

/** Before first run is settled the daemon answers only what Setup needs: there is nobody to list. */
const orNobody = <T,>(list: Promise<T[]>): Promise<T[]> =>
  list.catch((error: unknown) => {
    if (error instanceof ApiClientError && error.status === 409) return []
    throw error
  })

const fetchAbilities = createServerFn({ method: 'GET' }).handler(async () => {
  const daemon = daemonClient()
  const [models, { tools }, templates, agents, teams] = await Promise.all([
    daemon.get<ModelsResponse>('/api/config/models'),
    daemon.get<ToolsResponse>('/api/config/tools'),
    orNobody(daemon.get<Profile[]>('/api/profiles')),
    orNobody(daemon.get<Agent[]>('/api/agents?includeArchived=false')),
    orNobody(daemon.get<Team[]>('/api/teams')),
  ])
  return { models, tools, everyone: { templates, agents, teams } }
})

export const Route = createFileRoute('/config/')({
  validateSearch: (search: Record<string, unknown>): AbilitiesSearch => ({
    ...(search.open === 'chat' || isTool(search.open) || isMediaAbility(search.open)
      ? { open: search.open }
      : {}),
    ...(typeof search.route === 'string' && search.route ? { route: search.route } : {}),
  }),
  loader: () => fetchAbilities(),
  // Opened, closed or gone back to: what was changed on a line's page is on its line.
  shouldReload: true,
  component: AbilitiesPage,
})

const BACK = { to: '/config', label: 'What Agents can do' } as const

function AbilitiesPage() {
  const { models, tools, everyone } = Route.useLoaderData()
  const { open, route } = Route.useSearch()
  const router = useRouter()
  const reload = () => router.invalidate({ sync: true })

  if (open === 'chat') {
    return (
      <ConfigDetail
        key="chat"
        back={BACK}
        title="Chat"
        description="What Agents think, write and use their tools with."
        status={chatState(models).status}
      >
        <ChatDetail models={models} everyone={everyone} onChanged={reload} />
      </ConfigDetail>
    )
  }
  if (isMediaAbility(open)) {
    return (
      <ConfigDetail
        key={open}
        back={BACK}
        title={MEDIA[open].name}
        description={MEDIA[open].description}
        status={mediaState(models[open]).status}
      >
        <MediaDetail
          ability={open}
          models={models}
          everyone={everyone}
          {...(route ? { route } : {})}
          onChanged={reload}
        />
      </ConfigDetail>
    )
  }
  if (open)
    return <ToolDetail key={open} id={open} tools={tools} models={models} onChanged={reload} />

  const line = (id: AbilityId) => {
    if (id === 'chat') return { title: 'Chat', ...chatState(models) }
    // An ability no connected account has a model for, with none chosen, has no line.
    if (isMediaAbility(id))
      return abilityListed(models[id]) ? { title: MEDIA[id].name, ...mediaState(models[id]) } : null
    const card = tools.find((tool) => tool.id === id)
    return card
      ? { title: card.displayName, text: card.state?.label ?? '', status: toolStatus(card) }
      : null
  }
  return (
    <ConfigPage
      title="What Agents can do"
      description="One line for each ability, and what does it. For every Agent."
    >
      {GROUPS.map((group) => (
        <OpenList key={group.id} id={group.id} title={group.title}>
          {group.abilities.map((id) => {
            const shown = line(id)
            const Icon = ICONS[id]
            return (
              shown && (
                <OpenRow
                  key={id}
                  to="/config"
                  open={id}
                  icon={
                    <IconTile on={shown.status.tone === 'success'}>
                      <Icon className="size-5" />
                    </IconTile>
                  }
                  title={shown.title}
                  text={shown.text}
                  status={shown.status}
                />
              )
            )
          })}
        </OpenList>
      ))}
    </ConfigPage>
  )
}

/** An ability one of Bazilion's own tools does: its settings, and what belongs with them. */
function ToolDetail({
  id,
  tools,
  models,
  onChanged,
}: {
  id: ToolAbility
  tools: ToolsResponse['tools']
  models: ModelsResponse
  onChanged: () => Promise<void>
}) {
  // Saved settings start again from what is stored now.
  const [saves, setSaves] = useState(0)
  const card = tools.find((tool) => tool.id === id)
  const saved = async () => {
    await onChanged()
    setSaves((count) => count + 1)
  }
  if (!card) {
    return (
      <ConfigDetail back={BACK} title="Not here" description="">
        <Notice>This Bazilion does not have it.</Notice>
      </ConfigDetail>
    )
  }
  return (
    <ConfigDetail
      back={BACK}
      title={card.displayName}
      description={card.hint ?? ''}
      status={toolStatus(card)}
    >
      {/* Each card has a key of its own: two alike would leave the first one on the page. */}
      <ToolCard key={`settings-${saves}`} card={card} justSaved={saves > 0} onSaved={saved} />
      {/* The model that looks first, and the commands it need not look at. */}
      {id === 'commands' && (
        <>
          <ReviewModelCard
            key={`${models.commandReview.selected ?? ''}:${models.commandReview.fallback ?? ''}`}
            models={models}
            onChanged={onChanged}
          />
          <CommandRulesCard />
        </>
      )}
      {/* How Agents reach the owner's Chrome, unless a browser's own address is given. */}
      {id === 'browser' && usesChromeExtension(card) && <ChromeExtensionCard />}
      {/* The provider's models the search runs on, and what it still needs. */}
      {id === 'memory-search' && <MemorySearchCard key={`found-${saves}`} />}
    </ConfigDetail>
  )
}
