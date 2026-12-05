// A link to a place in the workspace, for rows of long lists: the list of Agents, files, a Team's
// day, the conversations of an Agent. The router's own Link listens to the address and draws
// itself again at every navigation, and preloads the place it points to when pointed at (a whole
// conversation, for an Agent). This one does neither: it is drawn again only when what it shows
// changes, and it carries over from the address at the moment of the click what a row should not
// have to know (the side panel that is open, say).

import { useRouter } from '@tanstack/react-router'
import { type AnchorHTMLAttributes, type MouseEvent, memo, type Ref, useMemo } from 'react'
import type { WorkspaceSearch } from '../../lib/workspace'

type Props = Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href'> & {
  /** Where it goes. */
  search: WorkspaceSearch
  /** What it takes from the address when clicked, where the address has it. */
  keep?: readonly (keyof WorkspaceSearch)[]
  /**
   * Over the address as it is when clicked: `search` says only what changes (open a file, a
   * tab), and the link need not be drawn again each time the rest of the address moves.
   */
  merge?: boolean
  ref?: Ref<HTMLAnchorElement>
}

function Anchor({
  search,
  keep,
  merge = false,
  onClick,
  onFocus,
  onPointerEnter,
  ref,
  ...props
}: Props) {
  const router = useRouter()
  const key = JSON.stringify(search)
  const place = (): WorkspaceSearch =>
    merge ? { ...(router.state.location.search as WorkspaceSearch), ...search } : search
  const at = (): string => router.buildLocation({ to: '/', search: place() }).href
  // biome-ignore lint/correctness/useExhaustiveDependencies: the place is read through its key.
  const href = useMemo(at, [router, key, merge])
  // A link over the address shows where it goes now when it is pointed at or reached by keyboard.
  const fresh = (event: { currentTarget: HTMLAnchorElement }) => {
    if (merge) event.currentTarget.href = at()
  }
  const follow = (event: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event)
    // Another tab, a window or a download: the browser's own.
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey ||
      (props.target && props.target !== '_self')
    )
      return
    event.preventDefault()
    const now = router.state.location.search as WorkspaceSearch
    const carried: Partial<WorkspaceSearch> = {}
    for (const name of keep ?? []) {
      if (now[name] !== undefined && search[name] === undefined)
        Object.assign(carried, { [name]: now[name] })
    }
    void router.navigate({ to: '/', search: { ...place(), ...carried } })
  }
  return (
    <a
      ref={ref}
      href={href}
      onClick={follow}
      onPointerEnter={(event) => {
        fresh(event)
        onPointerEnter?.(event)
      }}
      onFocus={(event) => {
        fresh(event)
        onFocus?.(event)
      }}
      {...props}
    />
  )
}

function sameProps(before: Props, after: Props): boolean {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)])
  for (const name of keys) {
    const a = before[name as keyof Props]
    const b = after[name as keyof Props]
    if (a === b) continue
    if (name === 'search' && JSON.stringify(a) === JSON.stringify(b)) continue
    if (name === 'keep' && String(a) === String(b)) continue
    return false
  }
  return true
}

export const WorkspaceLink = memo(Anchor, sameProps)
