import type { Agent, ProviderMessage, ResolvedAgent, Team } from '@bazilion/api-types'
import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test, vi } from 'vitest'

// Links render as plain anchors: these tests are about the transcript, not the router.
vi.mock('@tanstack/react-router', () => {
  const href = (search?: Record<string, unknown>) =>
    `/?${new URLSearchParams(
      Object.entries(search ?? {}).filter((entry): entry is [string, string] => {
        return typeof entry[1] === 'string'
      }),
    )}`
  return {
    Link: ({ children, search }: { children: ReactNode; search?: Record<string, unknown> }) =>
      createElement('a', { href: href(search) }, children),
    // What WorkspaceLink asks of the router: where a place is, and the address now.
    useRouter: () => ({
      state: { location: { search: {} } },
      buildLocation: ({ search }: { search?: Record<string, unknown> }) => ({
        href: href(search),
      }),
      navigate: () => Promise.resolve(),
    }),
  }
})

import { projectMessages } from '../src/components/chat/entries.ts'
import { TranscriptBlocks } from '../src/components/chat/Transcript.tsx'
import { WorkspaceProvider } from '../src/components/workspace/context.tsx'

const team = { id: 'launch', name: 'Launch', policyMode: 'restricted' } as Team
const agent = (id: string, name: string) =>
  ({ id, name, teamId: 'launch', status: 'idle' }) as Agent
const agents = [agent('dev', 'Dev'), agent('pixel', 'Pixel')]

const call = (id: string, name: string, args: unknown) => ({
  id,
  name,
  arguments: JSON.stringify(args),
})

const history: ProviderMessage[] = [
  { role: 'user', content: 'Add dark mode and ask Pixel for a cover.' },
  {
    role: 'assistant',
    content: 'On it.',
    toolCalls: [
      call('t1', 'bash', { command: 'ls site' }),
      call('t2', 'write', { path: 'site/theme.js', content: 'a\nb\n' }),
      call('t3', 'send_message', { to: 'pixel', text: 'We need a cover image.' }),
    ],
  },
  { role: 'tool', toolCallId: 't1', toolName: 'bash', content: 'index.html' },
  { role: 'tool', toolCallId: 't2', toolName: 'write', content: 'ok' },
  { role: 'tool', toolCallId: 't3', toolName: 'send_message', content: 'sent' },
  { role: 'assistant', content: 'Done.' },
]

const workspace = {
  agents,
  teams: [team],
  profiles: [],
  teamTemplates: [],
  agent: { agent: agents[0], team } as ResolvedAgent,
  team,
  conversationId: 'c1',
  search: { agent: 'dev' },
  speech: { speech: false, transcription: false },
  requestsShown: false,
  timeline: true,
  setTimeline: () => {},
}

/** The markup of a transcript inside the workspace, where its links are. */
function inTheWorkspace(blocks: ReactNode): string {
  return renderToStaticMarkup(
    // biome-ignore lint/correctness/noChildrenProp: createElement types want it in the props.
    createElement(WorkspaceProvider, { value: workspace, children: blocks }),
  )
}

function render(inWorkspace: boolean): string {
  const blocks = createElement(TranscriptBlocks, {
    entries: projectMessages(history),
    markdownReady: false,
  })
  return inWorkspace ? inTheWorkspace(blocks) : renderToStaticMarkup(blocks)
}

test('a turn reads as steps in words, a hand-off card and the way to the diff', () => {
  const html = render(true)
  // Steps say what was done; the raw JSON arguments are not the label.
  expect(html).toContain('2 steps')
  expect(html).toContain('1 command, 1 file written')
  expect(html).toContain('Ran')
  expect(html).toContain('ls site')
  expect(html).toContain('Wrote')
  expect(html).toContain('+2')
  expect(html).not.toContain('{&quot;command&quot;')
  // The message to a teammate is a card naming the teammate, not a step.
  expect(html).toContain('Handed off to a teammate')
  expect(html).toContain('Pixel')
  expect(html).toContain('We need a cover image.')
  expect(html).not.toContain('3 steps')
  // Written files lead to the Changes tab on the first of them.
  expect(html).toContain('1 file written')
  expect(html).toContain('Review changes')
  expect(html).toContain('panel=changes')
  expect(html).toContain('file=site%2Ftheme.js')
})

test('outside the workspace the same transcript renders without its links', () => {
  const html = render(false)
  expect(html).toContain('Handed off to a teammate')
  expect(html).toContain('1 file written')
  expect(html).not.toContain('Review changes')
  expect(html).not.toContain('See connections')
})

test('a refused reply says who did not reply, why, and what to do, for any provider', () => {
  const refused = (failure: NonNullable<ProviderMessage['failure']>, inWorkspace: boolean) => {
    const blocks = createElement(TranscriptBlocks, {
      entries: projectMessages([
        { role: 'user', content: 'Go on' },
        { role: 'assistant', content: '', stopped: 'failed', failure },
      ]),
      markdownReady: false,
    })
    return inWorkspace ? inTheWorkspace(blocks) : renderToStaticMarkup(blocks)
  }
  const html = refused(
    { provider: 'ChatGPT', model: 'gpt-6.2-sol', reason: 'You have hit your usage limit.' },
    true,
  )
  expect(html).toContain('ChatGPT')
  expect(html).toContain('(gpt-6.2-sol)')
  expect(html).toContain('did not reply')
  expect(html).toContain('You have hit your usage limit.')
  // The way to the Agent's model.
  expect(html).toMatch(/<a href="\/\?panel=agent"[^>]*>choose another model<\/a>/)
  expect(html).not.toContain('This reply failed.')

  // A provider that said nothing, outside the workspace: no link, still who and what to do.
  const bare = refused({ provider: 'LM Studio', reason: '' }, false)
  expect(bare).toContain('LM Studio')
  expect(bare).toContain('did not reply')
  expect(bare).toContain('choose another model')
  expect(bare).not.toContain('<a ')
})

test('the line of a day stands above the steps the day starts with', () => {
  // As a summarized conversation opens: with what the summary kept, here an Agent at work.
  const kept: ProviderMessage[] = [
    {
      role: 'assistant',
      content: '',
      at: Date.UTC(2026, 11, 7, 12, 0),
      toolCalls: [call('r1', 'read', { path: 'site/index.html' })],
    },
    { role: 'tool', toolCallId: 'r1', toolName: 'read', content: '<html>' },
    { role: 'assistant', content: 'No theme handling yet.', at: Date.UTC(2026, 11, 7, 12, 1) },
  ]
  const html = renderToStaticMarkup(
    createElement(TranscriptBlocks, { entries: projectMessages(kept), markdownReady: true }),
  )
  const day = html.indexOf('data-mark="day"')
  const steps = html.indexOf('site/index.html')
  const words = html.indexOf('No theme handling yet.')
  expect(day).toBeGreaterThan(-1)
  expect(steps).toBeGreaterThan(day)
  expect(words).toBeGreaterThan(steps)
  // One line for the day: the Agent's words after its steps are of the same day.
  expect(html.split('data-mark="day"')).toHaveLength(2)
})
