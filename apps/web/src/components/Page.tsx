import type { HTMLAttributes, ReactNode } from 'react'
import { usePageTitle } from '../lib/page-title'
import { cn } from '../lib/utils'

export type PageSize = 'narrow' | 'default' | 'wide'

const PAGE_SIZE_CLASS: Record<PageSize, string> = {
  narrow: 'max-w-3xl',
  default: 'max-w-6xl',
  wide: 'max-w-[1500px]',
}

interface PageShellProps extends HTMLAttributes<HTMLDivElement> {
  size?: PageSize
}

export function PageShell({ size = 'default', className, ...props }: PageShellProps) {
  return (
    <div
      className={cn('mx-auto min-w-0 w-full space-y-3', PAGE_SIZE_CLASS[size], className)}
      {...props}
    />
  )
}

interface PageHeaderProps extends Omit<HTMLAttributes<HTMLElement>, 'title'> {
  eyebrow?: ReactNode
  title?: ReactNode
  description?: ReactNode
  actions?: ReactNode
  /**
   * The tabs of the page's family, on the line of the family's name (the eyebrow): the tab then
   * says which page this is.
   */
  tabs?: ReactNode
  /**
   * With tabs: one thing of a tab's page, opened, which no tab names. Its own name and
   * description stand under the tabs.
   */
  opened?: boolean
}

export function PageHeader({
  eyebrow,
  title,
  description,
  actions,
  tabs,
  opened = false,
  className,
  ...props
}: PageHeaderProps) {
  // The tab says which page this is, most specific first: "Models · Setup".
  usePageTitle(
    typeof title === 'string'
      ? [title, typeof eyebrow === 'string' ? eyebrow : null].filter(Boolean).join(' · ')
      : null,
  )
  if (tabs && !opened)
    return (
      <header className={cn('flex flex-wrap items-center gap-x-4 gap-y-2', className)} {...props}>
        <h1 className="m-0 font-display text-[1.7rem] leading-10 text-foreground">
          {eyebrow}
          <span className="sr-only">: {title}</span>
        </h1>
        <div className="order-last min-w-0 basis-full sm:order-none sm:flex-1 sm:basis-0">
          {tabs}
        </div>
        {actions && (
          <div className="ml-auto flex shrink-0 flex-wrap items-center gap-2">{actions}</div>
        )}
      </header>
    )
  const own = (
    <header
      className={cn('flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between', className)}
      {...props}
    >
      <div className="min-w-0">
        {eyebrow && !tabs && (
          <div className="mb-1 text-xs font-semibold uppercase tracking-[0.12em] text-primary">
            {eyebrow}
          </div>
        )}
        {title && (
          <h1 className="m-0 font-display text-[1.7rem] leading-tight text-foreground">{title}</h1>
        )}
        {description && (
          <div className="mt-1 max-w-3xl text-sm leading-6 text-muted-foreground">
            {description}
          </div>
        )}
      </div>
      {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
    </header>
  )
  if (!tabs) return own
  return (
    <>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <span className="font-display text-[1.7rem] leading-10 text-foreground">{eyebrow}</span>
        <div className="min-w-0 basis-full sm:flex-1 sm:basis-0">{tabs}</div>
      </div>
      {own}
    </>
  )
}

interface SectionCardProps extends Omit<HTMLAttributes<HTMLElement>, 'title'> {
  title?: ReactNode
  description?: ReactNode
  actions?: ReactNode
}

export function SectionCard({
  title,
  description,
  actions,
  children,
  className,
  ...props
}: SectionCardProps) {
  const hasHeader = title || description || actions

  return (
    <section
      className={cn(
        'min-w-0 rounded-lg border border-border bg-card px-4 py-3.5 text-card-foreground shadow-baziu-sm sm:px-5',
        className,
      )}
      {...props}
    >
      {hasHeader && (
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            {title && (
              <h2 className="m-0 font-body text-base font-semibold text-foreground">{title}</h2>
            )}
            {description && (
              <div className="mt-1 text-sm leading-6 text-muted-foreground">{description}</div>
            )}
          </div>
          {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
        </div>
      )}
      {children && <div className={cn(hasHeader && 'mt-3')}>{children}</div>}
    </section>
  )
}

export type StatusBadgeVariant = 'neutral' | 'info' | 'success' | 'warning' | 'danger'

const STATUS_BADGE_CLASS: Record<StatusBadgeVariant, string> = {
  neutral: 'border-border bg-muted text-muted-foreground',
  info: 'border-primary/20 bg-accent text-accent-foreground',
  success: 'border-success/25 bg-success/10 text-success',
  warning: 'border-warning/25 bg-warning/10 text-warning',
  danger: 'border-danger/25 bg-danger/10 text-danger',
}

interface StatusBadgeProps extends HTMLAttributes<HTMLSpanElement> {
  variant?: StatusBadgeVariant
}

export function StatusBadge({ variant = 'neutral', className, ...props }: StatusBadgeProps) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-semibold leading-5',
        STATUS_BADGE_CLASS[variant],
        className,
      )}
      {...props}
    />
  )
}

/** The one list layout: a row per item that stacks on narrow screens. */
export function ItemList({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <ul
      className={cn(
        'm-0 list-none divide-y divide-border overflow-hidden rounded-lg border border-border bg-card p-0',
        className,
      )}
    >
      {children}
    </ul>
  )
}

export function ItemRow({
  title,
  meta,
  actions,
  children,
  className,
}: {
  title: ReactNode
  /** Secondary facts, laid out on one wrapping line. */
  meta?: ReactNode
  actions?: ReactNode
  children?: ReactNode
  className?: string
}) {
  return (
    <li
      className={cn(
        'flex min-w-0 flex-col gap-3 px-4 py-2 sm:flex-row sm:items-center sm:justify-between',
        className,
      )}
    >
      <div className="min-w-0 flex-1">
        <div className="min-w-0 break-words font-medium text-foreground">{title}</div>
        {meta && (
          <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            {meta}
          </div>
        )}
        {children}
      </div>
      {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
    </li>
  )
}
