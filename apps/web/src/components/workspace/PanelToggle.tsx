// The switch for the side panel, at the top right of what the middle column shows: above a
// conversation and on a Team's page. It is the only control with this icon, and it does one
// thing: show the panel, or hide it.

import { Link } from '@tanstack/react-router'
import { PanelRight } from 'lucide-react'
import type { PanelTab } from '../../lib/workspace'
import { useWorkspace } from './context'

export function PanelToggle({
  panel,
  lastPanel,
  className = '',
}: {
  /** The side panel's tab, or `none` when it is not on screen (a narrow window hides one). */
  panel: PanelTab | 'none'
  /** The tab the panel reopens on. */
  lastPanel: PanelTab
  className?: string
}) {
  const { to, agent } = useWorkspace()
  // The Agent tab is there only while an Agent is open: without one, the panel opens on its Team.
  const reopen = lastPanel === 'agent' && !agent ? 'team' : lastPanel
  const label = panel === 'none' ? 'Show the side panel' : 'Hide the side panel'
  return (
    <Link
      to="/"
      search={to({ panel: panel === 'none' ? reopen : 'none', section: undefined })}
      // A link, so no "pressed" state: its name says what it does next.
      aria-label={label}
      title={label}
      className={`flex size-8 shrink-0 items-center justify-center rounded-[10px] border ${
        panel === 'none'
          ? 'border-border bg-card text-mocha hover:text-sapphire'
          : 'border-primary/25 bg-accent text-accent-foreground'
      } ${className}`}
    >
      <PanelRight className="size-4" aria-hidden="true" />
    </Link>
  )
}
