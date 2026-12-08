// Whether an element is in sight (BAZ-129): a PDF's page, a tile's face, drawn only while someone
// could see it. A grid of a hundred PDFs draws the few on screen.

import { useCallback, useEffect, useRef, useState } from 'react'

export interface InViewOptions {
  /** How far ahead of the scroll an element counts as in sight (CSS pixels or a percentage). */
  margin?: string
  /** Stay true once it has been in sight (a tile's face); otherwise follow the scroll. */
  keep?: boolean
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
        { rootMargin: margin },
      )
      observer.current.observe(element)
    },
    [done, keep, margin],
  )
  useEffect(() => () => observer.current?.disconnect(), [])
  return [ref, inView]
}
