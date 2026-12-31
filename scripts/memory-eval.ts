// `pnpm eval:memory`: how well memory search finds the note that answers a question, and how long
// it takes, for each way of searching. It searches a made-up home (three Teams whose notes are
// written in `scripts/memory-eval/notes/` or made by `generated.ts`) with questions whose right
// notes are known, in a scratch folder that is removed at the end. The same for what an Agent
// of each Team said in its conversations (`conversations.ts`: a few the questions are about,
// among the ordinary days they are not), which `memory_search` shows that Agent beside the
// notes, and for `recall` asked the same questions in the conversation that answers them.
//
// By words runs anywhere. By meaning runs when `--embed` names a provider's embedding model, and
// reranked when `--rerank` names a reranker too, each as the settings name it (`provider:model`).
// The provider is reached as the environment says: its address and its key under their
// settings' names (a local server at its usual address without any). The notes and the
// questions are sent to it.

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { MEMORY_EMBEDDINGS, MEMORY_RERANKER } from '../apps/daemon/src/lib/memory/settings.ts'
import { evalAgents, SAID_QUESTIONS } from './memory-eval/conversations.ts'
import { type Models, open, WAYS, type Way } from './memory-eval/engines.ts'
import { QUESTIONS } from './memory-eval/questions.ts'
import { recalled } from './memory-eval/recalled.ts'
import { type Found, type Run, report, saidReport } from './memory-eval/score.ts'
import { evalTeams, writeTeams } from './memory-eval/set.ts'

const USAGE = `pnpm eval:memory [--embed <provider:model>] [--rerank <provider:model>]
                 [--only <way>[,<way>]] [--json <file>]

  --embed <provider:model>   the embedding model to search by meaning with
                             (${MEMORY_EMBEDDINGS} is read when this is not given)
  --rerank <provider:model>  the reranker (${MEMORY_RERANKER} likewise)
  --only <ways>              ${Object.keys(WAYS).join(', ')}
  --json <file>              also write what every search showed for every question`

interface Options {
  embed?: string
  rerank?: string
  only?: Way[]
  json?: string
}

function parse(argv: readonly string[]): Options {
  const options: Options = {}
  for (let at = 0; at < argv.length; at += 1) {
    const flag = argv[at]
    const value = argv[at + 1]
    if (flag === '--help' || flag === '-h') {
      console.log(USAGE)
      process.exit(0)
    }
    if (!value || !['--embed', '--rerank', '--only', '--json'].includes(flag ?? '')) {
      throw new Error(`${flag ?? ''}: not an option, or its value is missing\n\n${USAGE}`)
    }
    at += 1
    if (flag === '--embed') options.embed = value
    else if (flag === '--rerank') options.rerank = value
    else if (flag === '--json') options.json = resolve(value)
    else {
      const ways = value.split(',').map((each) => each.trim())
      const unknown = ways.filter((way) => !(way in WAYS))
      if (unknown.length > 0) throw new Error(`no such way of searching: ${unknown.join(', ')}`)
      options.only = ways as Way[]
    }
  }
  return options
}

async function main(): Promise<void> {
  const options = parse(process.argv.slice(2))
  const embeddings = options.embed ?? process.env[MEMORY_EMBEDDINGS]?.trim()
  const reranking = options.rerank ?? process.env[MEMORY_RERANKER]?.trim()
  const models: Models = {
    ...(embeddings ? { embeddings } : {}),
    ...(reranking ? { reranking } : {}),
  }
  const teams = evalTeams()
  const notes = teams.reduce((sum, team) => sum + team.notes.length, 0)
  console.log(
    `${teams.length} Teams (${teams.map((team) => `${team.id} ${team.notes.length}`).join(', ')}), ${notes} notes, ${QUESTIONS.length} questions.`,
  )
  const agents = evalAgents()
  const talks = agents.flatMap((agent) => agent.conversations)
  console.log(
    `${agents.length} Agents with ${talks.length} conversations, ${talks.reduce((sum, talk) => sum + talk.messages.length, 0)} messages, ${SAID_QUESTIONS.length} questions.\n`,
  )
  const wanted = (Object.keys(WAYS) as Way[]).filter(
    (way) => !options.only || options.only.includes(way),
  )
  const runs: (Run & { way: Way })[] = []
  const saidRuns: Run[] = []
  const root = mkdtempSync(join(tmpdir(), 'bazilion-memory-eval-'))
  try {
    const folders = writeTeams(join(root, 'notes'), teams)
    const ready = wanted.filter((way) => {
      const missing = WAYS[way].needs.filter((kind) => !models[kind])
      if (missing.length > 0) {
        const flags = missing.map((kind) => (kind === 'embeddings' ? '--embed' : '--rerank'))
        console.log(`${WAYS[way].label}: left out, no model named with ${flags.join(' and ')}.`)
      }
      return missing.length === 0
    })
    const dbPath = (way: Way) =>
      join(root, WAYS[way].method === 'keywords' ? 'words.sqlite' : 'meaning.sqlite')
    // The ways by meaning share one index, whose notes are embedded once, before any of them.
    const embeds = ready.find((way) => WAYS[way].method !== 'keywords')
    if (embeds) {
      let pieces = 0
      const started = performance.now()
      const index = await open({
        dbPath: dbPath(embeds),
        method: 'meaning',
        teams: folders,
        agents,
        models,
        onEmbedded: (done) => {
          pieces = done
        },
      })
      await index.close()
      const seconds = ((performance.now() - started) / 1000).toFixed(1)
      console.log(
        `${pieces} pieces of notes and messages embedded by ${models.embeddings} in ${seconds} s.`,
      )
    }
    for (const way of ready) {
      // Each way opens the index anew: its first search is the first thing it asks its models.
      const index = await open({
        dbPath: dbPath(way),
        method: WAYS[way].method,
        teams: folders,
        agents,
        models,
      })
      try {
        const found: Found[] = []
        for (const question of QUESTIONS) found.push(await index.search(question))
        runs.push({ way, label: WAYS[way].label, found })
        const said: Found[] = []
        for (const question of SAID_QUESTIONS) said.push(await index.searchSaid(question))
        saidRuns.push({ label: WAYS[way].label, found: said })
        console.log(
          `${WAYS[way].label}: ${found.length} questions about notes and ${said.length} about conversations searched.`,
        )
      } finally {
        await index.close()
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
  if (runs.length === 0) return
  console.log(`\n${report(QUESTIONS, runs)}`)
  const recall: Run = { label: 'recall', found: await recalled(agents, SAID_QUESTIONS) }
  console.log(`\n${saidReport(SAID_QUESTIONS, saidRuns, recall)}`)
  if (options.json) {
    writeFileSync(
      options.json,
      `${JSON.stringify(
        runs.map((run) => ({
          way: run.way,
          questions: QUESTIONS.map((question, at) => ({
            team: question.team,
            ask: question.ask,
            kind: question.kind,
            notes: question.notes,
            shown: run.found[at]?.keys ?? [],
            ...(run.found[at]?.scores ? { scores: run.found[at]?.scores } : {}),
            ...(run.found[at]?.line === undefined ? {} : { line: run.found[at]?.line }),
            ms: run.found[at]?.ms ?? 0,
          })),
        })),
        null,
        2,
      )}\n`,
    )
    console.log(`\nWhat each search showed is in ${options.json}.`)
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
})
