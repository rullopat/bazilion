// The web services among the accounts, made of the settings of the tools that use them.
import type { ServiceCard, ServiceFieldState } from '@bazilion/api-types'
import { expect, test } from 'vitest'
import { matchesText, removingService, webServices } from '../src/lib/web-services.ts'

const field = (envVar: string, effective = '', set = effective !== '') =>
  ({
    envVar,
    label: envVar,
    kind: 'config',
    set,
    effective,
    input: { type: 'text' },
    when: [{ envVar: 'BAZILION_WEB_SEARCH', is: ['brave'] }],
  }) as unknown as ServiceFieldState

const cards = (search: string, fallback: string, brave: boolean): ServiceCard[] => [
  {
    id: 'web-search',
    displayName: 'Web search',
    fields: [
      field('BAZILION_WEB_SEARCH', search),
      field('BAZILION_WEB_SEARCH_FALLBACK', fallback),
      field('BRAVE_API_KEY', '', brave),
      field('TAVILY_API_KEY'),
    ],
  },
]

const service = (id: string, tools: ServiceCard[]) => {
  const found = webServices(tools).find((entry) => entry.id === id)
  if (!found) throw new Error(id)
  return found
}

test('a service is connected once its key is saved, and says what it does', () => {
  const brave = service('brave', cards('brave', 'tavily', true))
  expect([brave.connected, brave.use]).toEqual([true, 'Web search'])
  // On its own page the key is shown whatever the search is set to.
  expect(brave.settings.fields.map((each) => [each.envVar, each.when])).toEqual([
    ['BRAVE_API_KEY', undefined],
  ])
  const tavily = service('tavily', cards('brave', 'tavily', true))
  expect([tavily.connected, tavily.use]).toEqual([
    false,
    'Web search, when the first cannot answer',
  ])
  expect(service('brave', cards('off', 'brave', true)).use).toBe('Not used yet')
  expect(removingService(brave)).toContain('Agents use it for: web search.')
})

test('a search finds what holds every word', () => {
  expect(matchesText(['Brave Search', 'Searches the web'], 'web brave')).toBe(true)
  expect(matchesText(['Brave Search', undefined], 'exa')).toBe(false)
  expect(matchesText(['Brave Search'], ' ')).toBe(true)
})
