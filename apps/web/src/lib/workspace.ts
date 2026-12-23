// The workspace's address: everything the page shows is in the query string of `/`, so a link
// (from Attention, a saved file, the palette) lands on the same screen the rail would open.

const isOneOf = <T extends string>(values: readonly T[], value: unknown): value is T =>
  typeof value === 'string' && (values as readonly string[]).includes(value)

export const PANEL_TABS = ['agent', 'team', 'connections', 'changes', 'files'] as const
export type PanelTab = (typeof PANEL_TABS)[number]

/** The three screens that take the whole width, with the Agent list folded to avatars. */
export const FOCUS_VIEWS = ['connections', 'changes', 'files'] as const
export type FocusView = (typeof FOCUS_VIEWS)[number]

export const PANEL_LABELS: Record<PanelTab, string> = {
  agent: 'Agent',
  team: 'Team',
  connections: 'Connections',
  changes: 'Changes',
  files: 'Files',
}

export interface WorkspaceSearch {
  /** The Agent whose conversation is open. */
  agent?: string
  /** The Team in view when no Agent is selected; an Agent's own Team otherwise. */
  team?: string
  /** The side panel's tab; `none` hides the panel. */
  panel?: PanelTab | 'none'
  /** A full-width view of the Team. */
  view?: FocusView
  /** The changed path selected in Changes. */
  file?: string
  /** The saved file selected in Files. */
  result?: string
  /** A file of the open Agent's, in the viewer, by the path it was named by (BAZ-129). */
  path?: string
  /** A saved file in the viewer over the page (BAZ-139). */
  shown?: string
  /** An earlier conversation being read. */
  conversation?: string
  /** Words from a search: the conversation opens on a message holding them… */
  find?: string
  /** …the one at this place among those that do, oldest first (from 0). */
  match?: number
  /** A sheet opened over the workspace: one of the Agent's or the Team's deeper pages. */
  section?: Section
  /** The Team memory note the memory sheet opens on. */
  note?: string
}

/** Sheets of the Agent tab. */
export const AGENT_SECTIONS = [
  // Its SOUL.md, ROLE.md and IDENTITY.md.
  'soul',
  'schedules',
  'mailbox',
  'jobs',
  'helpers',
  'skills',
  'secrets',
  'telegram',
  'browser',
  // The requests sent to the model for the conversation on screen (BAZ-120).
  'requests',
] as const
export type AgentSection = (typeof AGENT_SECTIONS)[number]

/** Sheets of the Team tab. */
export const TEAM_SECTIONS = ['user-md', 'memory', 'settings'] as const
export type TeamSection = (typeof TEAM_SECTIONS)[number]

export type Section = AgentSection | TeamSection
const SECTIONS: readonly Section[] = [...AGENT_SECTIONS, ...TEAM_SECTIONS]

export const isAgentSection = (value: unknown): value is AgentSection =>
  isOneOf(AGENT_SECTIONS, value)
export const isTeamSection = (value: unknown): value is TeamSection => isOneOf(TEAM_SECTIONS, value)

const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value.length > 0 ? value : undefined

/** A whole number from 0, as the router reads it from the address (a number or its text). */
const count = (value: unknown): number | undefined => {
  const number = typeof value === 'string' ? Number(value) : value
  return typeof number === 'number' && Number.isInteger(number) && number >= 0 ? number : undefined
}

/** The search params the workspace understands; anything else is dropped. */
export function parseWorkspaceSearch(search: Record<string, unknown>): WorkspaceSearch {
  const panel = search.panel
  return {
    agent: text(search.agent),
    team: text(search.team),
    panel: panel === 'none' || isOneOf(PANEL_TABS, panel) ? panel : undefined,
    view: isOneOf(FOCUS_VIEWS, search.view) ? search.view : undefined,
    file: text(search.file),
    result: text(search.result),
    path: text(search.path),
    shown: text(search.shown),
    conversation: text(search.conversation),
    find: text(search.find),
    match: count(search.match),
    section: isOneOf(SECTIONS, search.section) ? search.section : undefined,
    note: text(search.note),
  }
}

/**
 * The address without its Agent, for a link to one that no longer exists: what was about that
 * Agent (its conversation, a search in it, its tab and its sheets) goes with it.
 */
export function withoutAgent(search: WorkspaceSearch): WorkspaceSearch {
  const {
    agent: _agent,
    conversation: _conversation,
    find: _find,
    match: _match,
    path: _path,
    ...rest
  } = search
  return {
    ...rest,
    panel: rest.panel === 'agent' ? undefined : rest.panel,
    section: isAgentSection(rest.section) ? undefined : rest.section,
  }
}

/**
 * Cookie that remembers the side panel between visits, so the first paint has it: the last tab,
 * prefixed with `none:` while the panel is hidden.
 */
export const PANEL_COOKIE = 'bz_panel'

export interface PanelMemory {
  open: boolean
  /** The tab the panel shows, or reopens on. */
  tab: PanelTab
}

export function parsePanelCookie(raw: string | undefined): PanelMemory {
  const hidden = raw?.startsWith('none:') ?? false
  const tab = hidden ? raw?.slice(5) : raw
  return { open: !hidden, tab: isOneOf(PANEL_TABS, tab) ? tab : 'team' }
}

export function writePanelCookie(memory: PanelMemory): void {
  const value = memory.open ? memory.tab : `none:${memory.tab}`
  // biome-ignore lint/suspicious/noDocumentCookie: a plain UI preference shared with SSR.
  document.cookie = `${PANEL_COOKIE}=${value}; Path=/; Max-Age=31536000; SameSite=Lax`
}

/**
 * Cookie that keeps the width of the list on the left (BAZ-098) per browser, in rem, so the first
 * paint has it. The bounds only shape the layout: below the least an Agent's name and state no
 * longer fit, past the most the conversation runs short of room.
 */
export const RAIL_WIDTH_COOKIE = 'bz_rail_width'
export const RAIL_WIDTH = { least: 14, most: 32, usual: 18 } as const

export function clampRailWidth(rem: number): number {
  return Math.min(RAIL_WIDTH.most, Math.max(RAIL_WIDTH.least, Math.round(rem * 4) / 4))
}

export function parseRailWidthCookie(raw: string | undefined): number {
  const value = Number(raw)
  return raw && Number.isFinite(value) ? clampRailWidth(value) : RAIL_WIDTH.usual
}

export function writeRailWidthCookie(rem: number): void {
  // biome-ignore lint/suspicious/noDocumentCookie: a plain UI preference shared with SSR.
  document.cookie = `${RAIL_WIDTH_COOKIE}=${rem}; Path=/; Max-Age=31536000; SameSite=Lax`
}

/**
 * Cookie that keeps, per browser, whether a conversation has its timeline at the right, so the
 * first paint has it or not. Shown until someone hides it.
 */
export const TIMELINE_COOKIE = 'bz_timeline'

export function parseTimelineCookie(raw: string | undefined): boolean {
  return raw !== 'off'
}

export function writeTimelineCookie(shown: boolean): void {
  // biome-ignore lint/suspicious/noDocumentCookie: a plain UI preference shared with SSR.
  document.cookie = `${TIMELINE_COOKIE}=${shown ? 'on' : 'off'}; Path=/; Max-Age=31536000; SameSite=Lax`
}
