import { expect, test } from 'vitest'
import {
  baseName,
  describeStep,
  lineChange,
  parseArgs,
  summarizeSteps,
} from '../src/lib/tool-steps.ts'

test('a tool call reads as what was done and to what', () => {
  expect(describeStep('bash', { command: 'pnpm test\nsecond line' })).toMatchObject({
    verb: 'Ran',
    target: 'pnpm test',
    doing: 'running a command',
    kind: 'command',
  })
  expect(describeStep('write', { path: 'site/theme.js', content: 'x' })).toMatchObject({
    verb: 'Wrote',
    target: 'site/theme.js',
    doing: 'writing theme.js',
    kind: 'write',
  })
  expect(describeStep('edit', { path: 'a/b.css' })).toMatchObject({
    verb: 'Edited',
    doing: 'editing b.css',
  })
  expect(describeStep('web_fetch', { url: 'https://example.com/docs/page' })).toMatchObject({
    doing: 'reading example.com',
    kind: 'web',
  })
  expect(describeStep('deliver_file', { path: 'out/cover.png' })).toMatchObject({
    verb: 'Delivered',
    kind: 'deliver',
  })
  expect(describeStep('browser_click', {})).toMatchObject({
    verb: 'In the browser:',
    target: 'click',
  })
  // Recall searches or rereads the messages a summary replaced.
  expect(describeStep('recall', { query: 'launch date' })).toMatchObject({
    verb: 'Searched older messages for',
    target: 'launch date',
    kind: 'read',
  })
  expect(describeStep('recall', { from: 12 })).toMatchObject({
    verb: 'Reread older messages',
    target: null,
    doing: 'rereading older messages',
  })
  // A tool it has no words for still says which tool ran.
  expect(describeStep('mcp__files__search', null)).toMatchObject({
    verb: 'Used',
    target: 'mcp__files__search',
    kind: 'other',
  })
})

test('a long command is cut to one line', () => {
  const described = describeStep('bash', { command: `echo ${'x'.repeat(200)}` })
  expect(described.target?.length).toBeLessThanOrEqual(96)
  expect(described.target?.endsWith('…')).toBe(true)
})

test('a group of steps is summed up by kind', () => {
  expect(summarizeSteps(['command', 'read', 'write', 'write', 'write'])).toBe(
    '1 command, 1 lookup, 3 files written',
  )
  expect(summarizeSteps(['deliver', 'deliver', 'command'])).toBe('1 command, 2 files delivered')
  expect(summarizeSteps(['other'])).toBe('1 more')
  expect(summarizeSteps([])).toBe('')
})

test('a write or an edit says how many lines it added and removed', () => {
  expect(lineChange('write', { content: 'a\nb\nc\n' })).toEqual({ added: 3, removed: 0 })
  expect(
    lineChange('edit', {
      edits: [
        { oldText: 'one', newText: 'one\ntwo' },
        { oldText: 'x\ny', newText: '' },
      ],
    }),
  ).toEqual({ added: 2, removed: 3 })
  expect(lineChange('bash', { command: 'ls' })).toBeNull()
  expect(lineChange('edit', { path: 'a' })).toBeNull()
})

test('arguments that are not an object are no arguments', () => {
  expect(parseArgs('{"path":"a"}')).toEqual({ path: 'a' })
  expect(parseArgs('[1,2]')).toBeNull()
  expect(parseArgs('not json')).toBeNull()
  expect(baseName('a/b/c.txt')).toBe('c.txt')
  expect(baseName('dir/')).toBe('dir')
})

test('schedules and secrets read as what the Agent did, never a value', () => {
  expect(describeStep('schedule_add', { message: 'm', in_minutes: 120 })).toMatchObject({
    verb: 'Set a schedule',
    doing: 'setting a schedule',
  })
  expect(describeStep('secret_request', { name: 'GITHUB_TOKEN', reason: 'r' })).toMatchObject({
    verb: 'Asked you for',
    target: 'GITHUB_TOKEN',
    icon: 'question',
  })
})

test('a step about what is written about you names the part the call named, and guesses none', () => {
  expect(describeStep('user_md_write', { part: 'shared' })).toMatchObject({
    verb: 'Updated About you',
    doing: 'updating About you',
  })
  expect(describeStep('user_md_get', { part: 'team' })).toMatchObject({
    verb: 'Read its notes about you in this Team',
  })
  // A call without a part wrote About you, or the Team's notes where About you is left out,
  // as every call from before the two parts did: the step says neither.
  for (const args of [{}, null, { content: 'x' }]) {
    expect(describeStep('user_md_write', args).verb).toBe('Updated what is written about you')
    expect(describeStep('user_md_get', args).verb).toBe('Read what is written about you')
  }
})

test('a skill an Agent wrote is a step with its name', () => {
  expect(describeStep('skill_write', { name: 'deploy-the-site', body: '…' })).toMatchObject({
    verb: 'Wrote the skill',
    target: 'deploy-the-site',
    icon: 'write',
  })
  expect(describeStep('skill_write', null)).toMatchObject({
    doing: 'writing a skill',
    target: null,
  })
})
