// `pnpm check:real`: each LLM provider and each paid tool called once, with the keys in the
// operator's environment, through Bazilion's own code, before a release. Providers answer a turn
// in a scratch Bazilion (the built package, `pnpm build` first) whose environment holds the keys,
// so nothing is written; tools are called through their adapters. One line per check: ok, failed
// (with the reason, without any key) or skipped (why), and the time taken. Exits 1 when a check
// that ran failed. The scratch home and its daemons are gone at the end, also after Ctrl-C.

import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { findProvider } from '../apps/daemon/src/core/providers.ts'
import { listLiveModels } from '../apps/daemon/src/runtime/providers/catalog.ts'
import { killInstancesNow } from '../e2e/instance.ts'
import {
  allChecks,
  type Check,
  type CheckKind,
  formatLine,
  type LocalServers,
  type Options,
  oneLine,
  parseOptions,
  planChecks,
  redact,
  secretsOf,
  USAGE,
  UsageError,
  unknownNames,
} from './real-check/plan.ts'
import { Daemons, runProvider } from './real-check/providers.ts'
import { runTool, type ToolContext } from './real-check/tools.ts'

const ROOT = join(import.meta.dirname, '..')
const BUILT = join(ROOT, 'apps', 'cli', 'dist', 'cli.js')

/** How long each kind of check may take; the daemon's own limits where it has one. */
const DEADLINE_MS: Record<CheckKind, number> = {
  provider: 120_000,
  search: 30_000,
  fetch: 60_000,
  'x-search': 90_000,
  // Three short notes and a question.
  embeddings: 60_000,
  image: 180_000,
  speech: 60_000,
  transcription: 60_000,
  sound: 60_000,
  music: 300_000,
  // A video is a job on the provider's side that takes minutes.
  video: 900_000,
}

/** How long a model server on this machine has to answer, as Setup looks for one. */
const LOCAL_LOOK_MS = 1_500

// A snapshot of the operator's environment, before anything here changes it.
const env: NodeJS.ProcessEnv = { ...process.env }
const secrets = secretsOf(env)
const say = (text: string) => process.stdout.write(`${redact(text, secrets)}\n`)

/** Ask the model servers on this machine that a selected check would use for their models. */
async function lookForLocalServers(plan: readonly Check[]): Promise<LocalServers> {
  const local: LocalServers = {}
  await Promise.all(
    plan
      .filter((check) => check.kind === 'provider' && findProvider(check.provider ?? '')?.local)
      .map(async (check) => {
        const id = check.provider as string
        const live = await listLiveModels(id, env, AbortSignal.timeout(LOCAL_LOOK_MS))
        if (live) local[id] = live.error ? { error: live.error } : { models: live.models }
      }),
  )
  return local
}

/** Whichever comes first: `work`, or `signal` aborting (an adapter may take no signal). */
function until<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(signal.reason)
    if (signal.aborted) return stop()
    signal.addEventListener('abort', stop, { once: true })
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop))
  })
}

async function main(options: Options): Promise<number> {
  const local = await lookForLocalServers(planChecks(env, options))
  const plan = planChecks(env, options, local)
  const width = Math.max(0, ...plan.map((check) => check.id.length))
  const running = plan.filter((check) => !check.skip)

  if (options.list) {
    say(`With the keys in this environment, \`pnpm check:real\` would call:`)
    for (const check of plan)
      say(
        formatLine(check.skip ? 'skipped' : 'will run', check.id, width, check.skip ?? check.calls),
      )
    return 0
  }
  if (running.some((check) => check.kind === 'provider') && !existsSync(BUILT)) {
    say('The providers are checked on the built package: run `pnpm build` first.')
    return 2
  }

  // Everything this run makes is under one scratch folder, removed at the end.
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'bazilion-real-check-')))
  // Code that looks for a home finds this one, never the operator's.
  process.env.BAZILION_HOME = join(root, 'tools')
  const daemons = new Daemons(root, env)
  const interrupted = new AbortController()
  // Also when leaving at once on a second Ctrl-C: no daemon holding the keys outlives the run.
  process.once('exit', () => {
    killInstancesNow()
    rmSync(root, { recursive: true, force: true })
  })
  const stop = (signal: NodeJS.Signals) => {
    if (interrupted.signal.aborted) process.exit(130)
    say(`\n${signal}: stopping (press Ctrl-C again to leave at once)`)
    interrupted.abort(new Error('interrupted'))
  }
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, stop)

  const started = Date.now()
  const counts = { ok: 0, failed: 0, skipped: 0, stopped: 0 }
  // One context for all tools: the transcriptions hear the first speech made.
  const tools: ToolContext = { env, signal: interrupted.signal, deadlineMs: 0 }
  say(
    `Checking ${running.length} of ${plan.length} against the real services, with the keys in this environment.`,
  )
  try {
    for (const check of plan) {
      if (check.skip) {
        counts.skipped += 1
        say(formatLine('skipped', check.id, width, check.skip))
        continue
      }
      if (interrupted.signal.aborted) {
        counts.stopped += 1
        say(formatLine('stopped', check.id, width, 'not run: interrupted'))
        continue
      }
      const deadline = DEADLINE_MS[check.kind]
      const signal = AbortSignal.any([interrupted.signal, AbortSignal.timeout(deadline)])
      const began = Date.now()
      tools.signal = signal
      tools.deadlineMs = deadline
      try {
        const work =
          check.kind === 'provider' ? runProvider(check, daemons, signal) : runTool(check, tools)
        const detail = await until(work, signal)
        counts.ok += 1
        say(formatLine('ok', check.id, width, oneLine(redact(detail, secrets)), Date.now() - began))
      } catch (error) {
        const took = Date.now() - began
        if (interrupted.signal.aborted) {
          counts.stopped += 1
          say(formatLine('stopped', check.id, width, 'interrupted', took))
          continue
        }
        counts.failed += 1
        const reason = signal.aborted
          ? `no answer within ${deadline / 1000} s`
          : error instanceof Error
            ? error.message
            : String(error)
        say(formatLine('failed', check.id, width, oneLine(redact(reason, secrets)), took))
      }
    }
  } finally {
    await daemons.stop().catch(() => {})
    rmSync(root, { recursive: true, force: true, maxRetries: 5 })
  }
  const took = ((Date.now() - started) / 1000).toFixed(1)
  const stopped = counts.stopped ? `, ${counts.stopped} stopped` : ''
  say(
    `${counts.ok} ok, ${counts.failed} failed, ${counts.skipped} skipped${stopped}, in ${took} s.`,
  )
  if (interrupted.signal.aborted) return 130
  return counts.failed > 0 ? 1 : 0
}

let options: Options
try {
  options = parseOptions(process.argv.slice(2))
  const unknown = unknownNames(allChecks(env, options), options.only)
  if (unknown.length > 0)
    throw new UsageError(`--only: no check is named ${unknown.join(', ')} (--list names them)`)
} catch (error) {
  if (!(error instanceof UsageError)) throw error
  process.stderr.write(`${error.message}\n\n${USAGE}\n`)
  process.exit(2)
}
if (options.help) {
  say(USAGE)
  process.exit(0)
}
// An error that escapes an adapter (a stray callback) must not end the run before its daemons are
// stopped: they run in process groups of their own. It is said, and the run fails.
for (const event of ['uncaughtException', 'unhandledRejection'] as const) {
  process.on(event, (error: unknown) => {
    // Redacted before it is cut, so that no piece of a key is left at the cut.
    const message = error instanceof Error ? error.message : String(error)
    say(`unexpected error: ${oneLine(redact(message, secrets))}`)
    process.exitCode = 1
  })
}
const code = await main(options)
process.exit(code !== 0 ? code : Number(process.exitCode ?? 0))
