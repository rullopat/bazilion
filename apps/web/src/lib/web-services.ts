// The web services among the owner's accounts: what searches the web, and what reads its harder
// pages. Each is one or two settings of a tool's card, shown here as an account of its own.

import type { ServiceCard, ServiceFieldState } from '@bazilion/api-types'
import { orList } from './abilities'
import type { Tone } from './model-facts'

export interface WebServiceInfo {
  id: string
  name: string
  /** What it is, and what it costs to start with. */
  about: string
  /** The tool's card that holds its settings. */
  card: 'web-search' | 'web-pages'
  /** Its settings, the one that makes it an account first. */
  fields: readonly [string, ...string[]]
  /** Its value in the search's settings. */
  search?: string
}

export const WEB_SERVICES: readonly WebServiceInfo[] = [
  {
    id: 'brave',
    name: 'Brave Search',
    about: 'Searches the web. Free tier at brave.com/search/api.',
    card: 'web-search',
    fields: ['BRAVE_API_KEY'],
    search: 'brave',
  },
  {
    id: 'tavily',
    name: 'Tavily',
    about: 'Searches the web, made for Agents. Free tier at tavily.com.',
    card: 'web-search',
    fields: ['TAVILY_API_KEY'],
    search: 'tavily',
  },
  {
    id: 'exa',
    name: 'Exa',
    about: 'Searches the web by meaning. Free credits at exa.ai.',
    card: 'web-search',
    fields: ['EXA_API_KEY'],
    search: 'exa',
  },
  {
    id: 'searxng',
    name: 'SearXNG',
    about: 'Searches the web through your own instance.',
    card: 'web-search',
    fields: ['SEARXNG_URL'],
    search: 'searxng',
  },
  {
    id: 'firecrawl',
    name: 'Firecrawl',
    about: 'Reads the pages that need JavaScript. Free tier at firecrawl.dev.',
    card: 'web-pages',
    fields: ['FIRECRAWL_API_KEY', 'FIRECRAWL_URL'],
  },
]

export interface WebService extends WebServiceInfo {
  /** Its settings, as a card of their own. */
  settings: ServiceCard
  connected: boolean
  /** What Agents use it for now. */
  use: string
}

const value = (cards: readonly ServiceCard[], envVar: string): string =>
  cards.flatMap((card) => card.fields).find((field) => field.envVar === envVar)?.effective ?? ''

/** Every web service with its settings, from the tools' cards. */
export function webServices(tools: readonly ServiceCard[]): WebService[] {
  return WEB_SERVICES.map((info) => {
    const card = tools.find((tool) => tool.id === info.card)
    const fields = info.fields.flatMap((name): ServiceFieldState[] => {
      const field = card?.fields.find((entry) => entry.envVar === name)
      // On its own page a setting is shown whatever the search is set to.
      return field ? [{ ...field, when: undefined, whenAny: undefined }] : []
    })
    const connected = fields.some((field) => field.set || Boolean(field.environment))
    return {
      ...info,
      settings: { id: info.id, displayName: info.name, fields },
      connected,
      use: useOf(info, tools),
    }
  })
}

function useOf(info: WebServiceInfo, tools: readonly ServiceCard[]): string {
  if (!info.search) return 'Pages the built-in reader gets too little text from'
  const first = value(tools, 'BAZILION_WEB_SEARCH')
  if (first === info.search) return 'Web search'
  if (first !== 'off' && value(tools, 'BAZILION_WEB_SEARCH_FALLBACK') === info.search) {
    return 'Web search, when the first cannot answer'
  }
  return first === 'auto' ? 'Web search, chosen automatically' : 'Not used yet'
}

export function webServiceStatus(service: WebService): { label: string; tone: Tone } {
  return service.connected
    ? { label: 'Saved', tone: 'success' }
    : { label: 'Not connected', tone: 'neutral' }
}

/** Whether a service is what was searched for, by its name or what it does. */
export function matchesText(texts: readonly (string | undefined)[], query: string): boolean {
  const haystack = texts.join(' ').toLowerCase()
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((word) => haystack.includes(word))
}

/** What stops working when a service is removed, for the question before it. */
export function removingService(service: WebService): string {
  const kept = orList(service.settings.fields.map((field) => field.label.toLowerCase()))
  return service.use === 'Not used yet'
    ? `This removes the saved ${kept}.`
    : `This removes the saved ${kept}. Agents use it for: ${service.use.toLowerCase()}.`
}
