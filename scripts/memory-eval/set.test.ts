import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, test } from 'vitest'
import { evalAgents, SAID_QUESTIONS, type SaidQuestion, saidKey } from './conversations.ts'
import { open } from './engines.ts'
import { generatedNotes, HAPPENED, LOGGED, logOf, reportOf } from './generated.ts'
import { KINDS, QUESTIONS, type Question } from './questions.ts'
import { recalled } from './recalled.ts'
import { median, place, report, saidPlace, saidReport, summarize, whereOf } from './score.ts'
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
    // A question that one line answers names it, and its note holds it.
    for (const each of QUESTIONS.filter((asked) => whereOf(asked) === 'a line of a long note')) {
      const [key] = each.notes
      const note = teams.find((team) => team.id === each.team)?.notes.find((one) => one.key === key)
      const line = each.line
      if (!line) throw new Error(`"${each.ask}" names no line`)
      expect(
        note?.text.split('\n').filter((one) => one.includes(line)),
        each.ask,
      ).toHaveLength(1)
    }
  })
})

describe('the conversations of the evaluation', () => {
  const agents = evalAgents()
  const talks = new Map(
    agents.flatMap((agent) =>
      agent.conversations.map((talk) => [talk.id, { agent: agent.id, talk }] as const),
    ),
  )

  test('an Agent for each Team, each with the conversations asked about among its ordinary days', () => {
    expect(agents.map((agent) => agent.team).sort()).toEqual(evalTeams().map((team) => team.id))
    expect(new Set(agents.map((agent) => agent.id)).size).toBe(agents.length)
    expect(talks.size).toBe(agents.reduce((sum, agent) => sum + agent.conversations.length, 0))
    for (const { talk } of talks.values()) {
      // Numbered as `recall` numbers them, the owner and the Agent by turns.
      expect(talk.messages.map((message) => message.number)).toEqual(
        talk.messages.map((_, at) => at + 1),
      )
      expect(
        talk.messages.every((message, at) => message.role === (at % 2 ? 'assistant' : 'user')),
      ).toBe(true)
      expect(talk.messages.length).toBeGreaterThanOrEqual(16)
    }
    // Most of what an Agent's index holds is not what a question is about.
    const asked = new Set(SAID_QUESTIONS.map((each) => each.conversation))
    for (const agent of agents) {
      const about = agent.conversations.filter((talk) => asked.has(talk.id))
      const count = (some: typeof about) =>
        some.reduce((sum, talk) => sum + talk.messages.length, 0)
      expect(about.length).toBeGreaterThanOrEqual(3)
      expect(count([...agent.conversations])).toBeGreaterThan(5 * count(about))
    }
  })

  test('the ordinary days say nothing a question asks for, and are the same every time', () => {
    const asked = new Set(SAID_QUESTIONS.map((each) => each.conversation))
    const written = [...talks.values()].filter(({ talk }) => asked.has(talk.id))
    const ordinary = [...talks.values()].filter(({ talk }) => !asked.has(talk.id))
    expect(ordinary.length).toBeGreaterThan(written.length)
    // What the questions are about is said in the conversations written by hand alone: none
    // of their sentences is in an ordinary day, small talk apart.
    const said = (some: typeof written) =>
      new Set(some.flatMap(({ talk }) => talk.messages.map((message) => message.text)))
    const everyday = said(ordinary)
    const answers = SAID_QUESTIONS.flatMap((each) =>
      each.numbers.map((number) => talks.get(each.conversation)?.talk.messages[number - 1]?.text),
    )
    for (const answer of answers) expect(everyday.has(String(answer)), answer).toBe(false)
    // A fixed seed: the same messages at every run, so that two runs can be compared.
    expect(ordinary[0]?.talk.messages[0]?.text).toBe(
      evalAgents()[0]?.conversations[3]?.messages[0]?.text,
    )
    expect(
      new Set(ordinary.map(({ talk }) => talk.messages.map((m) => m.text).join('\n'))).size,
    ).toBe(ordinary.length)
  })

  test('every question names messages that are there, in a conversation of its Agent', () => {
    for (const each of SAID_QUESTIONS) {
      const found = talks.get(each.conversation)
      expect(found?.agent, each.ask).toBe(each.agent)
      expect(each.numbers.length, each.ask).toBeGreaterThan(0)
      for (const number of each.numbers) {
        expect(found?.talk.messages[number - 1]?.number, each.ask).toBe(number)
      }
    }
    expect(new Set(SAID_QUESTIONS.map((each) => each.ask)).size).toBe(SAID_QUESTIONS.length)
    // Enough of every kind for its share to say something.
    for (const kind of ['same words', 'other words', 'exact'] as const) {
      expect(SAID_QUESTIONS.filter((each) => each.kind === kind).length).toBeGreaterThanOrEqual(6)
    }
  })
})

describe('scoring', () => {
  test('the place of the first right message, and what the report says of them', () => {
    const asked = (numbers: number[]): SaidQuestion => ({
      agent: 'helper',
      ask: 'a question',
      kind: 'same words',
      conversation: 'c',
      numbers,
    })
    expect(saidPlace(asked([3, 4]), ['c#9', 'c#4', 'c#3'])).toBe(2)
    expect(saidPlace(asked([3]), ['d#3'])).toBeUndefined()
    expect(saidKey('c', 3)).toBe('c#3')
    const questions = [asked([1]), asked([5])]
    const lines = saidReport(
      questions,
      [
        {
          label: 'by words',
          found: [
            { keys: ['c#1'], ms: 1 },
            { keys: ['c#2', 'c#5'], ms: 3 },
          ],
        },
      ],
      {
        label: 'recall',
        found: [
          { keys: ['c#1'], ms: 0 },
          { keys: [], ms: 0 },
        ],
      },
    )
    expect(lines).toContain("over the 2 questions about what an Agent's conversations said")
    expect(lines).toMatch(/by words +50% +100% +100% +100% +3 ms\n/)
    expect(lines).toMatch(/recall +50% +50% +50% +0 ms$/)
  })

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
    // The line that answers, of the times its note was shown.
    const lined = [{ ...question(['a.md']), line: 'the line' }, question(['b.md'])]
    const other = { keys: ['b.md'], ms: 1 }
    const shown = report(lined, [
      { label: 'by words', found: [{ keys: ['a.md'], line: true, ms: 1 }, other] },
      { label: 'by meaning', found: [{ keys: ['x.md'], ms: 1 }, other] },
    ])
    expect(shown).toContain('shown by the hit of its note (1 questions;')
    expect(shown).toMatch(/by words +1 of 1\n/)
    expect(shown).toMatch(/by meaning +0 of 0\n/)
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
        expect(place(asked, (await index.search(asked)).keys), ask).toBe(1)
      }
    } finally {
      await index.close()
    }
  })

  test('a code said in a conversation finds its message, for the Agent whose it is alone', async () => {
    const agents = evalAgents()
    const index = await open({
      dbPath: join(root, 'said.sqlite'),
      method: 'keywords',
      teams: [],
      agents,
      models: {},
    })
    try {
      const asked = SAID_QUESTIONS.find((each) => each.ask === 'What is ARV-5531?')
      if (!asked) throw new Error('no question about ARV-5531')
      expect(saidPlace(asked, (await index.searchSaid(asked)).keys)).toBe(1)
      // The same question from another Agent finds nothing of that conversation.
      const other = agents.find((agent) => agent.id !== asked.agent)
      if (!other) throw new Error('the evaluation has one Agent only')
      const theirs = await index.searchSaid({ ...asked, agent: other.id })
      expect(theirs.keys.filter((key) => key.startsWith(asked.conversation))).toEqual([])
      // `recall`, asked the sentence in that conversation, lists the message too.
      const [listed] = await recalled(agents, [asked])
      expect(saidPlace(asked, listed?.keys ?? [])).toBe(1)
    } finally {
      await index.close()
    }
  })
})
