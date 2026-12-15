import { expect, test } from 'vitest'
import { frontMatterFields, indexedNote } from '../../src/runtime/memory/front-matter.ts'

test('front matter gives its top-level fields that qmd can store', () => {
  const text = [
    '---',
    'status: open',
    'priority: 2',
    'done: false',
    'tags: [garden, tools]',
    'mixed: [1, two]',
    'empty: []',
    'nested: { a: 1 }',
    'nothing:',
    '---',
    'Body',
  ].join('\n')
  expect(frontMatterFields(text)).toEqual({
    status: 'open',
    priority: 2,
    done: false,
    tags: ['garden', 'tools'],
  })
})

test('the indexed note has the same lines, its front matter as qmd metadata', () => {
  const text = ['---', 'status: open', 'tags: [a, b]', '---', '', 'Body line'].join('\n')
  const indexed = indexedNote(text)
  expect(indexed.split('\n')).toHaveLength(text.split('\n').length)
  expect(indexed.split('\n').at(-1)).toBe('Body line')
  expect(indexed.split('\n')[1]).toMatch(
    /^qmd: \{"metadata":\{"status":"open","tags":\["a","b"\]\}\}/,
  )
})

test('a note without front matter, or with qmd fields of its own, is indexed as written', () => {
  expect(indexedNote('Just text\n--- not front matter')).toBe('Just text\n--- not front matter')
  const own = ['---', 'qmd:', '  metadata: { kind: x }', '---', 'Body'].join('\n')
  expect(indexedNote(own)).toBe(own)
  const unclosed = ['---', 'status: open', 'Body'].join('\n')
  expect(indexedNote(unclosed)).toBe(unclosed)
})
