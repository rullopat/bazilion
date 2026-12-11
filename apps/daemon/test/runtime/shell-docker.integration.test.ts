import { execFile } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeAll, beforeEach, describe, expect, test } from 'vitest'
import { resolvePaths } from '../../src/core/paths.ts'
import { createJobHost, stopAllJobs } from '../../src/lib/jobs.ts'
import { _resetWakesForTest, takeWakes } from '../../src/lib/wakes.ts'
import {
  CONTAINER_WORKSPACE,
  checkDockerImage,
  createDockerBashOperations,
  type DockerSandbox,
  homeContainerPrefix,
  jobContainerPrefix,
  removeDockerContainers,
  turnContainerPrefix,
} from '../../src/runtime/shell/docker.ts'

const execFileAsync = promisify(execFile)
const dockerEnabled = process.env.BAZILION_TEST_DOCKER === '1'
// CI pulls debian:bookworm-slim; another local image can stand in for it.
const image = process.env.BAZILION_TEST_DOCKER_IMAGE ?? 'debian:bookworm-slim'

let testDir: string
let workspace: string
let memory: string
/** Covers every container this test home starts. */
let homePrefix: string
let turnPrefix: string

beforeEach(() => {
  testDir = mkdtempSync(join(tmpdir(), 'bazilion-docker-integration-'))
  workspace = join(testDir, 'workspace')
  memory = join(testDir, 'memory', 'team')
  mkdirSync(workspace, { recursive: true })
  mkdirSync(memory, { recursive: true })
  homePrefix = homeContainerPrefix(testDir)
  turnPrefix = turnContainerPrefix(testDir)
})

afterEach(async () => {
  if (dockerEnabled) {
    const remaining = await containersWithPrefix(homePrefix)
    await removeDockerContainers(homePrefix)
    expect(remaining).toEqual([])
  }
  rmSync(testDir, { recursive: true, force: true })
})

function sandbox(overrides: Partial<DockerSandbox> = {}): DockerSandbox {
  return {
    image,
    workspace: realpathSync(workspace),
    workdir: '/workspace',
    readOnlyMounts: [{ source: realpathSync(memory), target: '/memory' }],
    containerPrefix: turnPrefix,
    ...overrides,
  }
}

async function run(command: string, box = sandbox()) {
  let output = ''
  const result = await createDockerBashOperations(() => box).exec(command, '/workspace', {
    timeout: 20,
    onData: (data) => {
      output += data.toString('utf8')
    },
  })
  return { ...result, output }
}

describe.skipIf(!dockerEnabled)('Docker bash integration', () => {
  // The first container an engine starts takes seconds more than any later one: on GitHub's
  // runners the first test here took 2 to 12 s, and once over its command's 20 s, where a later
  // test's container starts in under 0.3 s. One container started first, under its own limit,
  // keeps that cost out of the limits of the commands below.
  beforeAll(async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'bazilion-docker-first-')))
    try {
      const first = await createDockerBashOperations(() => ({
        image,
        workspace: dir,
        workdir: CONTAINER_WORKSPACE,
        readOnlyMounts: [],
        containerPrefix: turnContainerPrefix(dir),
      })).exec('true', CONTAINER_WORKSPACE, { timeout: 110, onData: () => {} })
      expect(first.exitCode).toBe(0)
    } finally {
      await removeDockerContainers(homeContainerPrefix(dir))
      rmSync(dir, { recursive: true, force: true })
    }
  }, 120_000)

  test('isolates filesystem, environment and network while keeping the Team writable', async () => {
    const sentinel = join(testDir, 'outside-sentinel')
    const inputs = join(testDir, 'inputs')
    const skill = join(testDir, 'skill')
    mkdirSync(inputs)
    mkdirSync(skill)
    writeFileSync(sentinel, 'host-only')
    writeFileSync(join(workspace, 'inside.txt'), 'inside')
    writeFileSync(join(inputs, 'attached.txt'), 'attachment')
    writeFileSync(join(memory, 'note.md'), 'memory')
    writeFileSync(join(skill, 'helper.sh'), 'skill helper')
    process.env.HOST_ONLY_SECRET = 'must-not-enter-container'
    try {
      const result = await run(
        [
          'cat inside.txt',
          "printf 'written' > written.txt",
          'printf "home=%s\\n" "$HOME"',
          `printf "host_secret=%s\\n" "\${HOST_ONLY_SECRET-unset}"`,
          'test "$(cat /inputs/attached.txt)" = attachment',
          '{ printf blocked > /inputs/blocked.txt; } 2>/dev/null && exit 92 || true',
          'test "$(cat /memory/note.md)" = memory',
          '{ printf blocked > /memory/note.md; } 2>/dev/null && exit 93 || true',
          'test "$(cat /skills/0-test/helper.sh)" = "skill helper"',
          '{ printf blocked > /skills/0-test/helper.sh; } 2>/dev/null && exit 95 || true',
          '{ printf blocked > /etc/blocked; } 2>/dev/null && exit 96 || true',
          `test ! -e '${sentinel}'`,
          'if { exec 3<>/dev/tcp/1.1.1.1/80; } 2>/dev/null; then exit 91; fi',
        ].join('\n'),
        sandbox({
          readOnlyMounts: [
            ...sandbox().readOnlyMounts,
            { source: realpathSync(inputs), target: '/inputs' },
            { source: realpathSync(skill), target: '/skills/0-test' },
          ],
        }),
      )
      expect(result.exitCode, result.output).toBe(0)
      expect(result.output).toContain('inside')
      expect(result.output).toContain('home=/tmp')
      expect(result.output).toContain('host_secret=unset')
      expect(readFileSync(join(workspace, 'written.txt'), 'utf8')).toBe('written')
    } finally {
      delete process.env.HOST_ONLY_SECRET
    }
  }, 30_000)

  test('runs in the Team working directory and keeps the exit code', async () => {
    mkdirSync(join(workspace, 'app'))
    const result = await run('printf "%s" "$PWD"; exit 7', sandbox({ workdir: '/workspace/app' }))
    expect(result).toEqual({ exitCode: 7, output: '/workspace/app' })
  }, 30_000)

  test('an unavailable local image is reported, never pulled', async () => {
    const missing = `bazilion-test-missing:${process.pid}-${Date.now()}`
    const result = await run('true', sandbox({ image: missing }))
    expect(result.exitCode).toBe(125)
    expect(result.output).toMatch(/No such image|Unable to find image/i)
    expect(await checkDockerImage(missing)).toMatchObject({ ok: false })
    expect(await checkDockerImage(image)).toEqual({ ok: true })
  }, 30_000)

  test('cancellation stops and removes the running container', async () => {
    const controller = new AbortController()
    const execution = createDockerBashOperations(() => sandbox()).exec(
      'echo ready; sleep 30',
      '/workspace',
      {
        signal: controller.signal,
        timeout: 20,
        onData: (data) => {
          if (data.toString('utf8').includes('ready')) controller.abort()
        },
      },
    )
    await expect(execution).rejects.toThrow(/^aborted$/)
    expect(await containersWithPrefix(turnPrefix)).toEqual([])
  }, 30_000)

  test('a background job runs in a container of the turn: input, interrupt, stop', async () => {
    _resetWakesForTest()
    const paths = resolvePaths(testDir)
    const jobs = createJobHost({
      paths,
      agentId: 'agent',
      conversationId: 'conversation',
      redact: [],
      docker: { sandbox: () => sandbox(), namePrefix: jobContainerPrefix(testDir) },
    })
    try {
      const { job } = await jobs.start({
        command:
          'trap "echo interrupted; exit 130" INT; read line; echo "got $line" > /workspace/got.txt; sleep 30 & wait',
      })
      expect(job).toMatchObject({ sandbox: 'docker', cwd: '/workspace', status: 'running' })
      // Docker creates the container a moment after the job starts.
      await waitFor(
        async () => (await containersWithPrefix(jobContainerPrefix(testDir))).length === 1,
      )
      // The turn's own cleanup does not touch it.
      await removeDockerContainers(turnPrefix)
      expect(await containersWithPrefix(jobContainerPrefix(testDir))).toHaveLength(1)

      await jobs.input({ id: job.id, text: 'hello\n' })
      await waitFor(() => readIfThere(join(workspace, 'got.txt')).includes('got hello'))
      await jobs.input({ id: job.id, interrupt: true })
      const ended = await jobs.output({ id: job.id, waitSeconds: 20 })
      const last =
        ended.job.status === 'running' ? await jobs.output({ id: job.id, waitSeconds: 20 }) : ended
      expect(last.job).toMatchObject({ status: 'exited', exitCode: 130 })
      expect(ended.output + last.output).toContain('interrupted')

      const server = await jobs.start({ command: 'sleep 60' })
      await jobs.stop({ id: server.job.id })
      expect(await containersWithPrefix(jobContainerPrefix(testDir))).toEqual([])
      expect(takeWakes('agent')).toEqual([])
    } finally {
      await stopAllJobs(paths)
      _resetWakesForTest()
    }
  }, 90_000)

  test('what a killed worker leaves is removed by its turn prefix, and only that', async () => {
    const leftover = `${turnPrefix}leftover`
    const otherTurn = `${turnContainerPrefix(testDir)}other`
    for (const name of [leftover, otherTurn])
      await execFileAsync('docker', [
        'run',
        '--detach',
        '--name',
        name,
        '--network',
        'none',
        image,
        'sleep',
        '60',
      ])
    await removeDockerContainers(turnPrefix)
    expect(await containersWithPrefix(homePrefix)).toEqual([otherTurn])
    // The daemon's startup sweep removes every container of the home.
    await removeDockerContainers(homePrefix)
    expect(await containersWithPrefix(homePrefix)).toEqual([])
  }, 60_000)
})

async function containersWithPrefix(prefix: string): Promise<string[]> {
  const { stdout } = await execFileAsync(
    'docker',
    ['ps', '--all', '--filter', `name=^/${prefix}`, '--format', '{{.Names}}'],
    { encoding: 'utf8' },
  )
  return stdout.trim().split('\n').filter(Boolean).sort()
}

function readIfThere(path: string): string {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return ''
  }
}

async function waitFor(check: () => boolean | Promise<boolean>): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (await check()) return
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error('timed out waiting')
}
