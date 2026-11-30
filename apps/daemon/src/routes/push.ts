// /api/push: the browsers that get notifications while Bazilion is closed (BAZ-116), and
// /api/presence, where a page says whether it has the focus.

import type {
  PresenceRequest,
  PushDevice,
  PushState,
  PushSubscribeRequest,
  PushTestResponse,
} from '@bazilion/api-types'
import type { Context } from 'hono'
import * as subscriptions from '../core/repos/pushSubscriptions.ts'
import type { AuthVariables } from '../lib/auth.ts'
import { getCtx } from '../lib/ctx.ts'
import { notePresence } from '../lib/presence.ts'
import { pushReceiver } from '../lib/push/encrypt.ts'
import { deliverToDevices, notificationLine } from '../lib/push/notifier.ts'
import { pushEndpointProblem } from '../lib/push/send.ts'
import { vapidKeys } from '../lib/push/vapid.ts'
import { jsonBody, newRouter } from './http.ts'

/** An address longer than this is not a push service's. */
const MAX_ENDPOINT_CHARACTERS = 2048
/** What a device is listed as, cut to one short line. */
const MAX_LABEL_CHARACTERS = 80
/** A test notification is not worth keeping for a device that is off. */
const TEST_SECONDS = 60

export const pushRouter = newRouter<{ Variables: AuthVariables }>()
export const presenceRouter = newRouter<{ Variables: AuthVariables }>()

/** The browser session that asks; undefined for a terminal, which has a token and no browser. */
function browserSession(c: Context<{ Variables: AuthVariables }>): string | undefined {
  const principal = c.get('authPrincipal')
  return principal.kind === 'session' ? principal.sessionId : undefined
}

pushRouter.get('/', (c) => {
  const { db, authToken } = getCtx()
  const sessionId = browserSession(c)
  return c.json({
    publicKey: vapidKeys(db, authToken).publicKey,
    devices: subscriptions.live(db).map((device) => subscriptions.toDevice(device, sessionId)),
  } satisfies PushState)
})

// The browser that asks is the device: the subscription goes under its session.
pushRouter.post('/devices', async (c) => {
  const sessionId = browserSession(c)
  if (!sessionId) return c.json({ error: 'only a browser that is signed in subscribes' }, 400)
  const body = await jsonBody<PushSubscribeRequest>(c)
  if (!body) return c.json({ error: 'invalid JSON body' }, 400)
  const problem =
    pushEndpointProblem(body.endpoint) ??
    (String(body.endpoint).length > MAX_ENDPOINT_CHARACTERS ? 'endpoint is too long' : null)
  if (problem) return c.json({ error: problem }, 400)
  const keys = body.keys
  if (!keys || typeof keys.p256dh !== 'string' || typeof keys.auth !== 'string')
    return c.json({ error: 'keys.p256dh and keys.auth are required' }, 400)
  try {
    pushReceiver(keys)
  } catch (error) {
    return c.json({ error: error instanceof Error ? error.message : 'invalid keys' }, 400)
  }
  const label =
    Array.from(notificationLine(typeof body.label === 'string' ? body.label : ''))
      .slice(0, MAX_LABEL_CHARACTERS)
      .join('') || 'A browser'
  const saved = subscriptions.save(getCtx().db, {
    endpoint: String(body.endpoint),
    p256dh: keys.p256dh,
    auth: keys.auth,
    sessionId,
    label,
  })
  return c.json(subscriptions.toDevice(saved, sessionId) satisfies PushDevice)
})

// The browser that asks stops being notified.
pushRouter.delete('/devices/current', (c) => {
  const sessionId = browserSession(c)
  if (!sessionId)
    return c.json({ error: 'only a browser that is signed in has a subscription' }, 400)
  return c.json({ removed: subscriptions.removeForSession(getCtx().db, sessionId) })
})

pushRouter.delete('/devices/:id', (c) => {
  if (!subscriptions.remove(getCtx().db, c.req.param('id')))
    return c.json({ error: 'no such device' }, 404)
  return c.json({ removed: true })
})

// A notification that says it is a test, to one device or to all, whoever is looking.
pushRouter.post('/test', async (c) => {
  const body = (await jsonBody<{ id: string }>(c)) ?? {}
  const { db } = getCtx()
  if (body.id !== undefined && !subscriptions.live(db).some((device) => device.id === body.id))
    return c.json({ error: 'no such device' }, 404)
  const outcome = await deliverToDevices(
    db,
    {
      title: 'Bazilion',
      body: 'This is a test: notifications reach this device.',
      tag: 'test',
      url: '/',
    },
    { ttlSeconds: TEST_SECONDS },
    body.id,
  )
  return c.json(outcome satisfies PushTestResponse)
})

presenceRouter.post('/', async (c) => {
  const sessionId = browserSession(c)
  if (!sessionId) return c.json({ error: 'only a browser says whether it is looked at' }, 400)
  const body = await jsonBody<PresenceRequest>(c)
  if (typeof body?.focused !== 'boolean')
    return c.json({ error: 'focused (true or false) is required' }, 400)
  notePresence(sessionId, body.focused)
  return c.json({ ok: true })
})
