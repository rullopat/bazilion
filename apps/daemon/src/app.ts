// The daemon's HTTP app: the auth and first-run gate, then one router per feature. Several
// routers share a prefix (/api/agents, /api/teams); each claims only its own sub-paths.

import { Hono } from 'hono'
import { signalLiveChange } from './lib/live-signal.ts'
import { authMiddleware } from './lib/middleware-auth.ts'
import { aboutYouRouter } from './routes/about-you.ts'
import { activityRouter } from './routes/activity.ts'
import { agentBrowserRouter } from './routes/agent-browser.ts'
import { agentChatRouter } from './routes/agent-chat.ts'
import { agentFilesRouter } from './routes/agent-files.ts'
import { agentHomeRouter } from './routes/agent-home.ts'
import { agentSecretsRouter } from './routes/agent-secrets.ts'
import { agentTurnRouter } from './routes/agent-turn.ts'
import { agentsRouter } from './routes/agents.ts'
import { attentionRouter } from './routes/attention.ts'
import { authRouter } from './routes/auth-login.ts'
import { commandRulesRouter } from './routes/command-rules.ts'
import { configRouter } from './routes/config.ts'
import { conversationSearchRouter, conversationsRouter } from './routes/conversations.ts'
import { eventsRouter } from './routes/events.ts'
import { agentHelpersRouter } from './routes/helpers.ts'
import { agentJobsRouter, jobsRouter } from './routes/jobs.ts'
import { mcpRouter } from './routes/mcp.ts'
import { memorySearchRouter } from './routes/memory-search.ts'
import {
  agentMessagesRouter,
  exchangesRouter,
  messagesRouter,
  teamMessagesRouter,
} from './routes/messages.ts'
import { miscRouter } from './routes/misc.ts'
import { notificationsRouter } from './routes/notifications.ts'
import {
  agentAsTemplateRouter,
  profilesRouter,
  templateSchedulesRouter,
} from './routes/profiles.ts'
import { presenceRouter, pushRouter } from './routes/push.ts'
import { questionsRouter } from './routes/questions.ts'
import { resultsRouter } from './routes/results.ts'
import { shellApprovalsRouter } from './routes/shell-approvals.ts'
import { agentSkillsRouter, skillsRouter } from './routes/skills.ts'
import { speechRouter, transcriptionRouter } from './routes/speech.ts'
import { teamCodingEnvironmentRouter } from './routes/team-coding-environment.ts'
import { teamMemoryRouter } from './routes/team-memory.ts'
import { teamPolicyRouter } from './routes/team-policy.ts'
import { teamReviewRouter } from './routes/team-review.ts'
import { teamTemplatesRouter } from './routes/team-templates.ts'
import { teamsRouter } from './routes/teams.ts'
import { agentTelegramRouter, teamTelegramRouter, telegramRouter } from './routes/telegram.ts'
import { agentTriggersRouter, triggersRouter } from './routes/triggers.ts'
import { updateRouter } from './routes/update.ts'
import { usageRouter } from './routes/usage.ts'
import { userQueueRouter } from './routes/user-queue.ts'

export function createApp(): Hono {
  const app = new Hono()

  // Auth + first-run gate runs before every route. Public paths (/api/login,
  // /api/health) and the setup-open configuration, auth, credential, and
  // provider-test paths are whitelisted inside the middleware itself.
  app.use('*', authMiddleware)
  // API responses are never cached unless a route says otherwise.
  app.use('/api/*', async (c, next) => {
    await next()
    if (!c.res.headers.has('cache-control')) c.res.headers.set('cache-control', 'no-store')
  })
  // A change made through the API (the web UI, the CLI, another tab) reaches the open pages at
  // once: the live feed hears now, not at its next check up to a second later, and counts a
  // change of the lists then, so that a change and its undoing (a Team moved and moved back)
  // do not cancel out unseen (`LiveFeed.roster`).
  app.use('/api/*', async (c, next) => {
    await next()
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD') signalLiveChange()
  })

  app.route('/api/agents', agentsRouter)
  app.route('/api/agents', agentChatRouter)
  app.route('/api/agents', agentTurnRouter)
  app.route('/api/agents', agentFilesRouter)
  app.route('/api/agents', agentHomeRouter)
  app.route('/api/agents', agentBrowserRouter)
  app.route('/api/agents', agentMessagesRouter)
  app.route('/api/agents', agentSkillsRouter)
  app.route('/api/agents', agentTelegramRouter)
  app.route('/api/agents', agentTriggersRouter)
  app.route('/api/agents', agentAsTemplateRouter)
  app.route('/api/agents', agentSecretsRouter)
  app.route('/api/agents', agentHelpersRouter)
  app.route('/api/agents', agentJobsRouter)
  app.route('/api/agents', conversationsRouter)
  app.route('/api/agents', userQueueRouter)
  app.route('/api/agents', questionsRouter)
  app.route('/api/teams', teamsRouter)
  app.route('/api/teams', teamMemoryRouter)
  app.route('/api/teams', teamPolicyRouter)
  app.route('/api/teams', teamReviewRouter)
  app.route('/api/teams', teamMessagesRouter)
  app.route('/api/teams', teamCodingEnvironmentRouter)
  app.route('/api/teams', teamTelegramRouter)
  app.route('/api/team-templates', teamTemplatesRouter)
  app.route('/api/about-you', aboutYouRouter)
  app.route('/api/results', resultsRouter)
  app.route('/api/speech', speechRouter)
  app.route('/api/transcription', transcriptionRouter)
  app.route('/api/attention', attentionRouter)
  app.route('/api/activity', activityRouter)
  app.route('/api/usage', usageRouter)
  app.route('/api/conversations', conversationSearchRouter)
  app.route('/api/events', eventsRouter)
  app.route('/api/notifications', notificationsRouter)
  app.route('/api/push', pushRouter)
  app.route('/api/presence', presenceRouter)
  app.route('/api/shell-approvals', shellApprovalsRouter)
  app.route('/api/command-rules', commandRulesRouter)
  app.route('/api/profiles', profilesRouter)
  app.route('/api/template-schedules', templateSchedulesRouter)
  app.route('/api/skills', skillsRouter)
  app.route('/api/triggers', triggersRouter)
  app.route('/api/jobs', jobsRouter)
  app.route('/api/messages', messagesRouter)
  app.route('/api/exchanges', exchangesRouter)
  app.route('/api/mcp-servers', mcpRouter)
  app.route('/api/update', updateRouter)
  // Mounted before /api/config so it claims /api/config/telegram*, which the generic
  // /fields/:envVar handler would otherwise shadow.
  app.route('/api/config/telegram', telegramRouter)
  // The Memory search card's status, there during first run as Setup is.
  app.route('/api/config/memory-search', memorySearchRouter)
  app.route('/api/config', configRouter)
  // These two hold handlers under several top-level paths (/health, /backup, /tokens; /auth/*,
  // /providers/test, /login, /sessions), so they mount at the API root.
  app.route('/api', miscRouter)
  app.route('/api', authRouter)

  return app
}
