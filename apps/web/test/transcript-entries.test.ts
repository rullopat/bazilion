import { expect, test } from 'vitest'
import { keepUnchanged, type RenderEntry } from '../src/components/chat/entries.ts'

const history = (): RenderEntry[] => [
  { type: 'user', content: 'Draft the notes', at: 1 },
  { type: 'tool', items: [{ kind: 'call', id: 'c1', name: 'read', body: '{"path":"a.md"}' }] },
  { type: 'assistant', content: 'Here they are.', at: 2 },
]

test('a history loaded again keeps the entries that came back unchanged, and the list itself when all did', () => {
  const before = history()
  const again = keepUnchanged(before, history())
  expect(again).toBe(before)

  const grown = [...history(), { type: 'assistant', content: 'And one more.', at: 3 } as const]
  const after = keepUnchanged(before, grown)
  expect(after).not.toBe(before)
  expect(after.slice(0, 3).every((entry, index) => entry === before[index])).toBe(true)
  expect(after[3]).toBe(grown[3])
})

test('an entry that changed anywhere inside is taken as it came', () => {
  const before = history()
  const changed = history()
  changed[1] = {
    type: 'tool',
    items: [{ kind: 'result', id: 'c1', name: 'read', body: 'the notes' }],
  }
  changed[2] = { type: 'assistant', content: 'Here they are.', at: 5 }
  const after = keepUnchanged(before, changed)
  expect(after[0]).toBe(before[0])
  expect(after[1]).toBe(changed[1])
  expect(after[2]).toBe(changed[2])
  // Fewer entries (an edit replaced the last turn): what is left is kept, the list is new.
  const shorter = keepUnchanged(before, history().slice(0, 2))
  expect(shorter).toHaveLength(2)
  expect(shorter[0]).toBe(before[0])
})
