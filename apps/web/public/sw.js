// Bazilion's service worker. It shows the notifications the daemon sends while no Bazilion page
// is open (a question, a command to approve, a finished turn) and opens the conversation when
// one is tapped. It answers no request and keeps no copy of any page: Bazilion is always loaded
// from the daemon's own web server.

self.addEventListener('install', () => {
  self.skipWaiting()
})

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim())
})

/** A path of this web UI, whatever the message says: never an address anywhere else. */
function pathOf(value) {
  if (typeof value !== 'string' || !value.startsWith('/')) return '/'
  try {
    // As the browser would read it: "//host" and "/\\host" both name another site.
    const url = new URL(value, self.location.origin)
    return url.origin === self.location.origin ? url.pathname + url.search + url.hash : '/'
  } catch {
    return '/'
  }
}

// Every push is shown: the daemon sends none while a Bazilion page has the focus, and browsers
// take a subscription away from a site that receives pushes without showing them.
self.addEventListener('push', (event) => {
  let message = {}
  try {
    message = event.data ? event.data.json() : {}
  } catch {
    message = {}
  }
  const title = typeof message.title === 'string' && message.title ? message.title : 'Bazilion'
  event.waitUntil(
    self.registration.showNotification(title, {
      body: typeof message.body === 'string' ? message.body : '',
      // A later notification with the same tag takes the place of the earlier one, and is
      // announced as the first was: without `renotify` it would change in silence.
      ...(typeof message.tag === 'string' && message.tag
        ? { tag: message.tag, renotify: true }
        : {}),
      icon: '/icon-192.png',
      data: { url: pathOf(message.url) },
    }),
  )
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const path = pathOf(event.notification.data && event.notification.data.url)
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      const open = windows.find((client) => new URL(client.url).origin === self.location.origin)
      if (open) {
        // An open page goes there itself, so that what was being written in it stays.
        open.postMessage({ type: 'bazilion-open', url: path })
        await open.focus().catch(() => {})
        return
      }
      await self.clients.openWindow(path)
    })(),
  )
})
