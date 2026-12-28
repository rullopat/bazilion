// Single-route resources: /api/health, /api/backup (and its schedule's status), /api/tokens.

import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type {
  BackupStatus,
  CreateTokenRequest,
  CreateTokenResponse,
  HealthReport,
  ListTokensResponse,
  PublicAddressResponse,
  PublicHealthResponse,
} from '@bazilion/api-types'
import { Encrypter } from 'age-encryption'
import {
  agentRepo,
  discoverSkills,
  mergeSecretsIntoEnv,
  parseSkillFile,
  profileRepo,
  setupState,
  teamRepo,
  webSessionRepo,
  webTokenRepo,
} from '../core/index.ts'
import { isProviderConfigured, PROVIDERS } from '../core/providers.ts'
import type { AuthVariables } from '../lib/auth.ts'
import { backupArchiveFailure, createBackupArchive, createBackupSnapshot } from '../lib/backup.ts'
import { readBackupSettings } from '../lib/backup-settings.ts'
import { replaceBootstrapToken, replacementRefusal } from '../lib/bootstrap-token.ts'
import { chromeExtensionStatus } from '../lib/browser/extension-link.ts'
import { getCtx } from '../lib/ctx.ts'
import { isPublicHost } from '../lib/public-origin.ts'
import { scheduledBackupFailure, scheduledBackupStatus } from '../lib/scheduled-backup.ts'
import { BAZILION_VERSION } from '../lib/version.ts'
import { hasOpenAICodexCredentials } from '../runtime/index.ts'
import { checkDockerImage } from '../runtime/shell/docker.ts'
import { DOCKER_NOT_ON_WINDOWS, resolveShellSecurityConfig } from '../runtime/shell/security.ts'
import { jsonBody, newRouter } from './http.ts'

export const miscRouter = newRouter<{ Variables: AuthVariables }>()

// Minimal unauthenticated liveness; all operator diagnostics are protected.
miscRouter.get('/health', (c) => {
  return c.json({ ok: true } satisfies PublicHealthResponse)
})

// Whether a host a browser named is the public address's (lib/public-origin.ts). The web server
// asks before it answers that browser at all, so nobody is signed in yet: the answer tells
// nothing to who does not already know the name.
miscRouter.get('/gateway/address', (c) => {
  return c.json({
    public: isPublicHost(c.req.query('host') ?? ''),
  } satisfies PublicAddressResponse)
})

miscRouter.get('/health/details', async (c) => {
  const { paths } = getCtx()

  const pathChecks = {
    home: existsSync(paths.home),
    db: existsSync(paths.db),
    auth: existsSync(paths.authFile),
    profiles: existsSync(paths.profilesDir),
    agents: existsSync(paths.agentsDir),
    skills: existsSync(paths.skillsDir),
  }

  let database: HealthReport['database'] = null
  const triggersSection: HealthReport['triggers'] = { active: 0, disabled: 0 }
  let tokensSection: HealthReport['tokens'] = { active: 0 }
  if (pathChecks.db) {
    try {
      const { db } = getCtx()
      database = {
        ok: true,
        profiles: profileRepo.list(db).length,
        activeAgents: agentRepo.list(db).length,
        totalAgents: agentRepo.list(db, { includeArchived: true }).length,
        teams: teamRepo.list(db, paths).length,
      }
      const triggerRows = db.raw
        .query<{ enabled: number; n: number }, []>(
          'SELECT enabled, COUNT(*) AS n FROM agent_triggers GROUP BY enabled',
        )
        .all()
      for (const r of triggerRows) {
        if (r.enabled === 1) triggersSection.active = r.n
        else triggersSection.disabled = r.n
      }
      tokensSection = { active: webTokenRepo.list(db).length }
    } catch {
      database = { ok: false, error: 'Database diagnostics are unavailable.' }
    }
  }

  const skills = discoverSkills(paths)
  const broken: HealthReport['skills']['broken'] = []
  for (const s of skills) {
    try {
      parseSkillFile(s.skillFile)
    } catch (error) {
      broken.push({ name: s.name, error: error instanceof Error ? error.message : String(error) })
    }
  }
  const parseErrors = broken.length

  let effectiveEnv: NodeJS.ProcessEnv = process.env
  let codexConnected = false
  if (pathChecks.auth && pathChecks.db) {
    try {
      const { db, authToken } = getCtx()
      effectiveEnv = mergeSecretsIntoEnv(db, authToken)
      codexConnected = hasOpenAICodexCredentials(db, authToken)
    } catch {
      // first-run / partially-initialized — fall through with bare env
    }
  }
  const openclawSkillsDir = join(homedir(), '.openclaw', 'skills')

  const providerSection: HealthReport['providers'] = {
    // Hosted providers with credentials; local servers are reported below.
    configured: PROVIDERS.filter((provider) =>
      provider.id === 'openai-codex'
        ? codexConnected
        : !provider.local && isProviderConfigured(provider.id, effectiveEnv),
    ).map((provider) => provider.id),
    lmstudio: {
      customEndpointConfigured: Boolean(effectiveEnv.LMSTUDIO_URL?.trim()),
      keyConfigured: Boolean(effectiveEnv.LMSTUDIO_API_KEY),
    },
    ollama: { customEndpointConfigured: Boolean(effectiveEnv.OLLAMA_URL?.trim()) },
  }

  let shellSecurity: HealthReport['shellSecurity']
  try {
    const shellConfig = resolveShellSecurityConfig(effectiveEnv)
    // The sandbox applies to every turn, so Docker readiness matters only when it is selected.
    const docker =
      shellConfig.sandboxMode === 'docker' ? await checkDockerImage(shellConfig.sandboxImage) : null
    shellSecurity = {
      ok: true,
      sandboxMode: shellConfig.sandboxMode,
      approvalMode: shellConfig.approvalMode,
      sandboxImage: shellConfig.sandboxImage,
      hostCodingTools: shellConfig.sandboxMode === 'off',
      network: shellConfig.sandboxMode === 'docker' ? 'none' : 'host',
      docker: docker
        ? docker.ok
          ? { ready: true, image: shellConfig.sandboxImage, reason: null, remediation: null }
          : {
              ready: false,
              image: shellConfig.sandboxImage,
              reason: docker.error,
              remediation: `Start Docker and make the image available locally (Bazilion never pulls it), e.g. \`docker pull ${shellConfig.sandboxImage}\`.`,
            }
        : null,
    }
  } catch (err) {
    shellSecurity = {
      ok: false,
      error: publicShellSecurityError(err),
    }
  }

  // The backups Bazilion makes by itself (BAZ-117): a run that failed is something to see to.
  const backupFailure = scheduledBackupFailure()?.message ?? null
  let backupSchedule: HealthReport['backup']['schedule'] = 'off'
  try {
    backupSchedule = readBackupSettings(getCtx().db).schedule
  } catch {
    // No database to ask: the report already says so.
  }

  const report: HealthReport = {
    version: BAZILION_VERSION,
    // Structural install health; Docker readiness is reported separately under shellSecurity.
    ok:
      backupFailure === null &&
      pathChecks.home &&
      pathChecks.db &&
      pathChecks.auth &&
      pathChecks.profiles &&
      pathChecks.agents &&
      pathChecks.skills &&
      (database === null || database.ok) &&
      parseErrors === 0 &&
      shellSecurity.ok,
    home: paths.home,
    paths: pathChecks,
    database,
    skills: { installed: skills.length, parseErrors, broken },
    problems: [
      ...Object.entries(pathChecks)
        .filter(([, present]) => !present)
        .map(([name]) => `The ${name === 'db' ? 'database' : name} of the home is missing.`),
      ...(database && !database.ok ? [database.error] : []),
      ...broken.map((skill) => `The skill ${skill.name} cannot be read: ${skill.error}`),
      ...(shellSecurity.ok
        ? []
        : [`How Agents run commands is not set right: ${shellSecurity.error}`]),
      ...(backupFailure === null ? [] : [`The scheduled backup failed: ${backupFailure}`]),
    ],
    providers: providerSection,
    webSearch: {
      braveConfigured: Boolean(effectiveEnv.BRAVE_API_KEY?.trim()),
      searxngConfigured: Boolean(effectiveEnv.SEARXNG_URL?.trim()),
    },
    openclaw: {
      path: openclawSkillsDir,
      exists: existsSync(openclawSkillsDir),
    },
    triggers: triggersSection,
    tokens: tokensSection,
    scheduler: {
      enabled: process.env.BAZILION_SCHEDULER !== 'off',
      tickMs: Number(process.env.BAZILION_SCHEDULER_TICK_MS ?? 5_000),
    },
    backup: { schedule: backupSchedule, failure: backupFailure },
    chromeExtension: chromeExtensionStatus(paths.home),
    setup: (() => {
      try {
        return setupState(getCtx().db)
      } catch {
        // No database to ask: the report already says so.
        return { model: false, commands: false }
      }
    })(),
    shellSecurity,
  }
  return c.json(report)
})

function publicShellSecurityError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  if (message.includes('BAZILION_BASH_SANDBOX_IMAGE')) {
    return 'Docker image must use a valid local image reference.'
  }
  if (message.includes('BAZILION_BASH_APPROVAL')) {
    return 'Dangerous-command approval must be "off", "ask" or "review".'
  }
  if (message === DOCKER_NOT_ON_WINDOWS) return message
  if (message.includes('BAZILION_BASH_SANDBOX')) {
    return 'Sandbox mode must be "off" or "docker".'
  }
  return 'Shell-security configuration is invalid.'
}

// /api/backup — streams a tar.gz containing a consistent live SQLite snapshot
// plus the non-transient contents of $BAZILION_HOME. With `?encrypted=true` it is encrypted on the
// way out to the age recipient the scheduled backups use (BAZILION_BACKUP_RECIPIENT), so a
// download from the web UI never holds the credentials in the clear once one is saved.
miscRouter.get('/backup', async (c) => {
  const { db, paths, authToken } = getCtx()
  if (!existsSync(paths.home)) {
    return c.json({ error: `bazilion home not found at ${paths.home}` }, 404)
  }
  const encrypted = c.req.query('encrypted')
  if (encrypted !== undefined && encrypted !== 'true') {
    return c.json({ error: 'encrypted must be true when given' }, 400)
  }
  let encrypter: Encrypter | null = null
  if (encrypted === 'true') {
    const { recipient } = readBackupSettings(db)
    if (!recipient) {
      return c.json(
        { error: 'No age recipient is saved: set Encrypt to under Setup → System first.' },
        409,
      )
    }
    // A recipient from the daemon's environment was never checked: refuse before anything is read.
    encrypter = new Encrypter()
    try {
      encrypter.addRecipient(recipient)
    } catch {
      return c.json({ error: 'BAZILION_BACKUP_RECIPIENT is not an age recipient (age1…)' }, 400)
    }
  }

  // A HEAD's body is never read: no snapshot is taken for it, nor any file held for one.
  if (c.req.method === 'HEAD') return c.body(null, 200)
  let snapshot: Awaited<ReturnType<typeof createBackupSnapshot>>
  try {
    snapshot = await createBackupSnapshot(db, authToken)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return c.json({ error: `could not create database snapshot: ${message}` }, 500)
  }

  let archive: ReturnType<typeof createBackupArchive>
  try {
    archive = createBackupArchive(paths, snapshot)
  } catch (error) {
    snapshot.cleanup()
    const message = error instanceof Error ? error.message : String(error)
    return c.json({ error: `could not start backup archive: ${message}` }, 500)
  }
  const iterator = archive[Symbol.asyncIterator]()

  const stream = new ReadableStream({
    async pull(controller) {
      try {
        const next = await iterator.next()
        if (!next.done) {
          controller.enqueue(Buffer.isBuffer(next.value) ? next.value : Buffer.from(next.value))
          return
        }
        // An archive tar could not put a file into is not a backup: the download breaks off.
        const failure = backupArchiveFailure(archive)
        if (failure) throw failure
        snapshot.cleanup()
        controller.close()
      } catch (error) {
        snapshot.cleanup()
        controller.error(error)
      }
    },
    async cancel() {
      await iterator.return?.()
      // Destroy without an Error: iterator.return() removes its error listener,
      // so emitting a cancellation error here could become an unhandled event.
      archive.destroy()
      snapshot.cleanup()
    },
  })

  const date = new Date().toISOString().slice(0, 10)
  if (encrypter) {
    // An archive that breaks off breaks the encrypted stream off too: no partial file looks whole.
    return new Response(await encrypter.encrypt(stream), {
      headers: {
        'content-type': 'application/octet-stream',
        'content-disposition': `attachment; filename="bazilion-backup-${date}.tar.gz.age"`,
        'cache-control': 'no-store',
      },
    })
  }
  return new Response(stream, {
    headers: {
      'content-type': 'application/gzip',
      'content-disposition': `attachment; filename="bazilion-backup-${date}.tar.gz"`,
      'cache-control': 'no-store',
    },
  })
})

// /api/backup/status — the backups Bazilion makes by itself: the schedule, the archives in the
// folder, when the next one is due and why the last run failed.
miscRouter.get('/backup/status', (c) => c.json(scheduledBackupStatus() satisfies BackupStatus))

// /api/tokens
miscRouter.get('/tokens', (c) => {
  const { db } = getCtx()
  const includeRevoked = c.req.query('includeRevoked') === '1'
  const tokens = webTokenRepo.list(db, { includeRevoked })
  return c.json({ tokens } satisfies ListTokensResponse)
})

miscRouter.post('/tokens', async (c) => {
  const body = await jsonBody<CreateTokenRequest>(c)
  if (!body || typeof body.label !== 'string' || !body.label.trim()) {
    return c.json({ error: 'label is required' }, 400)
  }
  // No expiry unless asked for.
  const expiresInDays = body.expiresInDays ?? null
  if (expiresInDays !== null && (!Number.isInteger(expiresInDays) || expiresInDays < 1)) {
    return c.json({ error: 'expiresInDays must be a positive integer' }, 400)
  }
  const { db } = getCtx()
  const created = webTokenRepo.create(db, body.label.trim(), {
    expiresAt: expiresInDays ? Date.now() + expiresInDays * 86_400_000 : null,
  })
  return c.json({ token: created.token, meta: created.meta } satisfies CreateTokenResponse, 201)
})

miscRouter.delete('/tokens/:id', (c) => {
  const { db } = getCtx()
  const id = c.req.param('id')
  const existing = webTokenRepo.get(db, id)
  if (!existing) return c.json({ error: `token not found: ${id}` }, 404)
  if (existing.revokedAt) return c.json({ error: 'token already revoked' }, 409)
  // The bootstrap row (kind=bootstrap) is the token in auth.json; revoking it would lock the
  // owner out.
  if (existing.kind === 'bootstrap') {
    return c.json(
      {
        error:
          'the bootstrap token cannot be revoked: the CLI on this computer signs in with it, and the saved secrets are encrypted with it. Replace it instead (`bazilion token replace`, or Replace under Setup → You and your devices)',
      },
      409,
    )
  }
  webTokenRepo.revoke(db, id)
  webSessionRepo.revokeForToken(db, id)
  return c.body(null, 204)
})

/**
 * A new bootstrap token in place of the one in `auth.json`: the old one stops signing in at
 * once, and the saved secrets are encrypted again with the new one.
 */
miscRouter.post('/tokens/bootstrap', (c) => {
  const refusal = replacementRefusal()
  if (refusal) return c.json({ error: refusal }, 409)
  const principal = c.get('authPrincipal')
  try {
    return c.json(replaceBootstrapToken({ keepSession: principal.sessionId }))
  } catch (error) {
    return c.json({ error: error instanceof Error ? error.message : String(error) }, 500)
  }
})
