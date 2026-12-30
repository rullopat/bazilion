import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, test } from 'vitest'
import { open, partAround } from './engines.ts'
import { generatedNotes, HAPPENED, LOGGED, logOf, reportOf } from './generated.ts'
import { KINDS, QUESTIONS, type Question } from './questions.ts'
import { fuse, median, place, report, summarize, whereOf } from './score.ts'
import { evalTeams, writeTeams } from './set.ts'

const question = (notes: string[], kind: Question['kind'] = 'same words'): Question => ({
  team: 'household',
  ask: 'a question',
  kind,
  notes,
})

describe('the evaluation set', () => {
  const teams = evalTeams()
  const keys = new Map(teams.map((team) => [team.id, new Set(team.notes.map((note) => note.key))]))

  test('holds the three Teams, one small and one with many notes alike', () => {
    expect(teams.map((team) => team.id)).toEqual(['book-group', 'hiking-club', 'household'])
    expect(keys.get('book-group')?.size).toBe(8)
    expect(keys.get('household')?.size).toBe(39)
    expect(keys.get('hiking-club')?.size).toBeGreaterThan(200)
    for (const team of teams) {
      expect(new Set(team.notes.map((note) => note.key)).size).toBe(team.notes.length)
      for (const note of team.notes) expect(note.text.trim().length).toBeGreaterThan(40)
    }
  })

  test('generates the same reports, minutes and logs every time', () => {
    const notes = generatedNotes()
    expect(generatedNotes()).toEqual(notes)
    const club = notes['hiking-club'] ?? []
    expect(club.filter((note) => note.key.startsWith('reports/'))).toHaveLength(152)
    expect(club.filter((note) => note.key.startsWith('minutes/'))).toHaveLength(35)
    const reports = new Map(club.map((note) => [note.key, note.text]))
    for (const [name, event] of Object.entries(HAPPENED)) {
      // Each thing that happened once is in the report of its Saturday, and in no other.
      expect(reports.get(reportOf(name as keyof typeof HAPPENED))).toContain(event.text)
      expect(club.filter((note) => note.text.includes(event.text))).toHaveLength(1)
    }
    const logs = notes.household ?? []
    expect(logs.map((note) => note.key)).toEqual(['log/2024.md', 'log/2025.md', 'log/2026.md'])
    for (const [name, entry] of Object.entries(LOGGED)) {
      // Each is one line of its year's log, and the logs are long: several pieces each.
      const log = logs.find((note) => note.key === logOf(name as keyof typeof LOGGED))
      expect(log?.text.split('\n').filter((line) => line.includes(entry.text))).toHaveLength(1)
      expect(logs.filter((note) => note.text.includes(entry.text))).toHaveLength(1)
    }
    for (const log of logs) expect(log.text.length).toBeGreaterThan(10_000)
  })

  test('every question names notes that are there, in a Team that is', () => {
    for (const each of QUESTIONS) {
      const team = keys.get(each.team)
      expect(team, each.ask).toBeDefined()
      expect(KINDS, each.ask).toContain(each.kind)
      expect(each.notes.length === 0, each.ask).toBe(each.kind === 'nothing')
      for (const key of each.notes) expect(team?.has(key), `${each.ask}: ${key}`).toBe(true)
    }
    expect(new Set(QUESTIONS.map((each) => `${each.team}\n${each.ask}`)).size).toBe(
      QUESTIONS.length,
    )
    // Enough of every kind for its share to say something.
    for (const kind of KINDS) {
      expect(QUESTIONS.filter((each) => each.kind === kind).length).toBeGreaterThanOrEqual(6)
    }
    const where = (which: string) => QUESTIONS.filter((each) => whereOf(each) === which).length
    expect(where('one of many alike')).toBeGreaterThanOrEqual(20)
    expect(where('a line of a long note')).toBeGreaterThanOrEqual(10)
  })
})

describe('scoring', () => {
  test('the place of the first right note, with or without the ending', () => {
    expect(place(question(['a/b.md']), ['x.md', 'a/b.md'])).toBe(2)
    expect(place(question(['a/b.md']), ['a/b'])).toBe(1)
    expect(place(question(['a.md', 'b.md']), ['c.md', 'b.md', 'a.md'])).toBe(2)
    expect(place(question(['a.md']), ['x.md'])).toBeUndefined()
    // Only what is shown counts.
    expect(place(question(['a.md']), [...Array(10).fill('x.md'), 'a.md'])).toBeUndefined()
  })

  test('a summary counts the questions that a note answers', () => {
    const questions = [question(['a.md']), question(['b.md']), question([], 'nothing')]
    const found = [
      { keys: ['a.md'], ms: 1 },
      { keys: ['x.md', 'y.md', 'z.md', 'b.md'], ms: 3 },
      { keys: ['x.md'], ms: 2 },
    ]
    expect(summarize(questions, found)).toEqual({ asked: 2, first: 1, three: 1, ten: 2 })
    expect(median([5, 1, 3])).toBe(3)
    const lines = report(questions, [{ label: 'by words', found }])
    expect(lines).toContain('over the 2 questions that a note answers')
    expect(lines).toContain('For the 1 questions that nothing answers')
    // A reranker's scores say whether any note shown answers at all.
    const judged = report(questions, [
      {
        label: 'reranker',
        found: [
          { keys: ['a.md'], scores: [0.9], ms: 1 },
          { keys: ['x.md'], scores: [0.2], ms: 1 },
          { keys: ['x.md', 'y.md'], scores: [0.4, 0.1], ms: 1 },
        ],
      },
    ])
    expect(judged).toContain('reranker: 1 of 1, and wrongly for 1 of the 2 others')
  })

  test('the part of a note around a line: a short note whole, of a long one a piece', () => {
    expect(partAround('a\nb\nc', 2)).toBe('a\nb\nc')
    const long = Array.from({ length: 2000 }, (_, at) => `line ${at + 1}`).join('\n')
    const part = partAround(long, 1000)
    expect(part).toHaveLength(3600)
    expect(part).toContain('line 1000\n')
    expect(partAround(long, 1).startsWith('line 1\n')).toBe(true)
    expect(partAround(long, 2000).endsWith('line 2000')).toBe(true)
  })

  test('lists become one by the places a note has in them', () => {
    // b is second in both lists, which beats being first in one of them alone.
    expect(
      fuse(
        [
          ['a', 'b', 'c'],
          ['d', 'b'],
        ],
        [1, 1],
      ),
    ).toEqual(['b', 'a', 'd', 'c'])
    // A list that counts double has the last word.
    expect(fuse([['a'], ['d']], [2, 1])).toEqual(['a', 'd'])
    expect(fuse([['a', 'b', 'c']], [1], 2)).toEqual(['a', 'b'])
  })
})

describe('by words', () => {
  const root = mkdtempSync(join(tmpdir(), 'bazilion-memory-eval-test-'))
  afterAll(() => rmSync(root, { recursive: true, force: true }))

  test('a code, a name and a date find their note among all the others', async () => {
    const index = await open({
      dbPath: join(root, 'words.sqlite'),
      method: 'keywords',
      teams: writeTeams(join(root, 'notes'), evalTeams()),
      models: {},
    })
    try {
      for (const ask of [
        'What is policy HX-20417?',
        'What was reported under reference FP-2291?',
        'On which walk did Imre and Solveig come along?',
      ]) {
        const asked = QUESTIONS.find((each) => each.ask === ask)
        if (!asked) throw new Error(`no question "${ask}"`)
        expect(place(asked, (await index.search('words', asked)).keys), ask).toBe(1)
      }
    } finally {
      await index.close()
    }
  })
})
