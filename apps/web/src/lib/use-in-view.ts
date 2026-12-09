// Whether an element is in sight (BAZ-129): a PDF's page, a tile's face, drawn only while someone
// could see it. A grid of a hundred PDFs draws the few on screen.

import { useCallback, useEffect, useRef, useState } from 'react'

export interface InViewOptions {
  /**
   * How far ahead of the scroll an element counts as in sight (CSS pixels, or a percentage of the
   * box that scrolls).
   */
  margin?: string
  /** Stay true once it has been in sight (a tile's face); otherwise follow the scroll. */
  keep?: boolean
}

/**
 * The nearest box that scrolls the element, which sight is measured in: a margin widens only the
 * box it is measured in, and a page's or a tile's box is rarely the window. Null for the window.
 */
function scrollerOf(element: Element): Element | null {
  for (let at = element.parentElement; at; at = at.parentElement) {
    if (at === document.body || at === document.documentElement) return null
    const style = getComputedStyle(at)
    if (/auto|scroll|overlay/.test(`${style.overflowY} ${style.overflowX}`)) return at
  }
  return null
}

/** A ref for the element, and whether it is in sight (or has been, with `keep`). */
export function useInView<T extends Element>({
  margin = '25%',
  keep = true,
}: InViewOptions = {}): [(element: T | null) => void, boolean] {
  const [inView, setInView] = useState(false)
  const observer = useRef<IntersectionObserver | null>(null)
  const done = keep && inView
  const ref = useCallback(
    (element: T | null) => {
      observer.current?.disconnect()
      observer.current = null
      if (!element || done) return
      if (typeof IntersectionObserver === 'undefined') {
        setInView(true)
        return
      }
      observer.current = new IntersectionObserver(
        (entries) => {
          const seen = entries.some((entry) => entry.isIntersecting)
          setInView(seen)
          if (seen && keep) {
            observer.current?.disconnect()
            observer.current = null
          }
        },
        { root: scrollerOf(element), rootMargin: margin },
      )
      observer.current.observe(element)
    },
    [done, keep, margin],
  )
  useEffect(() => () => observer.current?.disconnect(), [])
  return [ref, inView]
}
