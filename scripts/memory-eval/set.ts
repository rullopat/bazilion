// The notes of the evaluation: the ones written by hand in `notes/<team>/`, and the generated
// ones (the hiking club's reports and minutes, the household's log). All of it is made up.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { generatedNotes, type Note } from './generated.ts'

const NOTES = join(import.meta.dirname, 'notes')

/** A Team of the evaluation with its notes. */
export interface EvalTeam {
  id: string
  notes: readonly Note[]
}

function written(dir: string, root = dir): Note[] {
  const notes: Note[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) notes.push(...written(path, root))
    else if (entry.name.endsWith('.md')) {
      notes.push({
        key: relative(root, path).split(sep).join('/'),
        text: readFileSync(path, 'utf8'),
      })
    }
  }
  return notes
}

/** Every Team of the evaluation, its notes sorted by key. */
export function evalTeams(): EvalTeam[] {
  const generated = generatedNotes()
  return readdirSync(NOTES, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => {
      const notes = [...written(join(NOTES, entry.name)), ...(generated[entry.name] ?? [])]
      return { id: entry.name, notes: notes.sort((a, b) => a.key.localeCompare(b.key)) }
    })
    .sort((a, b) => a.id.localeCompare(b.id))
}

/** A Team's notes written into a folder, as a home keeps them. */
export interface WrittenTeam {
  id: string
  root: string
  /** Each note's text by its key. */
  notes: ReadonlyMap<string, string>
}

/** Writes each Team's notes into `<root>/<team>/` and says where. */
export function writeTeams(root: string, teams: readonly EvalTeam[]): WrittenTeam[] {
  return teams.map((team) => {
    const folder = join(root, team.id)
    for (const note of team.notes) {
      const path = join(folder, ...note.key.split('/'))
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, note.text)
    }
    return {
      id: team.id,
      root: folder,
      notes: new Map(team.notes.map((note) => [note.key, note.text])),
    }
  })
}
