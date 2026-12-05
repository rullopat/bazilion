// What a page loads again (after a change elsewhere, a navigation, a reload of the loader) mostly
// comes back the same. Kept as the objects it was, a list's rows that did not change are not drawn
// again: their props are the same objects as before.

import { useMemo, useRef } from 'react'

/** Whether `b` came back as `a` was: the same object, or the same content. */
export const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b)

/** `items` with each one that came back the same (by `key`) kept as it was, and the list too. */
export function useKeptList<T>(items: readonly T[], key: (item: T) => string): T[] {
  const last = useRef<{ list: T[]; byKey: Map<string, T> }>({ list: [], byKey: new Map() })
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` reads the items' own id.
  return useMemo(() => {
    const before = last.current
    let changed = items.length !== before.list.length
    const list = items.map((item, index) => {
      const was = before.byKey.get(key(item))
      const kept = was !== undefined && same(was, item) ? was : item
      if (kept !== before.list[index]) changed = true
      return kept
    })
    const result = changed ? list : before.list
    last.current = { list: result, byKey: new Map(result.map((item) => [key(item), item])) }
    return result
  }, [items])
}

/** `value`, kept as it was while it comes back the same. */
export function useKept<T>(value: T): T {
  const last = useRef(value)
  return useMemo(() => {
    if (!same(last.current, value)) last.current = value
    return last.current
  }, [value])
}
