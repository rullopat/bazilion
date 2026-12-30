import { expect, test } from 'vitest'
import { shownWords, wordSearch, wordsText } from '../../src/runtime/memory/words.ts'

test('a query is asked of the full-text index as every word, then as some of them', () => {
  expect(wordSearch('launch date')).toEqual({
    every: '("launch"* AND "date"*)',
    some: '("launch"* OR "date"*)',
    each: ['"launch"*', '"date"*'],
  })
  // One word has no "some of them".
  expect(wordSearch('Launch')).toEqual({ every: '("launch"*)', each: ['"launch"*'] })
})

test('a phrase, and a word with a separator in it, are found as their parts in that order', () => {
  expect(wordSearch('"release date" go-live 2026.4.10').each).toEqual([
    '"release date"',
    '"go live"',
    '"2026 4 10"',
  ])
  // Marks that are no part of a word ask for nothing, and an apostrophe stays in its word.
  expect(wordSearch('what?! (really)').each).toEqual(['"what"*', '"really"*'])
  expect(wordSearch("don't").each).toEqual(['"don\'t"*'])
  expect(wordSearch('"" - ?')).toEqual({ each: [] })
})

test('what a query leaves out is taken from both lists, and from what a model is asked', () => {
  expect(wordSearch('ship plan -draft -"old plan"')).toEqual({
    every: '("ship"* AND "plan"*) NOT "draft"* NOT "old plan"',
    some: '("ship"* OR "plan"*) NOT "draft"* NOT "old plan"',
    without: '("draft"* OR "old plan")',
    asked: 'ship plan',
    each: ['"ship"*', '"plan"*'],
  })
  // Exclusions alone find nothing: there is nothing to take them from.
  expect(wordSearch('-draft')).toEqual({ without: '("draft"*)', asked: '', each: [] })
})

test('Chinese, Japanese and Korean text is indexed and asked a character at a time', () => {
  expect(wordsText('Tokyo 東京 trip')).toBe('Tokyo  東 京  trip')
  expect(wordSearch('東京 trip').each).toEqual(['"東 京"', '"trip"*'])
  // The long-vowel mark is of no script of its own: it is a word of its own in both.
  expect(wordsText('タワー')).toBe(' タ ワ ー')
  expect(wordSearch('タワー').each).toEqual(['"タ ワ ー"'])
})

test('the words a hit is placed by are the query as it would stand in a note', () => {
  expect(shownWords('Where is WN-5503? "Night Train" -bus where')).toEqual([
    'where',
    'is',
    'wn-5503',
    'night train',
  ])
  expect(shownWords('-only -"left out"')).toEqual([])
})
