// /api/skills: the skill library (list, read and edit one, remove, import from a path or a zip
// upload), with who wrote each skill an Agent wrote for itself, and /api/agents/:id/skills: the
// skills attached to an agent.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import type {
  AttachSkillRequest,
  ImportSkillsRequest,
  ImportSkillsResponse,
  ResolvedSkillsResponse,
  SetSkillRequest,
  SkillAuthor,
  SkillDetail,
  SkillInfo,
  SkillMeta,
  SkillScanFinding,
} from '@bazilion/api-types'
import {
  agentRepo,
  type BazilionDb,
  type DiscoveredSkill,
  discoverSkills,
  importSkills,
  parseSkillContent,
  parseSkillFile,
  resolveAgentSkills,
  SkillScanBlockedError,
  scanSkillContent,
  skillMetaRepo,
  writeSkillFile,
} from '../core/index.ts'
import { getCtx } from '../lib/ctx.ts'
import { jsonBody, newRouter, routeAgent } from './http.ts'

// 50 MiB cap — generous headroom for a bundle of skills, tight enough to
// reject obviously-malicious payloads without needing a streaming upload.
const MAX_ZIP_BYTES = 50 * 1024 * 1024

export const skillsRouter = newRouter()

/** Who wrote the skill, as the Agent is now; null for an imported skill. */
function skillAuthor(db: BazilionDb, meta: SkillMeta | null): SkillAuthor | null {
  if (!meta?.writtenBy || meta.writtenAt === null) return null
  const now = db.raw
    .query<{ name: string; team: string }, [string]>(
      `SELECT agents.name AS name, teams.name AS team FROM agents
       JOIN teams ON teams.id = agents.team_id WHERE agents.id = ?`,
    )
    .get(meta.writtenBy)
  return {
    agentId: meta.writtenBy,
    name: now?.name ?? meta.writtenByName ?? meta.writtenBy,
    teamName: now?.team ?? null,
    writtenAt: meta.writtenAt,
  }
}

/** What the library says about a skill, besides its text. */
function skillFacts(
  db: BazilionDb,
  name: string,
): Pick<SkillInfo, 'source' | 'importedAt' | 'author' | 'changedAt'> {
  const meta = skillMetaRepo.get(db, name)
  return {
    source: meta?.source ?? null,
    importedAt: meta?.importedAt ?? null,
    author: skillAuthor(db, meta),
    changedAt: meta?.changedAt ?? null,
  }
}

function skillInfo(db: BazilionDb, skill: DiscoveredSkill): SkillInfo {
  const entry: SkillInfo = { name: skill.name, description: '', ...skillFacts(db, skill.name) }
  try {
    const parsed = parseSkillFile(skill.skillFile)
    entry.description = parsed.frontmatter.description
    entry.scanFindings = scanSkillContent(parsed.raw)
  } catch (err) {
    entry.parseError = (err as Error).message
  }
  return entry
}

/**
 * The skill a route names. The name comes from the URL (decoded, so it can hold "../"): it is
 * looked up among the library's folders, never put into a path.
 */
function namedSkill(name: string): DiscoveredSkill | null {
  return discoverSkills(getCtx().paths).find((skill) => skill.name === name) ?? null
}

skillsRouter.get('/', (c) => {
  const { db, paths } = getCtx()
  return c.json(discoverSkills(paths).map((skill) => skillInfo(db, skill)))
})

skillsRouter.get('/:name', (c) => {
  const skill = namedSkill(c.req.param('name'))
  if (!skill) return c.json({ error: `skill not found: ${c.req.param('name')}` }, 404)
  const detail: SkillDetail = {
    ...skillInfo(getCtx().db, skill),
    content: readFileSync(skill.skillFile, 'utf8'),
  }
  return c.json(detail)
})

// The owner's edit of a skill's SKILL.md: one an Agent wrote, or an imported one.
skillsRouter.put('/:name', async (c) => {
  const body = await jsonBody<SetSkillRequest>(c)
  if (typeof body?.content !== 'string') {
    return c.json({ error: 'content (the whole SKILL.md) is required' }, 400)
  }
  const skill = namedSkill(c.req.param('name'))
  if (!skill) return c.json({ error: `skill not found: ${c.req.param('name')}` }, 404)
  try {
    parseSkillContent(body.content)
  } catch (err) {
    return c.json({ error: (err as Error).message }, 400)
  }
  const findings = scanSkillContent(body.content)
  if (findings.length > 0 && !body.force) {
    return c.json(
      {
        error: `skill scan blocked the save: ${skill.name} has findings`,
        code: 'skill_scan_blocked',
        findings,
      },
      400,
    )
  }
  // The web editor says what it started from, so its author's rewrite meanwhile is not lost.
  if (
    typeof body.expected === 'string' &&
    readFileSync(skill.skillFile, 'utf8') !== body.expected
  ) {
    return c.json({ error: 'The skill changed since you opened it', code: 'skill_changed' }, 409)
  }
  const { db } = getCtx()
  writeSkillFile(skill.dir, body.content)
  skillMetaRepo.recordChanged(db, skill.name)
  return c.json(skillInfo(db, skill))
})

skillsRouter.delete('/:name', (c) => {
  const { db } = getCtx()
  const name = c.req.param('name')
  const skill = namedSkill(name)
  if (!skill) return c.json({ error: `skill not found: ${name}` }, 404)
  rmSync(skill.dir, { recursive: true, force: true })
  skillMetaRepo.remove(db, name)
  // No Agent keeps a skill that is gone: its instructions would name it as unavailable from
  // then on, and an Agent that wrote it could not write one of that name afresh.
  agentRepo.detachSkillEverywhere(db, name)
  return c.body(null, 204)
})

skillsRouter.post('/import', async (c) => {
  let input: ParsedImportInput
  try {
    input = await parseImportInput(c.req.raw)
  } catch (err) {
    return c.json({ error: (err as Error).message }, 400)
  }

  const { db, paths } = getCtx()
  try {
    // A path or archive the operator named: its problems are bad input.
    const result = importSkills(paths, { source: input.source, force: input.force })
    const now = Date.now()
    // Where names differ only by case and the disk does not tell them apart (macOS), an import
    // replaced the folder that was there: it is recorded under the name that folder has.
    const folders = discoverSkills(paths).map((skill) => skill.name)
    for (const imported of result.imported) {
      const name = folders.includes(imported)
        ? imported
        : (folders.find((folder) => folder.toLowerCase() === imported.toLowerCase()) ?? imported)
      skillMetaRepo.upsert(db, { name, source: input.sourceLabel, importedAt: now })
    }
    const res: ImportSkillsResponse = {
      imported: result.imported,
      skipped: result.skipped,
      findings: result.findings,
    }
    return c.json(res)
  } catch (err) {
    if (err instanceof SkillScanBlockedError) {
      return c.json(
        {
          error: err.message,
          code: 'skill_scan_blocked',
          findings: flattenFindings(err.findings),
        },
        400,
      )
    }
    return c.json({ error: (err as Error).message }, 400)
  } finally {
    if (input.tempZipPath) rmSync(input.tempZipPath, { recursive: true, force: true })
  }
})

function flattenFindings(findings: Record<string, SkillScanFinding[]>): SkillScanFinding[] {
  return Object.entries(findings).flatMap(([name, items]) =>
    items.map((item) => ({
      ...item,
      message: `${name}: ${item.message}`,
    })),
  )
}

interface ParsedImportInput {
  source: string
  force: boolean
  /** when set, a temp zip was written and should be rm'd after import */
  tempZipPath: string | null
  /** label stored in skill_meta.source (e.g. "uploaded:foo.zip" for uploads) */
  sourceLabel: string
}

async function parseImportInput(request: Request): Promise<ParsedImportInput> {
  const contentType = request.headers.get('content-type') ?? ''
  if (contentType.startsWith('multipart/form-data')) {
    const form = await request.formData()
    const file = form.get('file')
    if (!(file instanceof File) || file.size === 0) {
      throw new Error('multipart upload missing "file" field')
    }
    if (file.size > MAX_ZIP_BYTES) {
      throw new Error(`zip too large: ${file.size} bytes (max ${MAX_ZIP_BYTES})`)
    }
    const filename = file.name || 'upload.zip'
    if (!filename.toLowerCase().endsWith('.zip')) {
      throw new Error('uploaded file must be a .zip archive')
    }
    const tmpDir = mkdtempSync(join(tmpdir(), 'bazilion-skill-upload-'))
    const zipPath = join(tmpDir, filename.replace(/[^\w.-]+/g, '_'))
    const buf = Buffer.from(await file.arrayBuffer())
    writeFileSync(zipPath, buf)
    const forceField = form.get('force')
    return {
      source: zipPath,
      force: forceField === 'true' || forceField === 'on' || forceField === '1',
      tempZipPath: tmpDir,
      sourceLabel: `uploaded:${filename}`,
    }
  }

  const body = (await request.json().catch(() => null)) as Partial<ImportSkillsRequest> | null
  if (!body) throw new Error('invalid JSON body')
  const { source } = body
  if (typeof source !== 'string' || !source) throw new Error('source is required')
  return {
    source: source === 'openclaw' ? join(homedir(), '.openclaw', 'skills') : source,
    force: Boolean(body.force),
    tempZipPath: null,
    sourceLabel: source,
  }
}

export const agentSkillsRouter = newRouter()

agentSkillsRouter.get('/:id/skills', (c) => {
  const { db, paths } = getCtx()
  const set = resolveAgentSkills(db, paths, routeAgent(c).id)
  return c.json({
    resolved: set.resolved.map((s) => ({
      name: s.name,
      description: s.parsed.frontmatter.description,
      ...skillFacts(db, s.name),
      scanFindings: scanSkillContent(s.parsed.raw),
    })),
    missing: set.missing,
  } satisfies ResolvedSkillsResponse)
})

agentSkillsRouter.post('/:id/skills', async (c) => {
  const body = await jsonBody<AttachSkillRequest>(c)
  const skill = body?.skill
  if (typeof skill !== 'string' || !skill) return c.json({ error: 'skill is required' }, 400)
  const { db, paths } = getCtx()
  const agent = routeAgent(c)
  const discovered = discoverSkills(paths).find((s) => s.name === skill)
  if (discovered) {
    // A skill whose SKILL.md does not parse is attached anyway; it reports the parse error
    // wherever it is used.
    let findings: SkillScanFinding[] = []
    try {
      findings = scanSkillContent(parseSkillFile(discovered.skillFile).raw)
    } catch {}
    if (findings.length > 0 && !body?.allowFindings) {
      return c.json(
        {
          error: `skill scan blocked attach: ${skill} has findings`,
          code: 'skill_scan_blocked',
          findings,
        },
        400,
      )
    }
  }
  agentRepo.attachSkill(db, agent.id, skill)
  return c.body(null, 204)
})

agentSkillsRouter.delete('/:id/skills/:name', (c) => {
  agentRepo.detachSkill(getCtx().db, routeAgent(c).id, c.req.param('name'))
  return c.body(null, 204)
})
