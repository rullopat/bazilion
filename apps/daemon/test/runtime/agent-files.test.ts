import {
  closeSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import {
  type AgentFilePlaces,
  findNamedFile,
  namedFileFinder,
  namedInText,
  openNamedFile,
  sentFiles,
} from '../../src/runtime/agent-files.ts'
import { ownerHome } from '../fixtures/owner-home.ts'

// BAZ-129: a file an Agent names, found as its file tools reach it, and nowhere else.

let root: string
let places: AgentFilePlaces
beforeEach(() => {
  // Its real path: a path on this computer is compared by its letters before the disk is read.
  root = realpathSync(mkdtempSync(join(tmpdir(), 'bz-agent-files-')))
  places = {
    workspace: join(root, 'workspace'),
    memory: join(root, 'memory', 'team'),
    uploads: join(root, 'agent', 'uploads'),
  }
  mkdirSync(join(places.workspace, 'out'), { recursive: true })
  mkdirSync(places.uploads, { recursive: true })
  mkdirSync(join(root, 'outside'))
  writeFileSync(join(places.workspace, 'report.md'), '# Q3')
  writeFileSync(join(places.workspace, 'out', 'q3.csv'), 'a,b\n1,2')
  writeFileSync(join(places.uploads, '1a2b3c4d-brief.pdf'), '%PDF-1.7')
  mkdirSync(join(places.memory, 'decisions'), { recursive: true })
  writeFileSync(join(places.memory, 'decisions', 'launch.md'), '# Launch')
  writeFileSync(join(root, 'outside', 'secret.txt'), 'not the Agent’s')
})
afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(root, { recursive: true, force: true })
})

test('a file is found by the name its reply gave it: relative, on this computer, or in a container', () => {
  expect(findNamedFile(places, 'report.md')).toEqual({
    path: 'report.md',
    name: 'report.md',
    byteLength: 4,
    mimeType: 'text/markdown',
  })
  expect(findNamedFile(places, 'out/q3.csv')?.mimeType).toBe('text/csv')
  expect(findNamedFile(places, './out/q3.csv')?.byteLength).toBe(7)
  expect(findNamedFile(places, join(places.workspace, 'report.md'))?.name).toBe('report.md')
  expect(findNamedFile(places, '/workspace/out/q3.csv')?.path).toBe('/workspace/out/q3.csv')
  expect(findNamedFile(places, '/inputs/1a2b3c4d-brief.pdf')?.mimeType).toBe('application/pdf')
  // A note of the Team's memory, as a turn in Docker sees it.
  expect(findNamedFile(places, '/memory/decisions/launch.md')?.byteLength).toBe(8)
  expect(findNamedFile(places, join(places.uploads, '1a2b3c4d-brief.pdf'))?.byteLength).toBe(8)
})

test('a file is found by its path from ~, as an Agent is told its folders', () => {
  ownerHome(root)
  expect(findNamedFile(places, '~/workspace/out/q3.csv')).toMatchObject({
    path: '~/workspace/out/q3.csv',
    name: 'q3.csv',
  })
  expect(findNamedFile(places, '~/outside/secret.txt')).toBeNull()
})

test('a turn in Docker works in the coding folder: its relative names are found there first', () => {
  mkdirSync(join(places.workspace, 'app'))
  writeFileSync(join(places.workspace, 'app', 'main.py'), 'print(1)')
  writeFileSync(join(places.workspace, 'app', 'report.md'), '# Q3 app')
  expect(findNamedFile(places, 'main.py')).toBeNull()
  const docker = { ...places, cwd: 'app' }
  expect(findNamedFile(docker, 'main.py')?.byteLength).toBe(8)
  // The file of the folder the turn worked in, not the workspace's of the same name.
  expect(findNamedFile(docker, 'report.md')?.byteLength).toBe(8)
  // A path that is not in that folder is still the workspace's.
  expect(findNamedFile(docker, 'out/q3.csv')?.byteLength).toBe(7)
})

test('nothing outside the workspace and uploads is found, however it is named or linked', () => {
  const outside = join(root, 'outside', 'secret.txt')
  symlinkSync(outside, join(places.workspace, 'link.txt'))
  symlinkSync(join(root, 'outside'), join(places.workspace, 'escape'), 'dir')
  for (const named of [
    outside,
    '../outside/secret.txt',
    '/workspace/../outside/secret.txt',
    '/inputs/../../outside/secret.txt',
    'link.txt',
    'escape/secret.txt',
    '/workspace/escape/secret.txt',
    '/etc/hosts',
    'out',
    '/workspace',
    'report.md\0',
    '',
    '   ',
  ]) {
    expect(findNamedFile(places, named), named).toBeNull()
  }
  // A link to another of its own files is followed.
  symlinkSync('report.md', join(places.workspace, 'latest.md'))
  expect(findNamedFile(places, 'latest.md')).toMatchObject({ name: 'latest.md', byteLength: 4 })
})

test('a Team linked to a project finds its files through the link', () => {
  const project = join(root, 'project')
  mkdirSync(project)
  writeFileSync(join(project, 'README.md'), '# Project')
  const linked = { ...places, workspace: join(root, 'linked') }
  symlinkSync(project, linked.workspace, 'dir')
  expect(findNamedFile(linked, 'README.md')?.byteLength).toBe(9)
  expect(findNamedFile(linked, join(project, 'README.md'))?.byteLength).toBe(9)
  expect(findNamedFile(linked, '/workspace/README.md')?.byteLength).toBe(9)
})

test('an opened file is read from its descriptor, and a finder looks each name up once', () => {
  const opened = openNamedFile(places, 'report.md')
  expect(opened?.size).toBe(4)
  if (opened) closeSync(opened.fd)
  const find = namedFileFinder(places)
  expect(find('report.md')?.byteLength).toBe(4)
  writeFileSync(join(places.workspace, 'report.md'), '# Q3 and Q4')
  expect(find('report.md')?.byteLength).toBe(4)
  expect(namedFileFinder(places)('report.md')?.byteLength).toBe(11)
})

test('the names a reply gives: code, link targets that are no web address, and words like paths', () => {
  expect(
    namedInText(
      [
        'I saved it to `out/q3.csv` and wrote [the report](report.md).',
        'The sources are at https://example.com/a.pdf and [the site](https://example.com/b.pdf).',
        'See /workspace/charts/sales.png, or notes.txt; then (draft.docx).',
        '```sh\ncat hidden.txt\n```',
        'Version 2 and a [section](#intro) and `npm install`.',
      ].join('\n'),
    ),
  ).toEqual(['out/q3.csv', 'report.md', '/workspace/charts/sales.png', 'notes.txt', 'draft.docx'])
  expect(namedInText('A [file with spaces](my%20notes.md)')).toEqual(['my notes.md'])
  // A folder whose name starts with a dot: the default home is one.
  expect(
    namedInText(
      'Saved to `~/.bazilion/teams/shop/plan.md`, [menu](/srv/.data/my%20menu.pdf) and .github/ci.yml.',
    ),
  ).toEqual(['~/.bazilion/teams/shop/plan.md', '/srv/.data/my menu.pdf', '.github/ci.yml'])
  expect(namedInText('Nothing here.')).toEqual([])
})

test("the notes of the files the owner sent become files, and leave the owner's words alone", () => {
  const note = (path: string, type: string) =>
    `[file saved to ${path} (${type}, 12 KB) — open it with your tools]`
  expect(
    sentFiles(
      [
        'Please look at these.',
        [
          note('/inputs/1a2b3c4d-brief.pdf', 'application/pdf'),
          note('/Users/me (work)/.bazilion/agents/a/uploads/0f0f0f0f-data.csv', 'unknown'),
        ].join('\n'),
      ].join('\n\n'),
    ),
  ).toEqual({
    content: 'Please look at these.',
    files: [
      {
        path: '/inputs/1a2b3c4d-brief.pdf',
        // The line as the Agent read it, for an edit of the message to send again.
        note: note('/inputs/1a2b3c4d-brief.pdf', 'application/pdf'),
        name: 'brief.pdf',
        mimeType: 'application/pdf',
      },
      {
        path: '/Users/me (work)/.bazilion/agents/a/uploads/0f0f0f0f-data.csv',
        note: note('/Users/me (work)/.bazilion/agents/a/uploads/0f0f0f0f-data.csv', 'unknown'),
        name: 'data.csv',
        mimeType: 'text/csv',
      },
    ],
  })
  expect(sentFiles('Just words [file saved to nowhere]')).toEqual({
    content: 'Just words [file saved to nowhere]',
    files: [],
  })
})
