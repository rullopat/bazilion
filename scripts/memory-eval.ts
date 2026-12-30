// `pnpm eval:memory`: how well memory search finds the note that answers a question, and how long
// it takes, for each way of searching. It searches a made-up home (three Teams whose notes are
// written in `scripts/memory-eval/notes/` or made by `generated.ts`) with questions whose right
// notes are known, in a scratch folder that is removed at the end.
//
// Three of the ways are the ones Setup offers; the others try what an index of Bazilion's own
// could do with the same models (`engines.ts`), and such an index is measured here before it
// replaces anything.
//
// By words runs anywhere. The ways that need models run when `--models <folder>` (or
// BAZILION_TEST_MODELS) names a folder that holds them under the names a home's `models/` gives
// them; nothing is downloaded.

import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { Paths } from '../apps/daemon/src/core/paths.ts'
import { MODEL_ROLES, modelFile } from '../apps/daemon/src/lib/memory/models.ts'
import { type Models, open, WAYS, type Way } from './memory-eval/engines.ts'
import { QUESTIONS } from './memory-eval/questions.ts'
import { type Found, type Run, report } from './memory-eval/score.ts'
import { evalTeams, writeTeams } from './memory-eval/set.ts'

const USAGE = `pnpm eval:memory [--models <folder>] [--only <way>[,<way>]] [--json <file>]

  --models <folder>  where the model files are, named as in a home's models/ folder
                     (BAZILION_TEST_MODELS is read when this is not given)
  --only <ways>      ${Object.keys(WAYS).join(', ')}
  --json <file>      also write what every search showed for every question`

interface Options {
  models?: string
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
    if (!value || !['--models', '--only', '--json'].includes(flag ?? '')) {
      throw new Error(`${flag ?? ''}: not an option, or its value is missing\n\n${USAGE}`)
    }
    at += 1
    if (flag === '--models') options.models = resolve(value)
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

/** The model files that are in the folder. */
function modelsIn(folder: string | undefined): Models {
  if (!folder) return {}
  const models: Models = {}
  for (const role of MODEL_ROLES) {
    const file = modelFile({ modelsDir: folder } as Paths, role)
    if (existsSync(file)) models[role] = file
  }
  return models
}

async function main(): Promise<void> {
  const options = parse(process.argv.slice(2))
  const models = modelsIn(options.models ?? process.env.BAZILION_TEST_MODELS)
  const teams = evalTeams()
  const notes = teams.reduce((sum, team) => sum + team.notes.length, 0)
  console.log(
    `${teams.length} Teams (${teams.map((team) => `${team.id} ${team.notes.length}`).join(', ')}), ${notes} notes, ${QUESTIONS.length} questions.\n`,
  )
  const wanted = (Object.keys(WAYS) as Way[]).filter(
    (way) => !options.only || options.only.includes(way),
  )
  const runs: (Run & { way: Way })[] = []
  const root = mkdtempSync(join(tmpdir(), 'bazilion-memory-eval-'))
  try {
    const folders = writeTeams(join(root, 'notes'), teams)
    const ready = wanted.filter((way) => {
      const missing = WAYS[way].needs.filter((role) => !models[role])
      if (missing.length > 0) {
        console.log(`${WAYS[way].label}: left out, no model file for ${missing.join(', ')}.`)
      }
      return missing.length === 0
    })
    const dbPath = (way: Way) =>
      join(root, WAYS[way].method === 'keywords' ? 'words.sqlite' : 'meaning.sqlite')
    // The ways by meaning share one index, whose notes are embedded once, before any of them.
    const embeds = ready.find((way) => WAYS[way].method !== 'keywords')
    if (embeds) {
      let pieces = 0
      const index = await open({
        dbPath: dbPath(embeds),
        method: 'meaning',
        teams: folders,
        models,
        onEmbedded: (done) => {
          pieces = done
        },
      })
      await index.close()
      console.log(`${pieces} pieces of notes embedded.`)
    }
    for (const way of ready) {
      // Each way opens the index anew, so that its first search loads its models, as a search
      // does in a daemon that was idle.
      const index = await open({
        dbPath: dbPath(way),
        method: WAYS[way].method,
        teams: folders,
        models,
      })
      try {
        const found: Found[] = []
        for (const question of QUESTIONS) found.push(await index.search(way, question))
        runs.push({ way, label: WAYS[way].label, found })
        console.log(`${WAYS[way].label}: ${found.length} questions searched.`)
      } finally {
        await index.close()
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
  if (runs.length === 0) return
  console.log(`\n${report(QUESTIONS, runs)}`)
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
