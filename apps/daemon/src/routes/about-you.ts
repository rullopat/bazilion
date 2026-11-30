// /api/about-you: what the Agents of every Team are told about the human (BAZ-108). A Team's
// own notes, and whether it reads About you, are under /api/teams/:id.

import type { AboutYou, SetAboutYouRequest } from '@bazilion/api-types'
import { aboutYouRepo } from '../core/index.ts'
import { getCtx } from '../lib/ctx.ts'
import { USER_MD_MAX_BYTES } from '../lib/user-md-host.ts'
import { jsonBody, newRouter } from './http.ts'

export const aboutYouRouter = newRouter()

aboutYouRouter.get('/', (c) => c.json(aboutYouRepo.get(getCtx().db) satisfies AboutYou))

aboutYouRouter.put('/', async (c) => {
  const body = await jsonBody<SetAboutYouRequest>(c)
  if (typeof body?.text !== 'string') return c.json({ error: 'text (string) is required' }, 400)
  // It is in the instructions of every turn, as a Team's notes are, and capped as they are.
  if (Buffer.byteLength(body.text, 'utf8') > USER_MD_MAX_BYTES) {
    return c.json({ error: `About you exceeds the ${USER_MD_MAX_BYTES}-byte cap` }, 413)
  }
  const { db } = getCtx()
  // The web editor says what it started from, so an Agent's write meanwhile is not lost.
  if (typeof body.expected === 'string' && aboutYouRepo.get(db).text !== body.expected) {
    return c.json(
      { error: 'About you changed since you opened it', code: 'about_you_changed' },
      409,
    )
  }
  return c.json(aboutYouRepo.set(db, body.text) satisfies AboutYou)
})
