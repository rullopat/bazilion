import {
  createRootRoute,
  HeadContent,
  Link,
  Outlet,
  redirect,
  Scripts,
  useRouterState,
} from '@tanstack/react-router'
import '@fontsource/dm-sans/latin-400.css'
import '@fontsource/dm-sans/latin-500.css'
import '@fontsource/dm-sans/latin-600.css'
import '@fontsource/dm-sans/latin-700.css'
import '@fontsource/dm-serif-display/latin-400.css'
import '@fontsource/jetbrains-mono/latin-400.css'
import '@fontsource/jetbrains-mono/latin-500.css'
import { Footer } from '../components/Footer'
import { TopBar } from '../components/TopBar'
import { UpdatedNotice } from '../components/UpdatedNotice'
import { UpdateNotices } from '../components/UpdateNotices'
import { AttentionCountProvider } from '../lib/attention-count'
import { fetchAuthState, isSetupOpen, PUBLIC_PATHS } from '../lib/auth'
import { DeviceNotifier } from '../lib/device-notifications'
import { LiveProvider } from '../lib/live'
import { PageTitleProvider } from '../lib/page-title'
import { PresenceReporter } from '../lib/presence'
import { RosterWatcher } from '../lib/roster'
import { StaleBuildReloader } from '../lib/stale-build'
import { UpdateWatcher } from '../lib/update'
import appCss from '../styles.css?url'

// Sync, runs in <head> before paint. Reads 'baziu-theme' from localStorage
// ('system' | 'light' | 'dark'; default 'system'), resolves against the OS
// preference, and toggles `.dark` on <html> so the dark CSS variables in
// styles.css apply during the first paint. ThemeToggle reads/writes the
// same key. Wrapped in try/catch so a denied localStorage (private mode,
// disabled storage) just falls through to light.
const THEME_INIT_SCRIPT = `(function(){try{var t=localStorage.getItem('baziu-theme');var sd=window.matchMedia&&window.matchMedia('(prefers-color-scheme: dark)').matches;var d=t==='dark'||((t===null||t==='system')&&sd);document.documentElement.classList.toggle('dark',d);}catch(e){}})();`

export const Route = createRootRoute({
  beforeLoad: async ({ location }) => {
    const path = location.pathname
    // Login form lives here, no auth required.
    if (PUBLIC_PATHS.has(path)) return
    // /api/* short-circuits via the catch-all proxy + daemon's own auth.
    if (path.startsWith('/api/')) return

    const auth = await fetchAuthState()
    if (!auth.authed) throw redirect({ to: '/login' })
    if (!isSetupOpen(path) && !auth.setupComplete) {
      throw redirect({ to: '/welcome' })
    }
    // For the page's header: until first run is settled the daemon answers only what Setup
    // needs, so the Attention count and the live feed are not asked for.
    return { setupComplete: auth.setupComplete }
  },
  head: () => ({
    meta: [
      { charSet: 'utf-8' },
      { name: 'viewport', content: 'width=device-width, initial-scale=1' },
      { title: 'bazilion' },
      // On a phone's or tablet's home screen (BAZ-116): its own window, named Bazilion, with the
      // system's bars in the page's colour.
      { name: 'application-name', content: 'Bazilion' },
      { name: 'apple-mobile-web-app-title', content: 'Bazilion' },
      { name: 'mobile-web-app-capable', content: 'yes' },
      { name: 'theme-color', content: '#f4f1eb', media: '(prefers-color-scheme: light)' },
      { name: 'theme-color', content: '#2a241f', media: '(prefers-color-scheme: dark)' },
    ],
    links: [
      { rel: 'icon', type: 'image/svg+xml', href: '/baziu.svg' },
      { rel: 'manifest', href: '/manifest.webmanifest' },
      { rel: 'apple-touch-icon', href: '/apple-touch-icon.png' },
      { rel: 'stylesheet', href: appCss },
    ],
  }),
  component: RootComponent,
  notFoundComponent: NotFound,
})

function NotFound() {
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  return (
    <div className="mx-auto max-w-2xl">
      <div className="card">
        <h1>Not found</h1>
        <p className="muted my-3">
          Nothing lives at <code>{pathname}</code>.
        </p>
        <Link to="/">Back to home</Link>
      </div>
    </div>
  )
}

function RootComponent() {
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  const isLogin = pathname === '/login'
  // Signed in and past first run: only then does the page ask for the Attention count and the
  // live feed, which the daemon refuses until a model works and it is said where commands run.
  const context = Route.useRouteContext()
  const setupComplete = context?.setupComplete === true
  // Signed in, first run settled or not: a browser that has notifications on keeps them.
  const signedIn = !isLogin && context?.setupComplete !== undefined
  const ready = !isLogin && pathname !== '/welcome' && setupComplete
  // Interactive workspaces fill the viewport and hide the footer.
  // Everything else gets the centered application shell and footer.
  const isHome = pathname === '/'
  const isWorkspace = isHome

  return (
    // In workspaces, lock html + body to the viewport so only the inner panels
    // scroll. Otherwise the global `html { overflow-y: scroll }` rule
    // (which keeps a stable scrollbar gutter on content pages) lets the whole
    // page scroll when chat content overflows. Per-route layout flag rides on
    // `data-layout` (not className) so React's reconciliation never overwrites
    // the `dark` class that THEME_INIT_SCRIPT sets on <html> pre-paint — see
    // `html[data-layout='workspace']` in styles.css.
    // suppressHydrationWarning: THEME_INIT_SCRIPT adds/removes the `dark` class
    // on <html> before React hydrates, which would otherwise trip a hydration
    // mismatch.
    <html lang="en" data-layout={isWorkspace ? 'workspace' : 'page'} suppressHydrationWarning>
      <head>
        {/* Runs before paint to apply the user's theme choice without FOUC. */}
        {/* biome-ignore lint/security/noDangerouslySetInnerHtml: a constant script, no input. */}
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
        <HeadContent />
      </head>
      <body data-layout={isWorkspace ? 'workspace' : 'page'}>
        {!isLogin && (
          <a
            href="#main-content"
            className="sr-only z-[100] rounded-md bg-primary px-4 py-2 font-semibold text-primary-foreground focus:not-sr-only focus:fixed focus:left-3 focus:top-3"
          >
            Skip to main content
          </a>
        )}
        <LiveProvider enabled={ready}>
          <AttentionCountProvider enabled={ready}>
            <DeviceNotifier enabled={signedIn} />
            <PresenceReporter enabled={ready} />
            <RosterWatcher />
            <StaleBuildReloader />
            {!isLogin && <UpdatedNotice />}
            <UpdateWatcher enabled={!isLogin} />
            {!isLogin && <UpdateNotices />}
            <PageTitleProvider>
              {isLogin ? (
                <Outlet />
              ) : isWorkspace ? (
                <div className="flex h-dvh flex-col">
                  <div className="flex px-3 sm:px-4">
                    <div className="min-w-0 flex-1">
                      <TopBar settled={setupComplete} line={false} />
                    </div>
                    {/* As wide as the scroll bar that a page keeps a strip for and the workspace
                        does not (nothing, where scroll bars lie over the page): the bar's links
                        stay where they are from the one to the other. */}
                    <div aria-hidden="true" className="invisible shrink-0 overflow-y-scroll" />
                  </div>
                  <main
                    id="main-content"
                    tabIndex={-1}
                    className="mx-auto min-h-0 w-full max-w-[1800px] flex-1 overflow-clip p-1.5"
                  >
                    <Outlet />
                  </main>
                </div>
              ) : (
                <div className="flex min-h-dvh flex-col">
                  <div className="px-3 sm:px-4">
                    <TopBar settled={setupComplete} />
                  </div>
                  <main
                    id="main-content"
                    tabIndex={-1}
                    className="mx-auto w-full max-w-[1500px] flex-1 px-3 py-3 sm:px-4 sm:py-4"
                  >
                    <Outlet />
                  </main>
                  <div className="px-4 sm:px-6">
                    <Footer />
                  </div>
                </div>
              )}
            </PageTitleProvider>
          </AttentionCountProvider>
        </LiveProvider>
        <Scripts />
      </body>
    </html>
  )
}
