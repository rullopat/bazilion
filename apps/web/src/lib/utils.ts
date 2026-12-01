import { type ClassValue, clsx } from 'clsx'
import { twMerge } from 'tailwind-merge'

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

/**
 * Scroll a strip of tabs sideways so its selected tab (`selector`) is in view, as on a phone
 * where the strip is wider than the screen. Only the strip moves, never the page.
 */
export function revealInStrip(strip: HTMLElement | null, selector: string): void {
  const item = strip?.querySelector<HTMLElement>(selector)
  if (!strip || !item) return
  const box = strip.getBoundingClientRect()
  const tab = item.getBoundingClientRect()
  if (tab.left < box.left) strip.scrollLeft -= box.left - tab.left + 8
  else if (tab.right > box.right) strip.scrollLeft += tab.right - box.right + 8
}

/**
 * `work`, one run after another: a run asked for while another is on its way starts when that
 * one has ended, and ends with what it then finds. For a look at something that changes while
 * it is looked at (a list read from the daemon): the look that follows the change is never
 * answered by one from before it. A run that fails does not stop the ones after it.
 */
export function oneAfterAnother(work: () => Promise<void>): () => Promise<void> {
  let last: Promise<void> = Promise.resolve()
  return () => {
    last = last.catch(() => {}).then(work)
    return last
  }
}
