import { expect, test } from 'vitest'
import { excerptText, noteFields } from '../../src/runtime/memory/front-matter.ts'

test('front matter gives its top-level fields that a search can filter by', () => {
  const text = [
    '---',
    'status: open',
    'priority: 2',
    'done: false',
    'tags: [garden, tools]',
    'mixed: [1, two]',
    'empty: []',
    'nested: { a: 1 }',
    'steps: [{ a: 1 }]',
    'nothing:',
    '---',
    'Body',
  ].join('\n')
  expect(noteFields(text)).toEqual({
    status: 'open',
    priority: 2,
    done: false,
    tags: ['garden', 'tools'],
    mixed: [1, 'two'],
  })
})

test('a note without front matter, with one that never closes or that is no mapping, has no fields', () => {
  expect(noteFields('Just text\n--- not front matter')).toEqual({})
  expect(noteFields(['---', 'status: open', 'Body'].join('\n'))).toEqual({})
  expect(noteFields(['---', '- a list', '- of things', '---', 'Body'].join('\n'))).toEqual({})
  expect(noteFields(['---', 'status: [open', '---', 'Body'].join('\n'))).toEqual({})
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
