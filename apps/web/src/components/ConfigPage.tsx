import { Link } from '@tanstack/react-router'
import { ChevronLeft } from 'lucide-react'
import { type ReactNode, useEffect, useRef } from 'react'
import { useAttentionCount } from '../lib/attention-count'
import type { Tone } from '../lib/model-facts'
import { usePageTitle } from '../lib/page-title'
import { PageHeader, PageShell } from './Page'
import { CONFIG_TABS, SectionTabs } from './SectionTabs'
import { Chip } from './ui/parts'

/** A page of Setup: what there is, one line each. */
export function ConfigPage({
  title,
  description,
  children,
  actions,
}: {
  title: string
  description: ReactNode
  children: ReactNode
  actions?: ReactNode
}) {
  return (
    <PageShell>
      <PageHeader eyebrow="Setup" title={title} description={description} actions={actions} />
      <Tabs />
      <div className="space-y-6">{children}</div>
    </PageShell>
  )
}

/** One thing of a Setup page, opened: everything about it, and the way back to the page. */
export function ConfigDetail({
  back,
  title,
  description,
  status,
  children,
}: {
  /** The page it is on. */
  back: { to: '/config' | '/config/accounts' | '/config/you' | '/config/system'; label: string }
  title: string
  /** Left out where the page is one card, which says it. */
  description?: ReactNode
  status?: { label: string; tone: Tone } | null
  children: ReactNode
}) {
  usePageTitle(`${title} · Setup`)
  // Opened from a line further down, the thing's name is where reading goes on.
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => heading.current?.focus({ preventScroll: true }), [])
  return (
    <PageShell>
      <header className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <Link
            to={back.to}
            search={{}}
            className="mb-1 inline-flex min-h-8 items-center gap-1 text-sm font-semibold text-primary"
          >
            <ChevronLeft className="size-4" aria-hidden="true" />
            {back.label}
          </Link>
          <h1
            ref={heading}
            tabIndex={-1}
            className="m-0 break-words font-display text-3xl leading-tight text-foreground sm:text-[2.1rem]"
          >
            {title}
          </h1>
          {description && (
            <div className="mt-2 max-w-3xl text-sm leading-6 text-muted-foreground">
              {description}
            </div>
          )}
        </div>
        {status && (
          <div className="shrink-0 sm:pt-9">
            <Chip tone={status.tone}>{status.label}</Chip>
          </div>
        )}
      </header>
      <Tabs />
      <div className="space-y-6">{children}</div>
    </PageShell>
  )
}

function Tabs() {
  const { appsSignedOut } = useAttentionCount()
  return (
    <SectionTabs
      label="Setup sections"
      base="/config"
      tabs={CONFIG_TABS}
      marked={
        appsSignedOut > 0
          ? {
              suffix: '/accounts',
              what:
                appsSignedOut === 1
                  ? 'an app is signed out'
                  : `${appsSignedOut} apps are signed out`,
            }
          : null
      }
    />
  )
}
