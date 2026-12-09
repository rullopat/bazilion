// The Markdown editor's commands (BAZ-130) on the text alone: what the toolbar and the keys write.
// A text is written with `|` for the cursor, or `«` and `»` around the selection.

import { insertNewlineContinueMarkup, markdownLanguage } from '@codemirror/lang-markdown'
import { EditorSelection, EditorState, type StateCommand } from '@codemirror/state'
import { describe, expect, test } from 'vitest'
import {
  cycleHeading,
  headingsOf,
  indentListItem,
  insertLink,
  outdentListItem,
  toggleInline,
  toggleList,
  toggleQuote,
} from '../src/components/ui/markdown-editor/commands.ts'

function stateOf(marked: string): EditorState {
  const cursor = marked.indexOf('|')
  const from = marked.indexOf('«')
  const to = marked.indexOf('»')
  const selection =
    cursor >= 0
      ? EditorSelection.cursor(cursor)
      : from >= 0 && to > from
        ? EditorSelection.range(from, to - 1)
        : EditorSelection.cursor(0)
  const doc = cursor >= 0 ? marked.replace('|', '') : marked.replace('«', '').replace('»', '')
  return EditorState.create({
    doc,
    selection,
    extensions: markdownLanguage,
  })
}

function marked(state: EditorState): string {
  const { from, to, empty } = state.selection.main
  const text = state.doc.toString()
  if (empty) return `${text.slice(0, from)}|${text.slice(from)}`
  return `${text.slice(0, from)}«${text.slice(from, to)}»${text.slice(to)}`
}

/** What `command` makes of `text`, and whether it did anything. */
function run(command: StateCommand, text: string): string {
  let state = stateOf(text)
  command({
    state,
    dispatch: (transaction) => {
      state = transaction.state
    },
  })
  return marked(state)
}

describe('bold, italic and code', () => {
  test('mark the selected words, and leave them selected', () => {
    expect(run(toggleInline('bold'), 'a «few words» here')).toBe('a **«few words»** here')
    expect(run(toggleInline('italic'), 'a «few words» here')).toBe('a *«few words»* here')
    expect(run(toggleInline('code'), 'run «npm test» now')).toBe('run `«npm test»` now')
  })

  test('take the word at the cursor, or put the marks around it outside a word', () => {
    expect(run(toggleInline('bold'), 'one tw|o three')).toBe('one **tw|o** three')
    expect(run(toggleInline('bold'), 'one |')).toBe('one **|**')
  })

  test('keep spaces at the ends of a selection outside the marks', () => {
    expect(run(toggleInline('bold'), 'a« few words »here')).toBe('a **«few words»** here')
  })

  test('unmark words that are marked already', () => {
    expect(run(toggleInline('bold'), 'a **few wo|rds** here')).toBe('a few wo|rds here')
    expect(run(toggleInline('italic'), 'a *«few words»* here')).toBe('a «few words» here')
    expect(run(toggleInline('code'), 'run `npm| test` now')).toBe('run npm| test now')
  })

  test('mark each line of a selection over several, and fence code over several', () => {
    expect(run(toggleInline('bold'), '«one\n  two»')).toBe('«**one**\n  **two**»')
    expect(run(toggleInline('code'), '«a = 1\nb = 2»')).toBe('```\n«a = 1\nb = 2»\n```')
    expect(run(toggleInline('code'), '```\na |= 1\n```')).toBe('a |= 1')
  })

  test('take the marks off again over several lines, italic staying italic', () => {
    const bold = run(toggleInline('bold'), '«one\n  two»')
    expect(run(toggleInline('bold'), bold)).toBe('«one\n  two»')
    const italic = run(toggleInline('italic'), '«one\ntwo»')
    expect(italic).toBe('«*one*\n*two*»')
    expect(run(toggleInline('italic'), italic)).toBe('«one\ntwo»')
  })

  test('mark the words after a list, quote or heading mark, not the mark', () => {
    expect(run(toggleInline('bold'), '«- a\n- b»')).toBe('«- **a**\n- **b**»')
    expect(run(toggleInline('bold'), '«1. a\n2. b»')).toBe('«1. **a**\n2. **b**»')
    expect(run(toggleInline('bold'), '«# Title»')).toBe('# **«Title»**')
    expect(run(toggleInline('italic'), '«> said so»')).toBe('> *«said so»*')
    expect(run(toggleInline('bold'), '«- [ ] buy milk»')).toBe('- [ ] **«buy milk»**')
  })
})

describe('lists', () => {
  test('make lines a list, and plain again', () => {
    expect(run(toggleList('bullet'), '«one\ntwo»')).toBe('- «one\n- two»')
    expect(run(toggleList('bullet'), '- «one\n- two»')).toBe('«one\ntwo»')
    expect(run(toggleList('number'), '«one\n\ntwo»')).toBe('1. «one\n\n2. two»')
    expect(run(toggleList('task'), '- on|e')).toBe('- [ ] on|e')
    expect(run(toggleList('task'), '- [x] on|e')).toBe('on|e')
  })

  test('change one kind of list into another', () => {
    expect(run(toggleList('number'), '- «one\n- two»')).toBe('1. «one\n2. two»')
    expect(run(toggleList('bullet'), '1. «one\n2. two»')).toBe('- «one\n- two»')
  })

  test('keep items under the ones they were under, each level counting on its own', () => {
    expect(run(toggleList('number'), '«- a\n  - b\n  - c\n- d»')).toBe(
      '«1. a\n   1. b\n   2. c\n2. d»',
    )
    expect(run(toggleList('bullet'), '«1. a\n   1. b\n2. c»')).toBe('«- a\n  - b\n- c»')
    expect(run(toggleList('number'), '«- a\n  more of a\n- b»')).toBe('«1. a\n   more of a\n2. b»')
    expect(run(toggleList('task'), '«- [x] done\n- open»')).toBe('«- [x] done\n- [ ] open»')
  })

  test('count on from a numbered item just above', () => {
    expect(run(toggleList('number'), '1. one\n2. two\nthr|ee')).toBe('1. one\n2. two\n3. thr|ee')
  })

  test('put the cursor after the marker on an empty line', () => {
    expect(run(toggleList('bullet'), '|')).toBe('- |')
  })

  test('Enter goes on with a list', () => {
    expect(run(insertNewlineContinueMarkup, '- one|')).toBe('- one\n- |')
    expect(run(insertNewlineContinueMarkup, '1. one|')).toBe('1. one\n2. |')
    expect(run(insertNewlineContinueMarkup, '- [ ] one|')).toBe('- [ ] one\n- [ ] |')
  })

  test('Tab puts an item under the one above it, Shift-Tab back', () => {
    expect(run(indentListItem, '- one\n- tw|o')).toBe('- one\n  - tw|o')
    expect(run(indentListItem, '1. one\n2. tw|o')).toBe('1. one\n   1. tw|o')
    expect(run(outdentListItem, '- one\n  - tw|o')).toBe('- one\n- tw|o')
    expect(run(outdentListItem, '1. one\n   1. tw|o')).toBe('1. one\n2. tw|o')
  })

  test('Tab is the list’s in a list, and not elsewhere', () => {
    // The first item has nothing to go under: Tab does nothing there, and does not leave.
    expect(run(indentListItem, '- on|e')).toBe('- on|e')
    expect(indentListItem({ state: stateOf('- on|e'), dispatch: () => {} })).toBe(true)
    expect(indentListItem({ state: stateOf('a para|graph'), dispatch: () => {} })).toBe(false)
  })
})

describe('headings, quotes and links', () => {
  test('the heading button goes #, ##, ### and back to plain text', () => {
    expect(run(cycleHeading, 'Ti|tle')).toBe('# Ti|tle')
    expect(run(cycleHeading, '# Ti|tle')).toBe('## Ti|tle')
    expect(run(cycleHeading, '## Ti|tle')).toBe('### Ti|tle')
    expect(run(cycleHeading, '### Ti|tle')).toBe('Ti|tle')
  })

  test('the heading button goes round on a list item too, its checkbox kept', () => {
    expect(run(cycleHeading, '- fo|o')).toBe('- # fo|o')
    expect(run(cycleHeading, '- ### fo|o')).toBe('- fo|o')
    expect(run(cycleHeading, '- [ ] fo|o')).toBe('- [ ] # fo|o')
    expect(run(cycleHeading, '- [ ] # fo|o')).toBe('- [ ] ## fo|o')
  })

  test('quote lines and unquote them, a blank line inside included', () => {
    expect(run(toggleQuote, '«one\n\ntwo»')).toBe('> «one\n>\n> two»')
    expect(run(toggleQuote, '> «one\n>\n> two»')).toBe('«one\n\ntwo»')
  })

  test('a link takes the words, or the address, selected', () => {
    expect(run(insertLink, 'see «the docs» now')).toBe('see [the docs](|) now')
    expect(run(insertLink, 'see «https://example.com» now')).toBe(
      'see [|](https://example.com) now',
    )
    expect(run(insertLink, 'see |')).toBe('see [|]()')
  })

  test('the outline lists every heading, in a quote or under a line too', () => {
    const state = stateOf('# One\n\ntext\n\n## Two ##\n\n> ### Three\n\nFour\n----\n')
    expect(headingsOf(state).map(({ level, text }) => `${level} ${text}`)).toEqual([
      '1 One',
      '2 Two',
      '3 Three',
      '2 Four',
    ])
  })

  test('the outline leaves out front matter, which Markdown reads as a heading', () => {
    const state = stateOf('---\nname: style\ndescription: How we write\n---\n\n# Style\n')
    expect(headingsOf(state).map(({ text }) => text)).toEqual(['Style'])
  })
})

describe('the text as written', () => {
  test('a command changes the lines it is for, and no other', () => {
    const before = '---\nname: x\n---\n\n*  odd   marker\n\ttab\n\\*escaped\\*\n\n1) paren\n'
    const lines = before.split('\n')
    const at = before.indexOf('tab')
    const after = run(toggleList('bullet'), `${before.slice(0, at)}|${before.slice(at)}`)
    expect(after.replace('|', '').split('\n')).toEqual(
      lines.map((line) => (line === '\ttab' ? '\t- tab' : line)),
    )
  })
})
