// The workspace: the Teams and their Agents on the left, the open Agent's conversation in the
// middle, and everything about the work on the right (or across the whole width). The address
// says what is on screen; see lib/workspace.ts.

import type {
  ActivityResponse,
  Agent,
  CompactionMark,
  ContextUse,
  EarlierPart,
  Profile,
  ProviderMessage,
  ResolvedAgent,
  SessionHeadResponse,
  SessionMessagesResponse,
  SpeechStatusResponse,
  SystemSettingsResponse,
  Team,
  TeamTemplate,
} from '@bazilion/api-types'
import { ApiClientError } from '@bazilion/client'
import { createFileRoute, Link, useRouter } from '@tanstack/react-router'
import { createServerFn } from '@tanstack/react-start'
import { getCookie } from '@tanstack/react-start/server'
import {
  type CSSProperties,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { Button } from '../components/Button'
import { ChangesView } from '../components/changes/ChangesView'
import { ReviewProvider } from '../components/changes/review'
import { ChatPane } from '../components/chat/ChatPane'
import { getDialogFocusRestoreTarget, restoreDialogFocus } from '../components/Dialog'
import { FilesView } from '../components/files/FilesView'
import { WorkspaceFileViewer } from '../components/files/FileViewer'
import { StatusBadge } from '../components/Page'
import { SidePanel } from '../components/panel/SidePanel'
import { useRequestsShown } from '../components/requests/RequestsSheet'
import { LiveNotice } from '../components/ui/parts'
import { useAgentScreen } from '../components/workspace/agent-screen'
import { ConversationHeader } from '../components/workspace/ConversationHeader'
import { WorkspaceProvider } from '../components/workspace/context'
import { EarlierConversation } from '../components/workspace/EarlierConversation'
import { FocusFrame } from '../components/workspace/FocusFrame'
import { Overview } from '../components/workspace/Overview'
import { SIDEBAR_OPEN_GROUPS_COOKIE } from '../components/workspace/rail/open-groups'
import { Rail } from '../components/workspace/rail/Rail'
import { RAIL_GRID, RailResizer, railWidthStyle } from '../components/workspace/rail/RailResizer'
import { SlimRail } from '../components/workspace/rail/SlimRail'
import { Sheets } from '../components/workspace/Sheets'
import { TeamHome } from '../components/workspace/TeamHome'
import { WaitingStrip } from '../components/workspace/WaitingStrip'
import { ActivityProvider } from '../lib/activity'
import { daemonClient } from '../lib/daemon-client'
import { useKept, useKeptList } from '../lib/kept'
import { recordsRequests } from '../lib/model-requests'
import { usePageTitle } from '../lib/page-title'
import { isTyping, neighbour } from '../lib/shortcuts'
import { useMediaQuery } from '../lib/use-resource'
import {
  PANEL_COOKIE,
  PANEL_LABELS,
  type PanelMemory,
  type PanelTab,
  parsePanelCookie,
  parseRailWidthCookie,
  parseTimelineCookie,
  parseWorkspaceSearch,
  RAIL_WIDTH_COOKIE,
  TIMELINE_COOKIE,
  withoutAgent,
  writePanelCookie,
  writeTimelineCookie,
} from '../lib/workspace'

// The map brings a graph library with it: it loads when the map is first opened.
const ConnectionsView = lazy(() =>
  import('../components/connections/ConnectionsView').then((module) => ({
    default: module.ConnectionsView,
  })),
)

interface SelectedAgent {
  resolved: ResolvedAgent
  /** The conversation from its latest compaction on, and where its earlier parts are. */
  messages: ProviderMessage[]
  earlier: EarlierPart[]
  compactions: CompactionMark[]
  context: ContextUse
  head: SessionHeadResponse
}

/** The rail's open/closed Teams; a bad cookie is ignored. */
function parseOpenGroupsCookie(raw: string | undefined): Record<string, boolean> {
  try {
    const parsed = JSON.parse(decodeURIComponent(raw ?? '{}')) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    return Object.fromEntries(
      Object.entries(parsed).filter((entry): entry is [string, boolean] => {
        return typeof entry[1] === 'boolean'
      }),
    )
  } catch {
    return {}
  }
}

const fetchWorkspace = createServerFn({ method: 'GET' })
  .validator((data: { agentId?: string }) => data)
  .handler(async ({ data }) => {
    const client = daemonClient()
    const [agents, profiles, teamTemplates, teams, activity, speech, developerTools] =
      await Promise.all([
        client.get<Agent[]>('/api/agents?includeArchived=false'),
        client.get<Profile[]>('/api/profiles'),
        client.get<TeamTemplate[]>('/api/team-templates'),
        client.get<Team[]>('/api/teams'),
        client.get<ActivityResponse>('/api/activity'),
        // Read aloud and dictation show only while the open Agent's models are ready.
        client
          .get<SpeechStatusResponse>(
            `/api/speech/status${data.agentId ? `?agentId=${encodeURIComponent(data.agentId)}` : ''}`,
          )
          .catch((): SpeechStatusResponse => ({ speech: false, transcription: false })),
        // Whether Developer tools record the requests sent to the model (useRequestsShown).
        client
          .get<SystemSettingsResponse>('/api/config/system')
          .then(({ system }) => recordsRequests(system))
          .catch(() => false),
      ])
    let selected: SelectedAgent | null = null
    // An ?agent= id the daemon does not know: the page says so and drops it.
    let missingAgent: string | null = null
    if (data.agentId) {
      try {
        const resolved = await client.get<ResolvedAgent>(
          `/api/agents/${encodeURIComponent(data.agentId)}`,
        )
        const history = await client.get<SessionMessagesResponse>(
          `/api/agents/${encodeURIComponent(resolved.agent.id)}/sessions/messages?part=latest`,
        )
        selected = {
          resolved,
          messages: history.messages,
          earlier: history.earlier ?? [],
          compactions: history.compactions,
          context: history.context,
          head: history.head,
        }
      } catch (err) {
        // An unknown ?agent= id shows the list; other failures surface.
        if (!(err instanceof ApiClientError) || err.status !== 404) throw err
        missingAgent = data.agentId
      }
    }
    return {
      agents,
      profiles,
      teamTemplates,
      teams,
      selected,
      missingAgent,
      activity: activity.agents,
      speech,
      developerTools,
      openGroups: parseOpenGroupsCookie(getCookie(SIDEBAR_OPEN_GROUPS_COOKIE)),
      panel: parsePanelCookie(getCookie(PANEL_COOKIE)),
      railWidth: parseRailWidthCookie(getCookie(RAIL_WIDTH_COOKIE)),
      timeline: parseTimelineCookie(getCookie(TIMELINE_COOKIE)),
    }
  })

export const Route = createFileRoute('/')({
  validateSearch: parseWorkspaceSearch,
  loaderDeps: ({ search }) => ({ agentId: search.agent }),
  loader: ({ deps }) => fetchWorkspace({ data: { agentId: deps.agentId } }),
  component: WorkspacePage,
})

function WorkspacePage() {
  const data = Route.useLoaderData()
  const search = Route.useSearch()
  const router = useRouter()
  // What the loader brings again unchanged keeps its objects: the lists draw only what changed.
  const agents = useKeptList(data.agents, (agent) => agent.id)
  const teams = useKeptList(data.teams, (entry) => entry.id)
  const profiles = useKeptList(data.profiles, (profile) => profile.id)
  const teamTemplates = useKeptList(data.teamTemplates, (template) => template.id)
  const selected = data.selected
  const open = useKept(selected?.resolved ?? null)
  const team = open?.team ?? teams.find((entry) => entry.id === search.team) ?? null
  // A full-width view is about a Team: without one there is nothing to show.
  const view = team ? search.view : undefined
  const names = useMemo(() => new Map(agents.map((agent) => [agent.id, agent.name])), [agents])
  usePageTitle(
    view && team
      ? `${PANEL_LABELS[view]} · ${team.name}`
      : open
        ? [open.agent.name, team?.name].filter(Boolean).join(' · ')
        : team
          ? team.name
          : 'Overview',
  )

  // A link to an Agent that no longer exists (a bookmark, a notification) says so, and the address
  // drops the Agent. An Agent this page listed and that went meanwhile (deleted here or elsewhere)
  // only leaves: whoever deleted it here knows.
  const listed = useRef(new Set<string>())
  const [goneAgent, setGoneAgent] = useState(false)
  useEffect(() => {
    const missing = data.missingAgent
    if (missing && search.agent === missing && !listed.current.has(missing)) {
      setGoneAgent(true)
      void router.navigate({ to: '/', search: withoutAgent(search), replace: true })
    }
    for (const agent of agents) listed.current.add(agent.id)
  }, [data.missingAgent, agents, search, router])
  useEffect(() => {
    if (open) setGoneAgent(false)
  }, [open])

  // The list on the left at the width this browser left it (BAZ-098).
  const [railWidth, setRailWidth] = useState(data.railWidth)
  // A conversation's timeline, shown or not as this browser left it.
  const [timeline, setTimelineState] = useState(data.timeline)
  const setTimeline = useCallback((shown: boolean) => {
    setTimelineState(shown)
    writeTimelineCookie(shown)
  }, [])
  // The side panel opens on the tab it was last on; the address, when it says, wins.
  const [memory, setMemory] = useState<PanelMemory>(data.panel)
  useEffect(() => {
    if (!search.panel) return
    setMemory((current) => {
      const next: PanelMemory =
        search.panel === 'none'
          ? { open: false, tab: current.tab }
          : { open: true, tab: search.panel as PanelTab }
      if (next.open === current.open && next.tab === current.tab) return current
      writePanelCookie(next)
      return next
    })
  }, [search.panel])
  // With nothing chosen the overview takes the room: the panel opens only when asked.
  const panel: PanelTab | 'none' =
    search.panel ?? (memory.open && (open || team) ? memory.tab : 'none')
  // The keyboard: / writes to the open Agent, Alt+↓ and Alt+↑ open the next or previous Agent in
  // the list, ⌘. or Ctrl+. shows or hides the side panel. Not while a dialog is open.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // A control that handled the key itself (an open list, a menu) keeps it.
      if (event.defaultPrevented || document.querySelector('[role="dialog"]')) return
      const mod = event.metaKey || event.ctrlKey
      if (mod && event.key === '.') {
        event.preventDefault()
        // Below the widest layout a remembered panel is hidden until asked for: it counts as shut.
        const shown =
          panel !== 'none' && (asked || window.matchMedia('(min-width: 1280px)').matches)
        void router.navigate({
          to: '/',
          search: { ...search, panel: shown ? 'none' : memory.tab, section: undefined },
        })
        return
      }
      if (isTyping(event.target) || mod) return
      if (event.key === '/' && !event.altKey) {
        const composer = document.querySelector<HTMLTextAreaElement>('[data-composer]')
        if (!composer) return
        event.preventDefault()
        composer.focus()
        return
      }
      if (event.altKey && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
        const ordered = teams.flatMap((entry) =>
          agents.filter((agent) => agent.teamId === entry.id),
        )
        const next = neighbour(ordered, open?.agent.id, event.key === 'ArrowDown' ? 1 : -1)
        if (!next) return
        event.preventDefault()
        void router.navigate({
          to: '/',
          search: { agent: next.id, ...(search.panel ? { panel: search.panel } : {}) },
        })
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  // Below the widest layout the panel covers the conversation, so there it opens only when asked.
  const asked = search.panel !== undefined && search.panel !== 'none'
  const wide = useMediaQuery('(min-width: 1280px)')
  // What is on screen: a remembered panel is hidden below the widest layout until asked for.
  const shownPanel: PanelTab | 'none' = panel !== 'none' && (asked || wide) ? panel : 'none'
  // There it covers the page like a dialog: Escape closes it, and the page behind is inert.
  const overlay = shownPanel !== 'none' && !wide
  // Its open tab takes the focus, and what had it before gets it back when the panel closes.
  const overlayBox = useRef<HTMLDivElement | null>(null)
  const overlayOpener = useRef<ReturnType<typeof getDialogFocusRestoreTarget>>(null)
  useLayoutEffect(() => {
    if (!overlay) return
    overlayOpener.current = getDialogFocusRestoreTarget(document)
    overlayBox.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus()
    return () => {
      const opener = overlayOpener.current
      overlayOpener.current = null
      // After the page behind is no longer inert.
      window.requestAnimationFrame(() => restoreDialogFocus(opener, document))
    }
  }, [overlay])
  useEffect(() => {
    if (!overlay) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]')) return
      event.preventDefault()
      void router.navigate({ to: '/', search: { ...search, panel: 'none', section: undefined } })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [overlay, router, search])

  // The conversation on screen: the one being read, else the open Agent's active one, which the
  // chat reports when a first turn creates it or another one is loaded.
  // A report counts while the page's data is the data it was made against: loading the data
  // again (another conversation was continued) makes the data the newer of the two.
  const [reported, setReported] = useState<{
    agentId: string
    loaded: string | null
    id: string | null
  } | null>(null)
  const loadedConversation = selected?.head.conversationId ?? null
  const activeConversation =
    open && reported?.agentId === open.agent.id && reported.loaded === loadedConversation
      ? reported.id
      : loadedConversation
  const reading =
    open && search.conversation && search.conversation !== activeConversation
      ? search.conversation
      : null
  const conversationId = open ? (reading ?? activeConversation) : null
  // What the open Agent asks this tab to show, while it shows that Agent's conversation.
  useAgentScreen(
    open && !reading && activeConversation
      ? { agentId: open.agent.id, conversationId: activeConversation }
      : null,
    search,
  )
  const requestsShown = useRequestsShown({
    recording: data.developerTools,
    agentId: open?.agent.id ?? null,
    conversationId,
    section: search.section,
  })

  const workspace = useMemo(
    () => ({
      agents,
      teams,
      profiles,
      teamTemplates,
      agent: open,
      team,
      conversationId,
      search,
      speech: data.speech,
      requestsShown,
      timeline,
      setTimeline,
    }),
    [
      agents,
      teams,
      profiles,
      teamTemplates,
      open,
      team,
      conversationId,
      search,
      data.speech,
      requestsShown,
      timeline,
      setTimeline,
    ],
  )

  const header = (
    chat?: Parameters<NonNullable<React.ComponentProps<typeof ChatPane>['header']>>[0],
  ) =>
    open && (
      <>
        <ConversationHeader agent={open} chat={chat} panel={shownPanel} lastPanel={memory.tab} />
        {open.agent.status === 'archived' && (
          <p className="m-0 flex flex-wrap items-center gap-2 border-b border-frost bg-warning/[0.07] px-4 py-2 text-sm text-chocolate">
            <StatusBadge variant="warning">Archived</StatusBadge>
            This Agent receives no work. Restore it from its settings to talk to it again.
            <Link to="/" search={{ ...search, panel: 'agent' }} className="font-semibold">
              Agent settings
            </Link>
          </p>
        )}
      </>
    )

  return (
    <ActivityProvider
      initial={data.activity}
      openAgentId={view ? null : (open?.agent.id ?? null)}
      names={names}
    >
      <WorkspaceProvider value={workspace}>
        <ReviewProvider>
          {view && team ? (
            <div className="grid h-full min-h-0 grid-cols-1 sm:grid-cols-[4rem_minmax(0,1fr)] sm:overflow-hidden sm:rounded-lg sm:border sm:border-border sm:bg-card sm:shadow-baziu-sm">
              <div className="hidden min-h-0 sm:block">
                <SlimRail />
              </div>
              <div className="min-h-0 min-w-0 sm:border-l sm:border-border">
                {view === 'connections' ? (
                  <Suspense
                    fallback={
                      <FocusFrame view="connections">
                        <p role="status" className="m-4 text-sm text-muted-foreground">
                          Loading the map…
                        </p>
                      </FocusFrame>
                    }
                  >
                    <ConnectionsView key={team.id} team={team} />
                  </Suspense>
                ) : view === 'changes' ? (
                  <ChangesView key={team.id} team={team} />
                ) : (
                  <FilesView key={team.id} team={team} />
                )}
              </div>
            </div>
          ) : (
            <div className="flex h-full min-h-0 flex-col">
              {/* Above the list and what is open. */}
              <LiveNotice
                className="mb-1.5"
                notice={
                  goneAgent && {
                    title: 'That Agent no longer exists.',
                    children:
                      'The link named an Agent that was deleted, or one this Bazilion never had.',
                    actions: (
                      <Button variant="ghost" onClick={() => setGoneAgent(false)}>
                        Dismiss
                      </Button>
                    ),
                  }
                }
              />
              <div
                // The list keeps at most a third of the window, whatever width it was given.
                {...{ [RAIL_GRID]: '' }}
                style={{ '--rail-width': railWidthStyle(railWidth) } as CSSProperties}
                // Where the panels stand side by side, one frame holds them, with a line between
                // them; below that width the one that shows is its own frame.
                className={`grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-[var(--rail-width)_minmax(0,1fr)] lg:overflow-hidden lg:rounded-lg lg:border lg:border-border lg:bg-card lg:shadow-baziu-sm ${
                  panel === 'none'
                    ? ''
                    : 'xl:grid-cols-[var(--rail-width)_minmax(0,1fr)_minmax(22rem,27rem)]'
                }`}
              >
                <div
                  inert={overlay || undefined}
                  className={`relative flex min-h-0 flex-col gap-3 ${open || team ? 'hidden lg:flex' : ''}`}
                >
                  <WaitingStrip className="lg:hidden" />
                  <div className="min-h-0 flex-1">
                    <Rail initialOpenGroups={data.openGroups} />
                  </div>
                  <RailResizer width={railWidth} onWidth={setRailWidth} />
                </div>
                <div
                  inert={overlay || undefined}
                  className={`min-h-0 min-w-0 lg:border-l lg:border-border ${open || team ? '' : 'hidden lg:block'}`}
                >
                  {open && selected ? (
                    reading ? (
                      <EarlierConversation
                        key={`${open.agent.id}:${reading}`}
                        agentId={open.agent.id}
                        agentName={open.agent.name}
                        conversationId={reading}
                        header={header()}
                      />
                    ) : (
                      <ChatPane
                        agentId={open.agent.id}
                        agentName={open.agent.name}
                        initialMessages={selected.messages}
                        initialEarlier={selected.earlier}
                        initialCompactions={selected.compactions}
                        initialContext={selected.context}
                        initialSessionHead={selected.head}
                        header={header}
                        onViewConversation={(id) =>
                          void router.navigate({ to: '/', search: { ...search, conversation: id } })
                        }
                        onConversationChange={(id) =>
                          setReported({ agentId: open.agent.id, loaded: loadedConversation, id })
                        }
                      />
                    )
                  ) : team ? (
                    <TeamHome team={team} panel={shownPanel} lastPanel={memory.tab} />
                  ) : (
                    <Overview />
                  )}
                </div>
                {panel !== 'none' && (
                  <>
                    {asked && (
                      <Link
                        to="/"
                        search={{ ...search, panel: 'none', section: undefined }}
                        aria-label="Close the side panel"
                        className="fixed inset-0 z-30 bg-chocolate/30 xl:hidden"
                      />
                    )}
                    <div
                      ref={overlayBox}
                      className={
                        asked
                          ? 'fixed inset-y-0 right-0 z-40 w-[min(27rem,100vw)] p-2 xl:static xl:z-auto xl:min-h-0 xl:w-auto xl:min-w-0 xl:border-l xl:border-border xl:p-0'
                          : 'hidden min-h-0 min-w-0 xl:block xl:border-l xl:border-border'
                      }
                    >
                      <SidePanel tab={panel} />
                    </div>
                  </>
                )}
              </div>
            </div>
          )}
          <Sheets />
          <WorkspaceFileViewer />
        </ReviewProvider>
      </WorkspaceProvider>
    </ActivityProvider>
  )
}
