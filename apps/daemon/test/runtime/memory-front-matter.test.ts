import { expect, test } from 'vitest'
import {
  excerptText,
  frontMatterFields,
  indexedNote,
} from '../../src/runtime/memory/front-matter.ts'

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

test("an excerpt is cut from the note's text under its front matter, or from its fields alone", () => {
  const note = ['---', 'status: open', '---', '', 'Mend the fence.', 'Paint it after.'].join('\n')
  expect(excerptText(note)).toEqual({ text: 'Mend the fence.\nPaint it after.', from: 4 })
  const fields = ['---', 'status: open', 'tags: [gate]', '---', ''].join('\n')
  expect(excerptText(fields)).toEqual({ text: 'status: open\ntags: [gate]', from: 1 })
  // Without front matter, or with one that never closes, the note is all text.
  expect(excerptText('Just text\n---\nmore')).toEqual({ text: 'Just text\n---\nmore', from: 0 })
  const unclosed = ['---', 'status: open', 'Body'].join('\n')
  expect(excerptText(unclosed)).toEqual({ text: unclosed, from: 0 })
})
