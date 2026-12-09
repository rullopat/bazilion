// BAZ-129: files shown as what they are. What a face and the viewer put on the page before the
// browser draws anything; drawing (pictures, players, PDF pages, Markdown links) is walked in a
// browser by the e2e suite.
import type { ProviderMessage } from '@bazilion/api-types'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test } from 'vitest'
import { projectMessages } from '../src/components/chat/entries.ts'
import { FileFace } from '../src/components/files/FileFace.tsx'
import { FileView } from '../src/components/files/FileView.tsx'
import {
  agentFile,
  formatBytes,
  kindLabel,
  savedFile,
  textReader,
  type ViewedFile,
} from '../src/components/files/viewed-file.ts'
import { parseWorkspaceSearch, withoutAgent } from '../src/lib/workspace.ts'

const result = (name: string, mimeType: string, byteLength = 2048) =>
  savedFile({ id: `id-${name}`, name, mimeType, byteLength })

test('a saved file and an Agent’s file are each read from their own address, in parts', () => {
  expect(result('q3.pdf', 'application/pdf')).toEqual({
    key: 'result:id-q3.pdf',
    name: 'q3.pdf',
    mimeType: 'application/pdf',
    byteLength: 2048,
    url: '/api/results/id-q3.pdf/file',
    download: '/api/results/id-q3.pdf/download',
  })
  expect(
    agentFile('agent 1', {
      path: '/inputs/1a2b3c4d-brief&notes.md',
      name: 'brief.md',
      mimeType: 'text/markdown',
    }),
  ).toEqual({
    key: 'agent:agent 1:/inputs/1a2b3c4d-brief&notes.md',
    name: 'brief.md',
    mimeType: 'text/markdown',
    url: '/api/agents/agent%201/files/content?path=%2Finputs%2F1a2b3c4d-brief%26notes.md',
    download: '/api/agents/agent%201/files/download?path=%2Finputs%2F1a2b3c4d-brief%26notes.md',
  })
})

test('a file is named by its kind and its size, whatever size it is', () => {
  expect(kindLabel('image/svg+xml', 'logo.svg')).toBe('SVG image')
  expect(kindLabel('application/octet-stream', 'notes.md')).toBe('Markdown')
  // A sound sent untyped is named by its name, not by the type that says nothing.
  expect(kindLabel('application/octet-stream', 'memo.m4a')).toBe('MP4 audio')
  expect(kindLabel('application/pdf', 'q3.pdf')).toBe('PDF')
  expect(kindLabel('video/x-matroska', 'talk.mkv')).toBe('Video')
  expect(kindLabel('application/zip', 'all.zip')).toBe('ZIP')
  expect(formatBytes(0)).toBe('0 B')
  expect(formatBytes(4.2 * 1024 ** 3)).toBe('4.2 GB')
})

test('a text read in parts keeps a character split between two parts', () => {
  const bytes = new TextEncoder().encode('caffè latte')
  const reader = textReader()
  // "è" is two bytes: the first part ends between them.
  expect(reader.add(bytes.subarray(0, 5), false)).toBe('caff')
  expect(reader.add(bytes.subarray(5), true)).toBe('caffè latte')
})

test('a face shows the kind until the tile is in sight, and asks for nothing before', () => {
  for (const file of [
    result('q3.pdf', 'application/pdf'),
    result('notes.md', 'text/markdown'),
    result('clip.mp4', 'video/mp4'),
    result('logo.svg', 'image/svg+xml'),
  ]) {
    const html = renderToStaticMarkup(createElement(FileFace, { file }))
    expect(html).toContain('aria-hidden="true"')
    expect(html).toContain(kindLabel(file.mimeType, file.name))
    expect(html).not.toContain(file.url)
  }
})

const view = (file: ViewedFile, fill = false) =>
  renderToStaticMarkup(createElement(FileView, { file, fill }))

test('the viewer draws a picture, an SVG too, as an image, which runs nothing', () => {
  const svg = view(result('logo.svg', 'image/svg+xml'), true)
  expect(svg).toContain('<img src="/api/results/id-logo.svg/file" alt="logo.svg"')
  // Over the page it fills the window and zooms (BAZ-139); in a pane it has the pane's height.
  expect(svg).toContain('aria-label="Zoom in"')
  expect(svg).toContain('aria-label="100%, fit the window"')
  const pane = view(result('shot.png', 'image/png'))
  expect(pane).toContain('max-h-[60vh]')
  expect(pane).not.toContain('Zoom in')
})

test('the viewer reads a text, a Markdown file and a PDF in parts, and offers anything else', () => {
  // Markdown says how it is shown: its preview first, its source the other choice.
  const notes = view(result('notes.md', 'text/markdown'))
  expect(notes).toContain('aria-label="Show as"')
  expect(notes).toMatch(/aria-pressed="true"[^>]*>Preview<\/button>/)
  expect(notes).toMatch(/aria-pressed="false"[^>]*>Source<\/button>/)
  expect(notes).toContain('Loading notes.md…')
  expect(view(result('build.py', 'application/octet-stream'))).not.toContain('Source')
  // Text zooms over the page, and not in a pane.
  expect(view(result('build.py', 'text/plain'), true)).toContain('aria-label="Zoom in"')
  expect(notes).not.toContain('Zoom in')
  const pdf = view(result('q3.pdf', 'application/pdf'))
  expect(pdf).toContain('Previous page')
  expect(pdf).toContain('aria-label="Zoom in"')
  const other = view(result('all.zip', 'application/zip', 3 * 1024 * 1024))
  expect(other).toContain('ZIP · 3.0 MB')
  expect(other).toContain('href="/api/results/id-all.zip/download" download="all.zip"')
  // A player tries every video: a format it cannot play says so once it has tried.
  expect(view(result('talk.mkv', 'video/x-matroska'))).toContain('<video')
})

test('the history gives sent files their place and a reply the paths of the files it names', () => {
  const messages: ProviderMessage[] = [
    {
      role: 'user',
      content: 'Summarise this.',
      files: [
        {
          path: '/inputs/1a2b3c4d-brief.pdf',
          note: '[file saved to /inputs/1a2b3c4d-brief.pdf (application/pdf, 8 B) — open it with your tools]',
          name: 'brief.pdf',
          mimeType: 'application/pdf',
          byteLength: 8,
        },
      ],
    },
    {
      role: 'assistant',
      content: 'Done: `out/q3.csv`.',
      named: [{ path: 'out/q3.csv', name: 'q3.csv', mimeType: 'text/csv', byteLength: 7 }],
    },
  ]
  expect(projectMessages(messages)).toEqual([
    {
      type: 'user',
      content: 'Summarise this.',
      files: [
        {
          path: '/inputs/1a2b3c4d-brief.pdf',
          note: '[file saved to /inputs/1a2b3c4d-brief.pdf (application/pdf, 8 B) — open it with your tools]',
          name: 'brief.pdf',
          mimeType: 'application/pdf',
          byteLength: 8,
        },
      ],
    },
    { type: 'assistant', content: 'Done: `out/q3.csv`.', named: ['out/q3.csv'] },
  ])
})

test('the viewer’s place in the address is the path, and it goes with its Agent', () => {
  expect(parseWorkspaceSearch({ agent: 'a', path: 'out/q3.csv' })).toMatchObject({
    agent: 'a',
    path: 'out/q3.csv',
  })
  expect(parseWorkspaceSearch({ path: '' }).path).toBeUndefined()
  expect(withoutAgent({ agent: 'a', path: 'out/q3.csv', view: 'files' })).toEqual({
    view: 'files',
    panel: undefined,
    section: undefined,
  })
})
