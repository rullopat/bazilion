// The Requests sheet (BAZ-120) with the daemon's answers stubbed: the bars, the list, one request
// in detail, the empty states, and the Developer tools card that turns recording on. How it looks
// and works in a browser is in e2e/web-agents.e2e.test.ts.

import type {
  ModelRequestListResponse,
  ModelRequestResponse,
  ModelRequestSummary,
  ServiceCard,
} from '@bazilion/api-types'
import { type ReactElement, createElement as typedCreateElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test } from 'vitest'
import { RequestBars } from '../src/components/requests/RequestBars.tsx'
import { type DetailView, RequestDetail } from '../src/components/requests/RequestDetail.tsx'
import { RequestsBoard } from '../src/components/requests/RequestsSheet.tsx'
import { DeveloperCard } from '../src/components/setup/SystemCards.tsx'

const createElement = typedCreateElement as (
  type: unknown,
  props?: object | null,
  ...children: unknown[]
) => ReactElement
const html = (element: ReactElement): string => renderToStaticMarkup(element)
const nothing = () => {}
const later = async () => {}
/** The text a screen shows, tags and hidden words left out. */
const text = (markup: string): string =>
  markup
    .replace(/<span class="sr-only">[^<]*<\/span>/g, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#x27;/g, '’')
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ')

const PATH = '/api/agents/a1/conversations/c1/requests'

function request(n: number, patch: Partial<ModelRequestSummary> = {}): ModelRequestSummary {
  return {
    n,
    sentAt: Date.UTC(2026, 11, 4, 14, 3, n),
    provider: 'lmstudio',
    model: 'paper-coder-32b',
    api: 'openai-completions',
    chars: { tools: 30_000, system: 8_000, messages: 2_000 * n, settings: 100 },
    tools: 24,
    messages: n * 2,
    start: n === 1 ? { kind: 'first' } : { kind: 'kept' },
    reply: {
      endedAt: Date.UTC(2026, 11, 4, 14, 3, n) + 3_100,
      firstTokenMs: 800,
      usage: { input: 1_310, output: 512, cacheRead: 46_900, cacheWrite: 0 },
      stopReason: 'stop',
      error: null,
      status: 200,
    },
    ...patch,
  }
}

const changed = request(3, {
  start: { kind: 'changed', part: 'tools', path: ['schedule_add', 'description'], keptShare: 0.61 },
  reply: {
    endedAt: Date.UTC(2026, 11, 4, 14, 3, 3) + 72_000,
    firstTokenMs: 70_000,
    usage: { input: 50_210, output: 300, cacheRead: 0, cacheWrite: 0 },
    stopReason: 'toolUse',
    error: null,
    status: 200,
  },
})

function board(data: ModelRequestListResponse, working = false): string {
  return html(createElement(RequestsBoard, { path: PATH, data, working, onChanged: later }))
}

test('with nothing recorded, the sheet says where Developer tools are turned on, or that they are', () => {
  const off = board({ recording: false, requests: [] })
  expect(text(off)).toContain('Developer tools are off')
  expect(off).toContain('href="/config/system?open=developer"')
  expect(off).not.toContain('Delete these requests')

  const on = board({ recording: true, requests: [] })
  expect(text(on)).toContain('Requests show here from the next message.')
  expect(on).not.toContain('/config/system')
})

test('each request has a bar, oldest first, and the newest is selected until another is picked', () => {
  const markup = board({ recording: true, requests: [request(1), request(2), changed] })
  const bars = [...markup.matchAll(/<button[^>]*aria-label="(Request \d+:[^"]*)"[^>]*>/g)]
  expect(bars.map((bar) => bar[1])).toEqual([
    'Request 1: 48,210 prompt tokens: 46,900 from the cache (97%), 1,310 processed. First request.',
    'Request 2: 48,210 prompt tokens: 46,900 from the cache (97%), 1,310 processed. Same start.',
    'Request 3: 50,210 prompt tokens, none from the cache. Changed at tools › schedule_add › description.',
  ])
  // One stop for the Tab key, on the selected bar; the arrow keys move along the others.
  expect(bars.map((bar) => /tabindex="(-?\d)"/.exec(bar[0])?.[1])).toEqual(['-1', '-1', '0'])
  expect(bars.map((bar) => bar[0].includes('aria-current="true"'))).toEqual([false, false, true])
  expect(markup).toContain(
    'role="toolbar" aria-label="Prompt tokens of each request, oldest first"',
  )
  // The bar whose start changed carries the mark; the tallest is the plot's height, all processed.
  const third = markup.slice(markup.indexOf(bars[2]?.[0] ?? ''))
  expect(third.slice(0, third.indexOf('</button>'))).toContain('<svg')
  expect(third).toContain('bg-chart-processed" style="height:144px"')
  expect(markup).toContain('Read from the cache')
  expect(markup).toContain('Start changed, or another model')
})

test('the list says each request’s time, prompt, output, how long it took and how it started', () => {
  const markup = board({ recording: true, requests: [request(1), request(2), changed] })
  const shown = text(markup)
  expect(shown).toContain('3 requests, 147k prompt tokens, 64% read from the provider’s cache.')
  expect(shown).toContain('The start changed once.')
  expect(shown).toContain('48k prompt , 97% from the cache · 512 out')
  expect(shown).toContain('3.1 s · first token 800 ms')
  expect(shown).toContain('50k prompt , 0% from the cache · 300 out')
  expect(shown).toContain('1 min 12 s · first token 1 min 10 s')
  expect(shown).toContain('First request')
  expect(shown).toContain('Same start')
  expect(shown).toContain('Changed at tools › schedule_add › description (61% kept)')
  expect(shown).toContain('Delete these requests')
  // The newest in detail, which loads in the browser.
  expect(markup).toContain('id="request-detail"')
  expect(shown).toContain('Request 3')
  expect(shown).toContain('Loading the request…')
})

test('a request without a reply says it waits while its turn runs, and an error says what it was', () => {
  const waiting = board(
    { recording: true, requests: [request(1), request(2, { reply: null })] },
    true,
  )
  expect(text(waiting)).toContain('Waiting for the reply')
  const ended = board({ recording: true, requests: [request(1), request(2, { reply: null })] })
  expect(text(ended)).toContain('No reply: the turn ended without one')
  const failed = board({
    recording: true,
    requests: [
      request(1, {
        reply: {
          endedAt: Date.UTC(2026, 11, 4, 14, 3, 2),
          firstTokenMs: null,
          usage: null,
          stopReason: 'error',
          error: 'rate limited',
          status: 429,
        },
      }),
    ],
  })
  expect(text(failed)).toContain('Error: HTTP 429: rate limited')
})

test('requests recorded before Developer tools were turned off stay, and the sheet says so', () => {
  const shown = text(board({ recording: false, requests: [request(1)] }))
  expect(shown).toContain('Developer tools are off.')
  expect(shown).toContain('These were recorded while they were on; new requests are not.')
  // They can still be deleted.
  expect(shown).toContain('Delete these requests')
})

test('the bars of many requests all show, at the width of a bar each', () => {
  const many = Array.from({ length: 300 }, (_, index) => request(index + 1))
  const markup = html(
    createElement(RequestBars, {
      requests: many,
      selected: 300,
      waiting: false,
      onSelect: nothing,
    }),
  )
  expect(markup.match(/aria-label="Request \d+:/g)).toHaveLength(300)
  expect(text(markup)).toContain('#1')
  expect(text(markup)).toContain('#300')
})

const payload = {
  model: 'paper-coder-32b',
  max_tokens: 8192,
  tools: [
    { type: 'function', function: { name: 'read', description: 'Read a file.' } },
    {
      type: 'function',
      function: { name: 'schedule_add', description: 'Add a schedule. Times are in UTC.' },
    },
  ],
  messages: [
    { role: 'system', content: 'You are Mira.' },
    {
      role: 'user',
      content: [
        { type: 'text', text: 'Look' },
        { type: 'image_url', image_url: { url: '[image/png, 2 MB]' } },
      ],
    },
  ],
}

const detail: ModelRequestResponse = {
  request: changed,
  payload,
  items: [
    { part: 'tools', label: 'read', pointer: '/tools/0', chars: 80, status: 'same' },
    { part: 'tools', label: 'schedule_add', pointer: '/tools/1', chars: 120, status: 'changed' },
    { part: 'system', label: 'System prompt', pointer: '/messages/0', chars: 40, status: 'same' },
    { part: 'messages', label: '1 · user', pointer: '/messages/1', chars: 90, status: 'added' },
    { part: 'settings', label: 'max_tokens', pointer: '/max_tokens', chars: 4, status: 'same' },
  ],
  change: {
    previous: changed.n - 1,
    part: 'tools',
    path: ['schedule_add', 'description'],
    before: 'Add a schedule. The time now is 14:02 UTC.',
    after: 'Add a schedule. Times are in UTC.',
  },
}

function detailView(
  view: DetailView,
  loaded: ModelRequestResponse | null = detail,
  previous: number | null = 2,
): string {
  return html(
    createElement(RequestDetail, {
      summary: changed,
      previous,
      detail: loaded,
      error: null,
      waiting: false,
      path: `${PATH}/3`,
      view,
      onView: nothing,
    }),
  )
}

test('a request in detail says its model, prompt, output, time and start', () => {
  const shown = text(detailView('contents'))
  expect(shown).toContain('paper-coder-32b')
  expect(shown).toContain('lmstudio · openai-completions')
  expect(shown).toContain('50,210 tokens')
  expect(shown).toContain('0 read from the cache (0%), 50,210 processed')
  expect(shown).toContain('300 tokens')
  expect(shown).toContain('The model called tools')
  expect(shown).toContain('1 min 12 s, the first token after 1 min 10 s')
  expect(shown).toContain('Changed at tools › schedule_add › description, 61% kept')
  // Contents, Change and Body: one of three, pressed.
  expect(detailView('contents')).toMatch(/aria-pressed="true"[^>]*>Contents</)
})

test('Contents lists the parts (tools, system prompt, messages, settings), with sizes and what changed', () => {
  const markup = detailView('contents')
  const groups = [...markup.matchAll(/<section aria-label="([^"]+)"/g)].map((match) => match[1])
  expect(groups).toEqual(['Tools (2)', 'System prompt', 'Messages (1)', 'Settings'])
  const shown = text(markup)
  expect(shown).toContain('Tools (2) 200 characters 1 changed')
  expect(shown).toContain('System prompt 40 characters As before')
  expect(shown).toContain('Messages (1) 90 characters 1 added')
  expect(shown).toContain('schedule_add 120 characters Changed')
  expect(shown).toContain('1 · user 90 characters Added')
  expect(shown).toContain('read 80 characters Same')
  // Each item opens to its value; closed, none is on the page.
  expect(markup.match(/aria-expanded="false"/g)).toHaveLength(5)
  expect(shown).not.toContain('Read a file.')
})

test('Change says where the start first differs and the value there, word by word', () => {
  const markup = detailView('change')
  const shown = text(markup)
  expect(shown).toContain('Changed at tools › schedule_add › description')
  expect(shown).toContain('Request 2 started the same way up to there, 61% of the prompt.')
  expect(markup).toContain(
    '<span class="sr-only">[before: </span>The time now is 14:02<span class="sr-only">]</span></del>',
  )
  expect(markup).toContain(
    '<span class="sr-only">[now: </span>Times are in<span class="sr-only">]</span></ins>',
  )
  expect(markup).toContain('aria-label="The value there, before and now, word by word"')
  expect(markup).toContain('tabindex="0"')
})

test('Change names the request it compared with, which is not always the number before', () => {
  // Request 2 could not be read: request 3 was compared with request 1, as the change says.
  const skipped = { ...detail, change: detail.change && { ...detail.change, previous: 1 } }
  expect(text(detailView('change', skipped, 1))).toContain(
    'Request 1 started the same way up to there, 61% of the prompt.',
  )
  // A start that did not change has no change to say it: the one before it in the list.
  const kept = text(detailView('change', { ...detail, request: request(3), change: null }, 1))
  expect(kept).toContain('It starts as request 1 did')
  const other = text(
    detailView(
      'change',
      {
        ...detail,
        request: request(3, { start: { kind: 'model', previous: 'openai:gpt-5' } }),
        change: null,
      },
      1,
    ),
  )
  expect(other).toContain('Request 1 went to openai:gpt-5.')
})

test('Body shows the body as sent, to copy or download, and offers the images left out of it', () => {
  const markup = detailView('body')
  const shown = text(markup)
  expect(shown).toContain('"max_tokens": 8192')
  expect(shown).toContain('Copy')
  expect(shown).toContain('Download request-3.json')
  expect(shown).toContain('The data of its 1 image is left out here.')
  expect(shown).toContain('Download it with the images')
  expect(markup).toContain('aria-label="The body as sent"')

  const noImages = text(detailView('body', { ...detail, payload: { ...payload, messages: [] } }))
  expect(noImages).not.toContain('left out')
})

test('a request still loading says so, under what the list already knows of it', () => {
  const shown = text(detailView('contents', null))
  expect(shown).toContain('Loading the request…')
  expect(shown).toContain('50,210 tokens')
})

function developerCard(effective: string, environment = false): string {
  const settings: ServiceCard = {
    id: 'developer',
    displayName: 'Developer tools',
    fields: [
      {
        envVar: 'BAZILION_RECORD_REQUESTS',
        kind: 'config',
        label: 'Record requests to the model',
        input: { type: 'switch', on: 'true', off: 'false', default: false },
        set: effective === 'true',
        effective,
        ...(environment ? { environment: true } : {}),
      },
    ],
  }
  return html(createElement(DeveloperCard, { settings, onSaved: later }))
}

test('the Developer tools card switches recording, and says what it keeps and that it takes room', () => {
  const off = developerCard('false')
  expect(off).toContain('id="system-developer"')
  expect(off).toContain(
    'role="switch" aria-checked="false" aria-label="Record requests to the model"',
  )
  expect(text(off)).toContain('Off')
  expect(text(off)).toContain('It takes about as much room again as the conversations.')

  const on = developerCard('true')
  expect(on).toContain('aria-checked="true"')
  expect(text(on)).toContain('Recording')

  // Set in the daemon's environment: said, and not switched here.
  const fixed = developerCard('true', true)
  expect(text(fixed)).toContain('Set by BAZILION_RECORD_REQUESTS in the daemon’s environment.')
  expect(fixed).toMatch(/role="switch"[^>]*disabled=""/)
})
