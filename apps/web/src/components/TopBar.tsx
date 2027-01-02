// The bar above every page: home, "Jump to", and three places: Attention (what needs you, with a
// live count), Manage (Agents, Teams, templates, skills) and Setup (models, tools, connections).
// A newer release of Bazilion is said before them, with the way to it (Setup → System).
// Theme and Log out are in the session menu at the end. Agents and Teams themselves are reached
// through the workspace's list, not from here.

import { Link, useRouterState } from '@tanstack/react-router'
import {
  ArrowUpCircle,
  Bell,
  BellOff,
  BellRing,
  Check,
  LayoutGrid,
  LogOut,
  Monitor,
  Moon,
  Search,
  Settings2,
  Sun,
  UserRound,
} from 'lucide-react'
import { DropdownMenu as DropdownMenuPrimitive } from 'radix-ui'
import { useEffect, useState } from 'react'
import { api, errorMessage } from '../lib/api'
import { useAttentionCount } from '../lib/attention-count'
import {
  type NotificationsState,
  turnNotificationsOff,
  turnNotificationsOn,
  useNotificationsReach,
  useNotificationsState,
} from '../lib/device-notifications'
import { isTyping } from '../lib/shortcuts'
import { setThemeMode, THEME_MODES, type ThemeMode, useThemeMode } from '../lib/theme'
import { useUpdateStatus } from '../lib/update'
import { BaziuLogo } from './BaziuLogo'
import { JumpPalette } from './JumpPalette'
import { useMenuFocus } from './menu-focus'
import { ShortcutsDialog } from './ShortcutsDialog'

/** The pages each place covers, for marking it as the current one. */
const MANAGE_PATHS = ['/agents', '/teams', '/templates', '/skills', '/usage']
const SETUP_PATHS = ['/config']

const under = (pathname: string, roots: readonly string[]) =>
  roots.some((root) => pathname === root || pathname.startsWith(`${root}/`))

const THEME_LABELS: Record<ThemeMode, { label: string; icon: typeof Sun }> = {
  system: { label: 'Same as this computer', icon: Monitor },
  light: { label: 'Light', icon: Sun },
  dark: { label: 'Dark', icon: Moon },
}

/**
 * `settled`: first run is over, so the daemon answers more than the Setup pages need. `line`: the
 * line under the bar, which the workspace leaves out: its frame's edge is the line there.
 */
export function TopBar({ settled, line = true }: { settled: boolean; line?: boolean }) {
  const pathname = useRouterState({ select: (state) => state.location.pathname })
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  // The shortcut is written as this machine's keyboard has it; known once the page runs.
  const [mac, setMac] = useState(false)
  useEffect(() => setMac(/Mac|iPhone|iPad/.test(navigator.userAgent)), [])
  const setupOnly = pathname === '/welcome'
  const { open: openAttention } = useAttentionCount()
  // A newer release, while Bazilion looks for them and none is being installed.
  const update = useUpdateStatus()
  const newer = update?.available && update.checks && update.phase === 'idle' ? update.latest : null

  // ⌘K on macOS, Ctrl+K elsewhere; ? lists the shortcuts.
  useEffect(() => {
    if (setupOnly) return
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        // In a Markdown editor ⌘K makes a link, and the editor has taken the key.
        if (event.defaultPrevented) return
        event.preventDefault()
        // Not on top of another dialog: it keeps the focus until it is closed. One still fading
        // out after Escape (data-state="closed") is closed already.
        const other = Array.from(
          document.querySelectorAll(
            '[role="dialog"]:not([data-state="closed"]), [role="alertdialog"]:not([data-state="closed"])',
          ),
        ).some((dialog) => !dialog.hasAttribute('data-jump-palette'))
        if (!other) setPaletteOpen((open) => !open)
      } else if (
        !event.defaultPrevented &&
        event.key === '?' &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        !isTyping(event.target) &&
        !document.querySelector('[role="dialog"]')
      ) {
        event.preventDefault()
        setShortcutsOpen(true)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [setupOnly])

  const attentionActive = under(pathname, ['/attention'])

  return (
    <nav
      aria-label="Primary navigation"
      className={`relative mx-auto flex w-full max-w-[1800px] shrink-0 flex-wrap items-center gap-x-3 gap-y-2 py-1.5 ${line ? 'border-b border-frost' : ''}`}
    >
      <Link
        to="/"
        aria-label="Bazilion home"
        className="group flex min-w-0 items-center gap-2 rounded-md text-charcoal transition-opacity hover:text-charcoal hover:opacity-80"
      >
        <BaziuLogo className="h-8 w-8 shrink-0 transition-transform duration-300 group-hover:rotate-[-8deg] group-hover:scale-[1.08]" />
        <span className="truncate font-display text-[1.35rem] tracking-[-0.02em]">bazilion</span>
      </Link>

      {!setupOnly && (
        <button
          type="button"
          onClick={() => setPaletteOpen(true)}
          aria-describedby="jump-to-description"
          aria-keyshortcuts={mac ? 'Meta+K' : 'Control+K'}
          className="unstyled order-last flex h-9 min-w-0 basis-full items-center gap-2 rounded-md border border-border bg-muted px-2.5 text-left text-sm text-mocha transition-colors hover:border-sapphire-light sm:order-none sm:ml-3 sm:max-w-sm sm:flex-1 sm:basis-60"
        >
          <Search className="size-4 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate">Jump to or do anything</span>
          <span id="jump-to-description" className="sr-only">
            An Agent, a Team, a page, words from a conversation, or an action
          </span>
          {/* The shortcut is in aria-keyshortcuts; read out here it would break the name. */}
          <span aria-hidden="true" className="hidden sm:inline">
            <kbd className="rounded-md border border-border bg-card px-1.5 py-px font-mono text-xs">
              {mac ? '⌘K' : 'Ctrl K'}
            </kbd>
          </span>
        </button>
      )}

      <div className="ml-auto flex items-center gap-1">
        {!setupOnly && newer && (
          <Link
            to="/config/system"
            search={{ open: 'version' }}
            aria-label={`Update: Bazilion ${newer} is out`}
            title={`Bazilion ${newer} is out`}
            className="unstyled inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-full border border-warning/40 bg-warning/10 px-2 text-sm font-semibold text-foreground transition-colors hover:bg-warning/20 sm:px-2.5"
          >
            <ArrowUpCircle className="size-4 shrink-0 text-warning" aria-hidden="true" />
            <span className="hidden sm:inline">Update</span>
          </Link>
        )}
        {!setupOnly && (
          <>
            <Link
              to="/attention"
              aria-current={attentionActive ? 'page' : undefined}
              className={navButtonClass(attentionActive)}
            >
              <BellRing className="size-4 shrink-0" aria-hidden="true" />
              {/* What shows is for the eye: the word, which a narrow bar leaves out, and the
                  count. The link's name is one sentence of its own, the same at every width. */}
              <span className="hidden sm:inline" aria-hidden="true">
                Attention
              </span>
              {openAttention > 0 && (
                <span
                  className="inline-flex min-w-5 items-center justify-center rounded-full bg-danger px-1.5 py-0.5 text-xs font-semibold leading-4 text-primary-foreground"
                  aria-hidden="true"
                >
                  {openAttention > 99 ? '99+' : openAttention}
                </span>
              )}
              <span className="sr-only">
                {openAttention > 0
                  ? `Attention, ${openAttention} open ${openAttention === 1 ? 'item' : 'items'}`
                  : 'Attention'}
              </span>
            </Link>
            <PlaceLink to="/agents" label="Manage" icon={LayoutGrid} roots={MANAGE_PATHS} />
          </>
        )}
        {/* Setup stays reachable from the first run, which only it can finish. */}
        <PlaceLink to="/config" label="Setup" icon={Settings2} roots={SETUP_PATHS} />
        <SessionMenu />
      </div>

      <JumpPalette
        lists={settled}
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        onShowShortcuts={() => setShortcutsOpen(true)}
      />
      {shortcutsOpen && <ShortcutsDialog mac={mac} onClose={() => setShortcutsOpen(false)} />}
    </nav>
  )
}

function PlaceLink({
  to,
  label,
  icon: Icon,
  roots,
}: {
  to: '/agents' | '/config'
  label: string
  icon: typeof Sun
  roots: readonly string[]
}) {
  const pathname = useRouterState({ select: (state) => state.location.pathname })
  const active = under(pathname, roots)
  return (
    <Link
      to={to}
      aria-current={active ? 'page' : undefined}
      aria-label={label}
      className={navButtonClass(active)}
    >
      <Icon className="size-4 shrink-0" aria-hidden="true" />
      <span className="hidden sm:inline">{label}</span>
    </Link>
  )
}

/** Theme, notifications and Log out: things about this browser rather than places to go. */
function SessionMenu() {
  const mode = useThemeMode()
  const notifications = useNotificationsState()
  const [error, setError] = useState<string | null>(null)
  const focus = useMenuFocus()

  async function logout() {
    setError(null)
    try {
      await api('/api/logout', { method: 'POST' })
      window.location.assign('/login')
    } catch (cause) {
      setError(errorMessage(cause))
    }
  }

  return (
    <>
      <DropdownMenuPrimitive.Root>
        <DropdownMenuPrimitive.Trigger asChild ref={focus.trigger}>
          <button
            type="button"
            aria-label="Theme, notifications and log out"
            title="Theme, notifications and log out"
            className="unstyled inline-flex h-9 w-9 items-center justify-center rounded-full border border-transparent text-mocha transition-colors hover:border-frost hover:bg-ivory hover:text-sapphire data-[state=open]:border-sapphire-light data-[state=open]:bg-sapphire-glow data-[state=open]:text-sapphire"
          >
            <UserRound className="size-4" aria-hidden="true" />
          </button>
        </DropdownMenuPrimitive.Trigger>
        <DropdownMenuPrimitive.Portal>
          <DropdownMenuPrimitive.Content
            {...focus.content}
            align="end"
            sideOffset={8}
            collisionPadding={12}
            className="z-50 w-64 rounded-lg border border-border bg-popover p-1.5 text-popover-foreground shadow-baziu-lg outline-none data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95"
          >
            <DropdownMenuPrimitive.Label className="px-2.5 pt-1.5 pb-1 text-xs font-semibold text-muted-foreground">
              Theme
            </DropdownMenuPrimitive.Label>
            <DropdownMenuPrimitive.RadioGroup
              value={mode}
              onValueChange={(value) => setThemeMode(value as ThemeMode)}
            >
              {THEME_MODES.map((option) => {
                const { label, icon: Icon } = THEME_LABELS[option]
                return (
                  <DropdownMenuPrimitive.RadioItem
                    key={option}
                    value={option}
                    className="flex cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-2 text-sm outline-none focus:bg-accent focus:text-accent-foreground"
                  >
                    <Icon className="size-4 text-muted-foreground" aria-hidden="true" />
                    <span className="flex-1">{label}</span>
                    <DropdownMenuPrimitive.ItemIndicator>
                      <Check className="size-4 text-sapphire" aria-hidden="true" />
                    </DropdownMenuPrimitive.ItemIndicator>
                  </DropdownMenuPrimitive.RadioItem>
                )
              })}
            </DropdownMenuPrimitive.RadioGroup>
            <DropdownMenuPrimitive.Separator className="my-1.5 h-px bg-border" />
            <NotificationsItem state={notifications} />
            <DropdownMenuPrimitive.Separator className="my-1.5 h-px bg-border" />
            <DropdownMenuPrimitive.Item
              onSelect={() => void logout()}
              className="flex cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-2 text-sm outline-none focus:bg-accent focus:text-accent-foreground"
            >
              <LogOut className="size-4 text-muted-foreground" aria-hidden="true" />
              Log out
            </DropdownMenuPrimitive.Item>
          </DropdownMenuPrimitive.Content>
        </DropdownMenuPrimitive.Portal>
      </DropdownMenuPrimitive.Root>
      {error && (
        <p
          role="alert"
          className="absolute top-full right-0 z-40 m-0 mt-1 rounded-md bg-danger/10 px-3 py-2 text-sm text-danger"
        >
          Could not log out: {error}
        </p>
      )}
    </>
  )
}

/**
 * Notifications on this device. Turning them on asks the browser's permission; a browser that
 * blocks them, or an address where it offers none, is said so instead. Setup → You and your devices has the rest:
 * which devices are notified, and a test.
 */
function NotificationsItem({ state }: { state: NotificationsState }) {
  const reach = useNotificationsReach()
  const itemClass =
    'flex cursor-pointer items-start gap-2.5 rounded-md px-2.5 py-2 text-sm outline-none focus:bg-accent focus:text-accent-foreground data-[disabled]:cursor-default data-[disabled]:opacity-70'
  const Icon = state === 'on' ? BellOff : Bell
  const label =
    state === 'on'
      ? 'Turn off notifications'
      : state === 'off'
        ? 'Notify me on this device'
        : 'Notifications unavailable'
  const detail =
    state === 'on'
      ? reach === 'closed'
        ? 'When an Agent waits for you or has finished, also while Bazilion is closed.'
        : reach === 'asking'
          ? 'On. Asking this browser’s push service, so that they arrive while Bazilion is closed too…'
          : 'When an Agent waits for you and Bazilion is in the background.'
      : state === 'off'
        ? 'When an Agent waits for you or has finished, also while Bazilion is closed: through this browser’s push service, encrypted.'
        : state === 'blocked'
          ? 'This browser blocks them for this site; allow them in its site settings.'
          : state === 'install'
            ? 'Add Bazilion to the Home Screen first: an iPhone or iPad notifies for the installed app only.'
            : 'Browsers offer them on https:// addresses and on this computer only.'
  return (
    <DropdownMenuPrimitive.Item
      disabled={state === 'unsupported' || state === 'blocked' || state === 'install'}
      onSelect={(event) => {
        if (state === 'on') void turnNotificationsOff()
        else {
          // The menu stays open while the browser asks, so the answer shows here.
          event.preventDefault()
          void turnNotificationsOn()
        }
      }}
      className={itemClass}
    >
      <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <span className="flex min-w-0 flex-col gap-0.5">
        <span>{label}</span>
        <span className="text-xs text-muted-foreground">{detail}</span>
      </span>
    </DropdownMenuPrimitive.Item>
  )
}

function navButtonClass(active: boolean): string {
  return `unstyled inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-full border px-2 text-sm font-semibold transition-colors sm:px-2.5 ${
    active
      ? 'border-sapphire-light bg-sapphire-glow text-sapphire shadow-baziu-sm'
      : 'border-transparent text-mocha hover:border-frost hover:bg-ivory hover:text-sapphire'
  }`
}
