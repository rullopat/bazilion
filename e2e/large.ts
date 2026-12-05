// A home grown large, as months of real use make one, for the performance suite: many Teams and
// Agents, and the collections each part of the page shows. Every name and text is invented and
// the same every run.

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { Instance } from './instance.ts'

// The folders made outside the home (a project, skills to import) go when the run ends.
const scratch: string[] = []
process.once('exit', () => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true })
})
function scratchDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  scratch.push(dir)
  return dir
}

export interface LargeTeam {
  id: string
  name: string
  agents: { id: string; name: string }[]
}

/** `teams` Teams of `perTeam` Agents each. */
export async function seedTeams(
  instance: Instance,
  teams: number,
  perTeam: number,
): Promise<LargeTeam[]> {
  const made: LargeTeam[] = []
  for (let t = 0; t < teams; t++) {
    const id = `crew-${String(t + 1).padStart(2, '0')}`
    const name = `Crew ${String(t + 1).padStart(2, '0')}`
    await instance.api('/api/teams', { body: { id, name } })
    const agents: LargeTeam['agents'] = []
    for (let a = 0; a < perTeam; a++) {
      const agentName = `Hand ${String(t + 1).padStart(2, '0')}-${String(a + 1).padStart(2, '0')}`
      const { agent } = await instance.api<{ agent: { id: string } }>('/api/agents', {
        body: { profileId: 'default', name: agentName, teamId: id },
      })
      agents.push({ id: agent.id, name: agentName })
    }
    made.push({ id, name, agents })
  }
  return made
}

const words =
  'launch notes sync offline release checklist theme review draft schedule copy brief'.split(' ')
/** `count` invented words, the same for the same `from`. */
export const phrase = (count: number, from: number) =>
  Array.from({ length: count }, (_, i) => words[(from + i * 7) % words.length]).join(' ')

/** `count` Markdown files in a Team's folder, for an Agent to deliver; their paths in it. */
export function writeDeliveries(instance: Instance, teamId: string, count: number): string[] {
  const dir = join(instance.home, 'teams', teamId, 'deliveries')
  mkdirSync(dir, { recursive: true })
  return Array.from({ length: count }, (_, n) => {
    const name = `brief-${String(n + 1).padStart(3, '0')}.md`
    writeFileSync(join(dir, name), `# ${phrase(3, n)}\n\n${phrase(40, n)}\n`)
    return `deliveries/${name}`
  })
}

/**
 * A project under git with `files` new files beside one long file rewritten line by line: the
 * Changes a Team linked to it shows. Returns its folder.
 */
export function writeRepository(files: number, lines: number): string {
  const dir = scratchDir('bazilion-perf-repo-')
  const git = (...args: string[]) =>
    execFileSync('git', args, {
      cwd: dir,
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 'Perf',
        GIT_AUTHOR_EMAIL: 'perf@example.com',
        GIT_COMMITTER_NAME: 'Perf',
        GIT_COMMITTER_EMAIL: 'perf@example.com',
      },
    })
  git('init', '-q', '-b', 'main')
  const long = Array.from({ length: lines }, (_, n) => `${n + 1}: ${phrase(6, n)}`)
  writeFileSync(join(dir, 'long.txt'), `${long.join('\n')}\n`)
  git('add', '.')
  git('commit', '-q', '-m', 'Start')
  writeFileSync(join(dir, 'long.txt'), `${long.map((line) => `${line} again`).join('\n')}\n`)
  mkdirSync(join(dir, 'pages'))
  for (let n = 0; n < files; n++)
    writeFileSync(
      join(dir, 'pages', `page-${String(n + 1).padStart(3, '0')}.txt`),
      `${phrase(8, n)}\n`,
    )
  return dir
}

/** `count` notes in a Team's shared memory, written as files and indexed by one more through the API. */
export async function seedMemory(
  instance: Instance,
  teamId: string,
  count: number,
): Promise<number> {
  const dir = join(instance.home, 'teams', teamId, 'memory', 'notes')
  mkdirSync(dir, { recursive: true })
  for (let n = 0; n < count - 1; n++)
    writeFileSync(
      join(dir, `note-${String(n + 1).padStart(3, '0')}.md`),
      `# ${phrase(3, n)}\n\n${phrase(60, n)}\n`,
    )
  await instance.api(`/api/teams/${teamId}/memory/notes/last.md`, {
    method: 'PUT',
    body: { content: `# The last note\n\n${phrase(30, count)}\n` },
  })
  return count
}

/** Background jobs an Agent ran, as their files say them. */
export function writeJobs(instance: Instance, agentId: string, count: number): void {
  const now = Date.now()
  for (let n = 0; n < count; n++) {
    const id = `job-${n.toString(16).padStart(8, '0')}`
    const dir = join(instance.home, 'agents', agentId, 'jobs', id)
    mkdirSync(dir, { recursive: true })
    writeFileSync(
      join(dir, 'job.json'),
      JSON.stringify({
        id,
        agentId,
        conversationId: null,
        command: `npm run build -- --page ${n + 1}`,
        cwd: '/tmp',
        sandbox: 'host',
        status: 'exited',
        exitCode: 0,
        stoppedBy: null,
        startedAt: now - (count - n) * 60_000,
        endedAt: now - (count - n) * 60_000 + 30_000,
        readOffset: 0,
        endSeen: true,
      }),
    )
  }
}

/** `count` requests to the model recorded for an Agent's conversation, as Developer tools keep them. */
export function writeRequests(
  instance: Instance,
  agentId: string,
  conversationId: string,
  count: number,
): void {
  const dir = join(instance.home, 'agents', agentId, 'requests', conversationId)
  mkdirSync(join(dir, 'parts'), { recursive: true })
  const part = (value: unknown) => {
    const name = createHash('sha256').update(JSON.stringify(value)).digest('hex')
    writeFileSync(join(dir, 'parts', `${name}.json`), JSON.stringify(value))
    return name
  }
  const model = part('paper-coder-32b')
  const system = part({ role: 'system', content: phrase(80, 1) })
  const lines: string[] = []
  const messages: string[] = [system]
  const now = Date.now() - count * 60_000
  for (let n = 1; n <= count; n++) {
    messages.push(part({ role: n % 2 ? 'user' : 'assistant', content: phrase(30, n) }))
    lines.push(
      JSON.stringify({
        event: 'sent',
        n,
        at: now + n * 60_000,
        provider: 'lmstudio',
        model: 'paper-coder-32b',
        api: 'openai-completions',
        body: [
          ['model', model],
          ['messages', [...messages]],
        ],
      }),
      JSON.stringify({
        event: 'answered',
        n,
        at: now + n * 60_000 + 4_000,
        firstTokenMs: 900,
        usage: { input: 1_000 + n * 40, output: 200, cacheRead: 800 + n * 30, cacheWrite: 0 },
        stopReason: 'stop',
        error: null,
        status: 200,
      }),
    )
  }
  writeFileSync(join(dir, 'requests.jsonl'), `${lines.join('\n')}\n`)
}

/** A month of model use for each of `agentIds`, as Pi records it in a conversation file of its own. */
export function writeUsage(instance: Instance, agentIds: readonly string[], days: number): void {
  const now = Date.now()
  agentIds.forEach((agentId, index) => {
    const lines: string[] = []
    for (let day = days; day >= 1; day--)
      for (let call = 0; call < 3; call++)
        lines.push(
          JSON.stringify({
            type: 'usage',
            timestamp: new Date(now - day * 86_400_000 + call * 60_000).toISOString(),
            provider: 'anthropic',
            model: `model-${(index + call) % 6}`,
            usage: {
              input: 9_000,
              output: 600,
              cacheRead: 0,
              cacheWrite: 0,
              totalTokens: 9_600,
              cost: { total: 0.06 },
            },
          }),
        )
    const name = `${String(index).padStart(8, '0')}-0000-4000-8000-${String(day0(index)).padStart(12, '0')}`
    mkdirSync(join(instance.home, 'agents', agentId, 'sessions'), { recursive: true })
    writeFileSync(
      join(instance.home, 'agents', agentId, 'sessions', `${name}.jsonl`),
      `${lines.join('\n')}\n`,
    )
  })
}
const day0 = (index: number) => 100_000 + index

/** `count` skills in a folder, imported into the library all Agents share. */
export async function seedSkills(instance: Instance, count: number): Promise<number> {
  const dir = scratchDir('bazilion-perf-skills-')
  for (let n = 0; n < count; n++) {
    const name = `perf-skill-${String(n + 1).padStart(3, '0')}`
    mkdirSync(join(dir, name))
    writeFileSync(
      join(dir, name, 'SKILL.md'),
      `---\nname: ${name}\ndescription: "${phrase(8, n)}"\n---\n\n${phrase(40, n)}\n`,
    )
  }
  await instance.api('/api/skills/import', { body: { source: dir, force: true } })
  return count
}

/**
 * `count` failed runs of a schedule, written into the database while Bazilion runs: what the
 * Attention page lists. No API makes a failure.
 */
export function writeFailedRuns(
  instance: Instance,
  agentId: string,
  triggerId: string,
  conversationId: string,
  count: number,
): void {
  const db = new DatabaseSync(join(instance.home, 'bazilion.db'))
  try {
    db.exec('PRAGMA busy_timeout = 5000')
    const insert = db.prepare(
      'INSERT INTO trigger_dispatches (id,trigger_id,agent_id,conversation_id,scheduled_at,status,finished_at,error) VALUES (?,?,?,?,?,?,?,?)',
    )
    const now = Date.now() - count * 60_000
    for (let n = 0; n < count; n++)
      insert.run(
        `perf-${n}`,
        triggerId,
        agentId,
        conversationId,
        now + n * 60_000,
        'failed',
        now + n * 60_000 + 1_000,
        `The model did not answer: ${phrase(5, n)}`,
      )
  } finally {
    db.close()
  }
}
