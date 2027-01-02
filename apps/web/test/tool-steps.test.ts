import { expect, test } from 'vitest'
import {
  baseName,
  describeStep,
  lineChange,
  parseArgs,
  scriptCallsSummary,
  scriptCallsText,
  summarizeSteps,
  writingCall,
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

test('a script is captioned with what its first line says it is for (BAZ-164)', () => {
  const code = '// Compare the three offers\nconst pages = await tools.web_fetch({ url })'
  expect(describeStep('codemode', { code })).toMatchObject({
    verb: 'Ran the script',
    target: 'Compare the three offers',
    doing: 'running the script “Compare the three offers”',
    icon: 'terminal',
    kind: 'command',
  })
  // A running turn reports that line alone.
  expect(describeStep('codemode', { title: 'Compare the three offers' }).doing).toBe(
    'running the script “Compare the three offers”',
  )
  // A script that says nothing of itself is a script, as before.
  for (const args of [{ code: 'return 1' }, {}, null])
    expect(describeStep('codemode', args)).toMatchObject({
      verb: 'Ran a script',
      target: null,
      doing: 'running a script',
    })
  // The line Pi reads for a script's limits is not what the script is for.
  expect(
    describeStep('codemode', { code: '// @options: {"timeout_ms": 60000}\nreturn 1' }).target,
  ).toBeNull()
  const long = describeStep('codemode', { code: `// ${'word '.repeat(60)}\nreturn 1` })
  expect(long.target?.length).toBeLessThanOrEqual(96)
})

test('a script’s calls are listed with what each worked on, and summed up by tool', () => {
  const calls = [
    { name: 'web_fetch', status: 'ok' as const, target: 'https://example.com/a' },
    { name: 'web_fetch', status: 'error' as const, target: 'https://example.com/b' },
    { name: 'memory_search', status: 'running' as const },
    { name: 'web_fetch', status: 'ok' as const },
  ]
  expect(scriptCallsText(calls)).toBe(
    '✓ web_fetch https://example.com/a\n✗ web_fetch https://example.com/b\n… memory_search\n✓ web_fetch',
  )
  // In the order it first called each: what captions a script that does not say what it is for.
  expect(scriptCallsSummary(calls)).toBe('web_fetch ×3, memory_search')
  expect(scriptCallsSummary([{ name: 'bash', status: 'ok' }])).toBe('bash')
  expect(scriptCallsSummary([])).toBeNull()
})

test('a call the model is writing reads as what is being written', () => {
  expect(writingCall('codemode', null)).toBe('writing a script')
  expect(writingCall('codemode', { title: 'Compare the three offers' })).toBe(
    'writing the script “Compare the three offers”',
  )
  expect(writingCall('bash', { command: 'pnpm test' })).toBe('writing a command')
  // Any other call reads as what it will do.
  expect(writingCall('write', { path: 'notes/plan.md' })).toBe('writing plan.md')
  expect(writingCall('web_fetch', { url: 'https://example.com/docs' })).toBe(
    describeStep('web_fetch', { url: 'https://example.com/docs' }).doing,
  )
})

test('what a model of its own makes reads as what is made', () => {
  expect(describeStep('video_generate', { prompt: 'Waves' })).toMatchObject({
    doing: 'making a video',
    verb: 'Made a video',
  })
  expect(describeStep('audio_generate', { kind: 'music', prompt: 'x' }).doing).toBe('making music')
  expect(describeStep('audio_generate', { kind: 'sound', prompt: 'x' })).toMatchObject({
    doing: 'making a sound',
    verb: 'Made a sound',
  })
  expect(describeStep('speak', { text: 'Hello' })).toMatchObject({
    doing: 'reading a text out',
    verb: 'Read a text out',
  })
  expect(describeStep('transcribe', { path: 'calls/meeting.m4a' })).toMatchObject({
    doing: 'transcribing meeting.m4a',
    verb: 'Transcribed',
    target: 'calls/meeting.m4a',
  })
  expect(describeStep('transcribe', null).doing).toBe('transcribing a recording')
})

test('what a small model of its own draws, decides or checks says so (BAZ-167)', () => {
  expect(
    describeStep('speak', { text: 'Hello', like: 'uploads/my-voice.wav', like_text: 'Testing.' }),
  ).toMatchObject({
    doing: 'reading a text out in the voice of my-voice.wav',
    verb: 'Read a text out in the voice of',
    target: 'uploads/my-voice.wav',
  })
  expect(describeStep('speak', { text: 'Hello', describe: 'A calm woman.' })).toMatchObject({
    doing: 'reading a text out in a voice it describes',
    verb: 'Read a text out in a voice it described',
    target: null,
  })
  expect(describeStep('picture_to_svg', { path: 'art/logo.png' })).toMatchObject({
    doing: 'drawing logo.png as an SVG',
    verb: 'Made an SVG of',
    target: 'art/logo.png',
    kind: 'deliver',
  })
  expect(describeStep('picture_to_svg', null).doing).toBe('drawing a picture as an SVG')
  const question = { id: 'a', type: 'noul', question: 'Is it late?' }
  expect(describeStep('decide', { about: 'x', questions: [question] })).toMatchObject({
    doing: 'asking a decision model 1 question',
    verb: 'Asked a decision model 1 question',
    target: null,
  })
  expect(describeStep('decide', { about: 'x', questions: [question, question] }).verb).toBe(
    'Asked a decision model 2 questions',
  )
  expect(describeStep('decide', null).verb).toBe('Asked a decision model')
  expect(describeStep('moderate', { text: 'Hello' })).toMatchObject({
    doing: 'checking whether a text is safe',
    verb: 'Checked whether a text is safe',
  })
})
