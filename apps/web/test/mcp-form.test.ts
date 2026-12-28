import type { McpServer } from '@bazilion/api-types'
import { expect, test } from 'vitest'
import {
  appChanges,
  appDraft,
  argsOf,
  argsText,
  EMPTY_MCP_DRAFT,
  type McpDraft,
  mcpServerForm,
} from '../src/lib/mcp-form.ts'

const draft = (more: Partial<McpDraft>): McpDraft => ({ ...EMPTY_MCP_DRAFT, ...more })

test('nothing typed: nothing to add and nothing to complain about', () => {
  expect(mcpServerForm(EMPTY_MCP_DRAFT)).toEqual({ problems: {}, missing: null, body: null })
})

test('a stdio server needs a name and a command, and sends its arguments split', () => {
  expect(mcpServerForm(draft({ name: 'files' }))).toEqual({
    problems: {},
    missing: 'It needs a name and a command.',
    body: null,
  })
  expect(mcpServerForm(draft({ command: 'npx' })).missing).toBe('It needs a name and a command.')
  expect(
    mcpServerForm(
      draft({ name: ' files ', command: ' npx ', args: ' -y  @scope/server /srv/data ' }),
    ),
  ).toEqual({
    problems: {},
    missing: null,
    body: {
      name: 'files',
      transport: 'stdio',
      command: 'npx',
      args: ['-y', '@scope/server', '/srv/data'],
      url: null,
      authToken: undefined,
    },
  })
  // What was typed for the other transport is not sent.
  expect(
    mcpServerForm(draft({ name: 'files', command: 'npx', url: 'https://x.test/mcp', token: 't' }))
      .body,
  ).toMatchObject({ url: null, authToken: undefined })
})

test('an http server needs a name and an address the daemon accepts', () => {
  const http = (more: Partial<McpDraft>) => mcpServerForm(draft({ transport: 'http', ...more }))
  expect(http({ name: 'docs' }).missing).toBe('It needs a name and an address.')
  expect(http({ name: 'docs', url: ' https://mcp.example.com/mcp ', token: 'secret' })).toEqual({
    problems: {},
    missing: null,
    body: {
      name: 'docs',
      transport: 'http',
      command: null,
      args: [],
      url: 'https://mcp.example.com/mcp',
      authToken: 'secret',
    },
  })
  expect(http({ name: 'docs', url: 'http://127.0.0.1:8080/mcp' }).body?.authToken).toBeUndefined()

  for (const [url, problem] of [
    ['mcp.example.com/mcp', 'An http:// or https:// address.'],
    ['ftp://mcp.example.com', 'An http:// or https:// address.'],
    [
      'https://me:secret@mcp.example.com/mcp',
      'No user name or password in the address: a token goes in the field beside it.',
    ],
    ['https://mcp.example.com/mcp#tools', 'An address without a # part.'],
  ] as const) {
    expect(http({ name: 'docs', url })).toEqual({
      problems: { url: problem },
      missing: null,
      body: null,
    })
  }
})

test('the name becomes part of every tool’s name, so it is letters, digits and underscores', () => {
  for (const name of ['my server', 'foo-bar', 'café', 'a.b']) {
    const form = mcpServerForm(draft({ name, command: 'npx' }))
    expect(form.problems.name).toBe(
      'Letters, digits and underscores only: its tools are named after it.',
    )
    expect(form.body).toBeNull()
  }
  expect(mcpServerForm(draft({ name: 'Play_wright2', command: 'npx' })).body?.name).toBe(
    'Play_wright2',
  )
})

test('a line of arguments is the list a command gets, and reads back as it was', () => {
  expect(argsOf(' -y  @scope/server "/srv/my data" ')).toEqual([
    '-y',
    '@scope/server',
    '/srv/my data',
  ])
  expect(argsOf(String.raw`"C:\Users\Lena Doe\server.js" C:\tools --dir="/srv/my data"`)).toEqual([
    String.raw`C:\Users\Lena Doe\server.js`,
    String.raw`C:\tools`,
    '--dir=/srv/my data',
  ])
  for (const args of [
    ['-y', '@scope/server', '/srv/data'],
    ['--name', 'two words', ''],
    ['a "quoted" word', 'back\\slash', 'C:\\my files'],
    [],
  ]) {
    expect(argsOf(argsText(args))).toEqual(args)
  }
})

const app = (more: Partial<McpServer> = {}): McpServer => ({
  id: 's1',
  name: 'files',
  transport: 'stdio',
  command: 'npx',
  args: ['-y', '@scope/server', '/srv/my data'],
  url: null,
  hasAuthToken: false,
  enabled: true,
  createdAt: 0,
  updatedAt: 0,
  ...more,
})

test('changing an app sends only what was changed', () => {
  const server = app()
  const change = (more: Partial<ReturnType<typeof appDraft>>, taken: string[] = []) =>
    appChanges(server, { ...appDraft(server), ...more }, taken)
  expect(change({})).toEqual({ problems: {}, body: {} })
  expect(change({ name: ' docs ' }).body).toEqual({ name: 'docs' })
  expect(change({ args: '-y @scope/server' }).body).toEqual({ args: ['-y', '@scope/server'] })
  expect(change({ name: 'mail' }, ['mail'])).toEqual({
    problems: { name: 'Another app has this name.' },
    body: null,
  })
  expect(change({ command: ' ' })).toEqual({
    problems: { command: 'It needs a command.' },
    body: null,
  })
})

test('the token of an app at an address is replaced, removed or kept', () => {
  const server = app({
    transport: 'http',
    command: null,
    args: [],
    url: 'https://mcp.example.com/mcp',
    hasAuthToken: true,
  })
  const change = (more: Partial<ReturnType<typeof appDraft>>) =>
    appChanges(server, { ...appDraft(server), ...more }, []).body
  expect(change({ token: 'new' })).toEqual({ authToken: 'new' })
  expect(change({ removeToken: true })).toEqual({ authToken: null })
  expect(change({ url: 'https://mcp.example.com/v2' })).toEqual({
    url: 'https://mcp.example.com/v2',
  })
  expect(change({ url: 'nothing' })).toBeNull()
})
