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

test("a request's failed turn offers no message of the owner's to send again", () => {
  const msg = '0f4c2a1e-1111-4222-8333-944455556666'
  const wake = [
    '[[bazilion:inbox-wake]]',
    'You have 1 new message in your inbox:',
    '',
    `--- from Ada (message ${msg}) ---`,
    'Mend the kite.',
  ].join('\n')
  const html = inTheWorkspace(
    createElement(TranscriptBlocks, {
      entries: projectMessages([
        { role: 'user', content: wake },
        {
          role: 'assistant',
          content: '',
          stopped: 'failed',
          failure: { provider: 'LM Studio', reason: 'The model is not loaded.' },
        },
      ]),
      markdownReady: false,
    }),
  )
  expect(html).toContain('did not reply')
  expect(html).toContain('The model is not loaded.')
  // Whether it can be tried again is asked of the daemon once the page runs (TryAgain).
  expect(html).not.toContain('Send your message again')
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

test('the fallback’s note says who did not reply, who answered, and who answers next', () => {
  const refusal = { provider: 'ChatGPT', model: 'gpt-6.2-sol', reason: 'The usage limit.' }
  const fireworks = { provider: 'Fireworks AI', model: 'auto' }
  const html = inTheWorkspace(
    createElement(TranscriptBlocks, {
      entries: projectMessages([
        { role: 'user', content: 'Draft the post' },
        { role: 'assistant', content: '', failure: refusal, takenOverBy: fireworks },
        { role: 'assistant', content: 'Here is a draft.', writtenBy: fireworks },
      ]),
      markdownReady: false,
    }),
  )
  expect(html).toContain('ChatGPT (gpt-6.2-sol) did not reply:')
  expect(html).toContain('The usage limit.')
  expect(html).toContain('Fireworks AI (auto) answered instead.')
  expect(html).toContain('The next message goes to gpt-6.2-sol again.')
  expect(html).toMatch(/<a href="\/\?panel=agent"[^>]*>Fallback for this Agent<\/a>/)
  // The reply carries the model that wrote it.
  expect(html).toContain('Fireworks AI · auto')
  expect(html).not.toContain('choose another model')
})

test('a reply names the model that answered it, where its server chose one of several', () => {
  const html = inTheWorkspace(
    createElement(TranscriptBlocks, {
      entries: projectMessages([
        { role: 'user', content: 'Draft the post' },
        { role: 'assistant', content: 'Here is a draft.', answeredBy: 'large-one' },
        { role: 'user', content: 'Shorter' },
        { role: 'assistant', content: 'Here.' },
      ]),
      markdownReady: false,
    }),
  )
  // Once, on the reply it answered, and read out as what it is.
  expect(html.split('large-one')).toHaveLength(2)
  expect(html).toMatch(/<span class="sr-only">Answered by <\/span>large-one/)
  expect(html).toContain('title="The model that answered"')
})

test('when the fallback fails too, the failure names both', () => {
  const html = inTheWorkspace(
    createElement(TranscriptBlocks, {
      entries: projectMessages([
        { role: 'user', content: 'Draft the post' },
        {
          role: 'assistant',
          content: '',
          failure: { provider: 'ChatGPT', model: 'gpt-6.2-sol', reason: 'The usage limit.' },
          takenOverBy: { provider: 'Fireworks AI', model: 'auto' },
        },
        {
          role: 'assistant',
          content: '',
          stopped: 'failed',
          failure: { provider: 'Fireworks AI', model: 'auto', reason: 'No credential.' },
          writtenBy: { provider: 'Fireworks AI', model: 'auto' },
        },
      ]),
      markdownReady: false,
    }),
  )
  expect(html).toMatch(/ChatGPT.*\(gpt-6\.2-sol\).* did not reply/)
  expect(html).toContain('The usage limit.')
  expect(html).toContain('The fallback, Fireworks AI (auto), did not reply either')
  expect(html).toContain('No credential.')
  expect(html).toMatch(/<a href="\/\?panel=agent"[^>]*>choose another model<\/a>/)
  expect(html).not.toContain('answered instead')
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

test('a long group stays open while the Agent is at it, also between two steps', () => {
  // Seven reads, each answered: between them none runs, while the Agent decides the next step.
  const reads = Array.from({ length: 7 }, (_, index) => `r${index + 1}`)
  const atWork: ProviderMessage[] = [
    { role: 'user', content: 'Read the site.' },
    {
      role: 'assistant',
      content: '',
      toolCalls: reads.map((id) => call(id, 'read', { path: `site/${id}.html` })),
    },
    ...reads.map(
      (id): ProviderMessage => ({ role: 'tool', toolCallId: id, toolName: 'read', content: 'ok' }),
    ),
  ]
  const shown = (messages: ProviderMessage[], working: boolean) =>
    renderToStaticMarkup(
      createElement(TranscriptBlocks, {
        entries: projectMessages(messages),
        markdownReady: false,
        working,
      }),
    ).includes('site/r7.html')
  expect(shown(atWork, true)).toBe(true)
  // The turn is over: the group folds to its line.
  expect(shown(atWork, false)).toBe(false)
  // The Agent wrote after the steps: it moved on, and the group folds while the turn goes on.
  expect(shown([...atWork, { role: 'assistant', content: 'All read.' }], true)).toBe(false)
})
