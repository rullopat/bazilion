import {
  AGENT_HOME_FILES,
  type AgentCardResponse,
  type AgentHomeFile,
  type FileContentResponse,
  type PutAgentHomeFileRequest,
} from '@bazilion/api-types'
import type { Context } from 'hono'
import { cardOf } from '../lib/agent-card.ts'
import { getCtx } from '../lib/ctx.ts'
import { readHomeFile, replaceHomeFile } from '../runtime/tools/home.ts'
import { jsonBody, newRouter, routeAgent } from './http.ts'

// An Agent's SOUL.md, ROLE.md and IDENTITY.md, which it reads on every turn and keeps up to date
// with `home_write` and `home_edit`: read and replaced by the owner, from the Agent's panel and the
// CLI. Its card is what other Agents read of the last two (`agent_card`).

export const agentHomeRouter = newRouter()

function homeFile(c: Context): AgentHomeFile | null {
  const file = c.req.param('file')
  return (AGENT_HOME_FILES as readonly string[]).includes(file ?? '')
    ? (file as AgentHomeFile)
    : null
}

const NO_SUCH_FILE = { error: `An Agent's files are ${AGENT_HOME_FILES.join(', ')}` }

agentHomeRouter.get('/:id/card', (c) =>
  c.json(cardOf(getCtx().db, routeAgent(c)) satisfies AgentCardResponse),
)

agentHomeRouter.get('/:id/home/:file', (c) => {
  const file = homeFile(c)
  if (!file) return c.json(NO_SUCH_FILE, 404)
  const content = readHomeFile(routeAgent(c).dir, file)
  return c.json({ content } satisfies FileContentResponse)
})

agentHomeRouter.put('/:id/home/:file', async (c) => {
  const file = homeFile(c)
  if (!file) return c.json(NO_SUCH_FILE, 404)
  const body = await jsonBody<PutAgentHomeFileRequest>(c)
  if (typeof body?.content !== 'string') return c.json({ error: 'content is required' }, 400)
  const { dir } = routeAgent(c)
  // The editor says what it started from, so what the Agent wrote meanwhile is not lost.
  if (typeof body.expected === 'string' && readHomeFile(dir, file) !== body.expected) {
    return c.json({ error: `${file} changed since you opened it`, code: 'home_file_changed' }, 409)
  }
  replaceHomeFile(dir, file, body.content)
  return c.body(null, 204)
})
