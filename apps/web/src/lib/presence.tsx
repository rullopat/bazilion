// Tells the daemon whether a Bazilion page of this browser has the focus, so that it sends no
// notification for what is on a screen in front of the owner (lib/presence.ts in the daemon).
// One tab speaks for the browser: the one that holds the live feed. It says so at every change
// and again every so often while it has the focus, because a page that vanishes says nothing.

import { PRESENCE_REPEAT_MS, type PresenceRequest } from '@bazilion/api-types'
import { useEffect } from 'react'
import { apiFetch } from './api'
import { useLive } from './live'

export function PresenceReporter({ enabled }: { enabled: boolean }) {
  const live = useLive()

  useEffect(() => {
    if (!enabled) return
    let said: boolean | null = null
    const say = (focused: boolean) => {
      said = focused
      void apiFetch('/api/presence', {
        body: { focused } satisfies PresenceRequest,
        // "No longer" is often a page's last word (a phone being locked, a tab being closed):
        // the request outlives the page.
        keepalive: !focused,
      }).catch(() => {
        // The daemon is away, or first run is not settled: it then believes nobody is looking.
        said = null
      })
    }
    const look = () => {
      if (!live.isLeader()) return
      const focused = live.anyTabFocused()
      if (focused !== said) say(focused)
    }
    const repeat = window.setInterval(() => {
      if (live.isLeader() && live.anyTabFocused()) say(true)
      else look()
    }, PRESENCE_REPEAT_MS)
    const stopListening = live.onFocusChange(look)
    const leave = () => {
      // Another tab of this browser may still have the focus: it says so at its next look.
      if (live.isLeader() && said) say(false)
    }
    window.addEventListener('pagehide', leave)
    look()
    return () => {
      window.clearInterval(repeat)
      stopListening()
      window.removeEventListener('pagehide', leave)
      leave()
    }
  }, [enabled, live.isLeader, live.anyTabFocused, live.onFocusChange])
  return null
}
