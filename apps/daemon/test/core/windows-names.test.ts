import { expect, test } from 'vitest'
import { windowsNameProblem } from '../../src/core/windows-names.ts'

test('Windows refuses its device names, its own characters and a trailing dot or space', () => {
  for (const name of ['con', 'NUL', 'nul.md', 'com1', 'lpt9.txt', 'aux']) {
    expect(windowsNameProblem(name, true), name).toMatch(/for a device/)
  }
  for (const name of ['a:b.md', 'what?.md', 'x|y', 'say "hi".md', 'a*b']) {
    expect(windowsNameProblem(name, true), name).toMatch(/keeps the characters/)
  }
  for (const name of ['notes.', 'notes ']) {
    expect(windowsNameProblem(name, true), name).toMatch(/drops a dot or a space/)
  }
  for (const name of ['console.md', 'connect', 'nullable', 'com10', 'recipes', 'pancakes.md']) {
    expect(windowsNameProblem(name, true), name).toBeNull()
  }
})

test('on Linux and macOS every such name is a name like any other', () => {
  for (const name of ['con', 'a:b.md', 'notes.']) expect(windowsNameProblem(name, false)).toBeNull()
})
