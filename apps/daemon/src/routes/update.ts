// /api/update: which release is out, and updating to it (lib/update.ts).

import type { ServerResponse } from 'node:http'
import type { StartUpdateRequest } from '@bazilion/api-types'
import {
  cancelUpdate,
  checkForRelease,
  dismissOutcome,
  proceedWhenIdle,
  startUpdate,
  updateStatus,
} from '../lib/update.ts'
import { jsonBody, newRouter } from './http.ts'

export const updateRouter = newRouter()

updateRouter.get('/', (c) => c.json(updateStatus()))

// Ask the registry now, whatever the setting says: the person asked.
updateRouter.post('/check', async (c) => {
  await checkForRelease()
  return c.json(updateStatus())
})

// Update to the release the person was shown, once the running turns have finished.
updateRouter.post('/', async (c) => {
  const version = (await jsonBody<StartUpdateRequest>(c))?.version
  if (typeof version !== 'string') {
    return c.json({ error: 'body must be {"version": "<the release to install>"}' }, 400)
  }
  const status = startUpdate(version)
  // With no turn running the daemon ends at once: only after this answer has left, so that
  // whoever asked knows the update began. `outgoing` is Node's response (absent in tests that
  // call the app directly).
  const outgoing = (c.env as { outgoing?: ServerResponse } | undefined)?.outgoing
  if (outgoing) {
    let gone = false
    const proceed = () => {
      if (!gone) proceedWhenIdle()
      gone = true
    }
    outgoing.once('finish', proceed)
    outgoing.once('close', proceed)
  } else setImmediate(proceedWhenIdle)
  return c.json(status, 202)
})

// Give up an update that still waits for turns.
updateRouter.delete('/', (c) => c.json(cancelUpdate()))

// The outcome of the last update has been read.
updateRouter.post('/seen', (c) => {
  dismissOutcome()
  return c.json(updateStatus())
})
