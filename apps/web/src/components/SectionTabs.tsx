import { Link, useRouterState } from '@tanstack/react-router'
import { type ReactNode, useEffect, useRef } from 'react'
import { revealInStrip } from '../lib/utils'

/**
 * Sub-navigation of a page family: links under `base`, each `[suffix, label]`. A tab is current
 * on its own path and below it; the empty suffix is current on `base` only. The router marks the
 * current tab (`aria-current="page"`, active props), whatever the search string.
 */
export function SectionTabs({
  label,
  base,
  tabs,
  marked,
  children,
}: {
  label: string
  base: string
  tabs: readonly (readonly [suffix: string, label: string])[]
  /** A tab with something on it that needs the operator, by its suffix, and what that is. */
  marked?: { suffix: string; what: string } | null
  children?: ReactNode
}) {
  const pathname = useRouterState({ select: (state) => state.location.pathname })
  const strip = useRef<HTMLElement | null>(null)
  // biome-ignore lint/correctness/useExhaustiveDependencies: again when another tab is chosen.
  useEffect(() => revealInStrip(strip.current, '[aria-current="page"]'), [pathname])
  return (
    <nav
      ref={strip}
      aria-label={label}
      className="flex w-fit max-w-full gap-0.5 overflow-x-auto scrollbar-none rounded-full border border-border bg-muted/50 p-1"
    >
      {tabs.map(([suffix, text]) => {
        const href = `${base}${suffix}`
        return (
          <Link
            key={href}
            to={href}
            activeOptions={{ exact: !suffix, includeSearch: false }}
            className="inline-flex items-center whitespace-nowrap rounded-full border px-2 py-1 text-xs font-semibold transition-colors sm:px-3 sm:text-sm [@media(hover:none)]:py-1.5"
            activeProps={{ className: 'border-border bg-card text-foreground shadow-baziu-sm' }}
            inactiveProps={{
              className:
                'border-transparent text-muted-foreground hover:bg-card/70 hover:text-foreground',
            }}
          >
            {text}
            {marked?.suffix === suffix && (
              <>
                <span aria-hidden="true" className="ml-1.5 size-2 rounded-full bg-warning" />
                <span className="sr-only">, {marked.what}</span>
              </>
            )}
          </Link>
        )
      })}
      {children}
    </nav>
  )
}

/** The Manage pages: suffixes of the root, each current on its own path and below. */
export const MANAGE_TABS = [
  ['/agents', 'Agents'],
  ['/teams', 'Teams'],
  ['/templates/agents', 'Agent templates'],
  ['/templates/teams', 'Team templates'],
  ['/skills', 'Skills'],
  ['/usage', 'Usage'],
] as const

export const CONFIG_TABS = [
  ['', 'What Agents can do'],
  ['/accounts', 'Accounts and apps'],
  ['/you', 'You and your devices'],
  ['/system', 'System'],
] as const
