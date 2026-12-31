// How a search did on the evaluation's questions: where the first right note stood among the
// notes it showed, and how long it took.

import { type SaidQuestion, saidKey } from './conversations.ts'
import { KINDS, type Kind, type Question } from './questions.ts'

/** How many notes a search shows, as `memory_search` does when no limit is given. */
export const SHOWN = 10

/** What one search showed for one question. */
export interface Found {
  /** The keys of the notes shown, the best first. */
  keys: readonly string[]
  /** The reranker's score of each note shown (how sure it is that the note answers), when it ran. */
  scores?: readonly number[]
  /**
   * For a question that one line of a long note answers, when that note is among those shown:
   * whether what is shown of it holds the line.
   */
  line?: boolean
  ms: number
}

/**
 * Whether the reranker says of every note shown that it does not answer the question. Its score
 * is how likely it holds a note to answer, so under one half it says no.
 */
export const saysNothing = (found: Found) => found.scores?.every((score) => score < 0.5) ?? false

const plain = (key: string) => key.replace(/\.md$/, '')

/** Where the first note that answers the question stands, counted from 1; nothing when none does. */
export function place(question: Question, keys: readonly string[]): number | undefined {
  const right = new Set(question.notes.map(plain))
  const at = keys.slice(0, SHOWN).findIndex((key) => right.has(plain(key)))
  return at < 0 ? undefined : at + 1
}

export interface Summary {
  /** The questions some note answers. */
  asked: number
  /** Of those, how many had a right note first, among the first three, among the ten shown. */
  first: number
  three: number
  ten: number
}

/** The questions that some note answers, with what a search showed for each. */
export function summarize(
  questions: readonly Question[],
  found: readonly Found[],
  only: (question: Question) => boolean = () => true,
): Summary {
  const summary: Summary = { asked: 0, first: 0, three: 0, ten: 0 }
  questions.forEach((question, at) => {
    if (question.notes.length === 0 || !only(question)) return
    summary.asked += 1
    const where = place(question, found[at]?.keys ?? [])
    if (where === undefined) return
    if (where === 1) summary.first += 1
    if (where <= 3) summary.three += 1
    summary.ten += 1
  })
  return summary
}

/** The middle one of the times. */
export function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)] ?? 0
}

const percent = (part: number, whole: number) =>
  whole === 0 ? '   –' : `${Math.round((part / whole) * 100)}%`.padStart(4)

function table(rows: readonly (readonly string[])[]): string {
  const widths = (rows[0] ?? []).map((_, column) =>
    Math.max(...rows.map((row) => (row[column] ?? '').length)),
  )
  return rows
    .map((row) =>
      row
        .map((cell, column) =>
          column === 0 ? cell.padEnd(widths[column] ?? 0) : cell.padStart(widths[column] ?? 0),
        )
        .join('  ')
        .trimEnd(),
    )
    .join('\n')
}

/** One search's results over every question. */
export interface Run {
  label: string
  found: readonly Found[]
}

/**
 * Where the note is that answers a question: one of many that look alike (a walk report, a
 * month's minutes), one line of a long note (a year's log), or a note of its own.
 */
export type Where = 'one of many alike' | 'a line of a long note' | 'a note of its own'

export const WHERES: readonly Where[] = [
  'a note of its own',
  'one of many alike',
  'a line of a long note',
]

export function whereOf(question: Question): Where | undefined {
  if (question.notes.length === 0) return undefined
  if (question.notes.every((key) => key.startsWith('log/'))) return 'a line of a long note'
  if (question.notes.every((key) => /^(reports|minutes)\//.test(key))) return 'one of many alike'
  return 'a note of its own'
}

/** What the runs found, as the lines the command prints. */
export function report(questions: readonly Question[], runs: readonly Run[]): string {
  const answered = questions.filter((question) => question.notes.length > 0)
  const overall = [
    ['', 'first', 'first three', 'among the ten', 'a search', 'the first search'],
    ...runs.map((run) => {
      const all = summarize(questions, run.found)
      return [
        run.label,
        percent(all.first, all.asked),
        percent(all.three, all.asked),
        percent(all.ten, all.asked),
        `${median(run.found.map((each) => each.ms))} ms`,
        `${run.found[0]?.ms ?? 0} ms`,
      ]
    }),
  ]
  const kinds = KINDS.filter((kind) => kind !== 'nothing')
  const count = (kind: Kind) => answered.filter((question) => question.kind === kind).length
  const byKind = [
    ['', ...kinds.map((kind) => `${kind} (${count(kind)})`)],
    ...runs.map((run) => [
      run.label,
      ...kinds.map((kind) => {
        const part = summarize(questions, run.found, (question) => question.kind === kind)
        return `${percent(part.first, part.asked)} /${percent(part.ten, part.asked)}`
      }),
    ]),
  ]
  const byWhere = [
    [
      '',
      ...WHERES.map(
        (where) =>
          `${where} (${answered.filter((question) => whereOf(question) === where).length})`,
      ),
    ],
    ...runs.map((run) => [
      run.label,
      ...WHERES.map((where) => {
        const part = summarize(questions, run.found, (question) => whereOf(question) === where)
        return `${percent(part.first, part.asked)} /${percent(part.ten, part.asked)}`
      }),
    ]),
  ]
  const nothing = questions
    .map((question, at) => ({ question, at }))
    .filter(({ question }) => question.notes.length === 0)
  // A search always shows the notes nearest to the question. Only a reranker says how near.
  const judged = runs
    .filter((run) => run.found.some((each) => each.scores !== undefined))
    .map((run) => {
      const none = nothing.filter(({ at }) => saysNothing(run.found[at] ?? { keys: [], ms: 0 }))
      const wrongly = questions.filter(
        (question, at) =>
          question.notes.length > 0 && saysNothing(run.found[at] ?? { keys: [], ms: 0 }),
      )
      return `${run.label}: ${none.length} of ${nothing.length}, and wrongly for ${wrongly.length} of the ${answered.length} others`
    })
  // A hit says where in its note it was found. For a long note that is what an Agent reads.
  const lines = questions.filter((question) => question.line !== undefined).length
  const shown = runs.map((run) => {
    const hits = run.found.filter((each) => each.line !== undefined)
    return [run.label, `${hits.filter((each) => each.line).length} of ${hits.length}`]
  })
  return [
    `The right note, over the ${answered.length} questions that a note answers:`,
    table(overall),
    '',
    'By how the question stands to its note (first / among the ten):',
    table(byKind),
    '',
    'By where the answer is (first / among the ten):',
    table(byWhere),
    '',
    ...(lines > 0
      ? [
          `The line that answers, shown by the hit of its note (${lines} questions; of the times the note was among the ten):`,
          table(shown),
          '',
        ]
      : []),
    `For the ${nothing.length} questions that nothing answers every search shows notes all the same.`,
    ...(judged.length > 0
      ? ['Where the reranker says that none of the notes shown answers:', ...judged]
      : []),
  ].join('\n')
}

/** How many messages `recall` lists at most. */
export const RECALL_LISTED = 12

/** Where the first message that answers stands among those found, counted from 1. */
export function saidPlace(question: SaidQuestion, keys: readonly string[]): number | undefined {
  const right = new Set(question.numbers.map((number) => saidKey(question.conversation, number)))
  const at = keys.findIndex((key) => right.has(key))
  return at < 0 ? undefined : at + 1
}

/**
 * What the runs found of what conversations said, as the lines the command prints: for each
 * way, how often the message that answers is first, among the first three, among the first
 * five and among the ten `memory_search` shows.
 */
export function saidReport(
  questions: readonly SaidQuestion[],
  runs: readonly Run[],
  recall?: Run,
): string {
  const within = (
    run: Run,
    most: number,
    only: (question: SaidQuestion) => boolean = () => true,
  ) => {
    const asked = questions.filter(only).length
    const found = questions.filter((question, at) => {
      if (!only(question)) return false
      const where = saidPlace(question, run.found[at]?.keys ?? [])
      return where !== undefined && where <= most
    }).length
    return percent(found, asked)
  }
  const overall = [
    ['', 'first', 'first three', 'first five', 'among the ten', 'a search'],
    ...runs.map((run) => [
      run.label,
      within(run, 1),
      within(run, 3),
      within(run, 5),
      within(run, SHOWN),
      `${median(run.found.map((each) => each.ms))} ms`,
    ]),
  ]
  const kinds = KINDS.filter((kind) => questions.some((question) => question.kind === kind))
  const byKind = [
    [
      '',
      ...kinds.map(
        (kind) => `${kind} (${questions.filter((question) => question.kind === kind).length})`,
      ),
    ],
    ...runs.map((run) => [
      run.label,
      ...kinds.map((kind) => {
        const only = (question: SaidQuestion) => question.kind === kind
        return `${within(run, 1, only)} /${within(run, SHOWN, only)}`
      }),
    ]),
  ]
  return [
    `The right message, over the ${questions.length} questions about what an Agent's conversations said:`,
    table(overall),
    '',
    'By how the question stands to the message (first / among the ten):',
    table(byKind),
    ...(recall
      ? [
          '',
          `\`recall\` asked each question as it is written, in the conversation that holds the answer (it lists ${RECALL_LISTED} at most):`,
          table([
            ['', 'first', 'first three', 'among those listed', 'a search'],
            [
              recall.label,
              within(recall, 1),
              within(recall, 3),
              within(recall, RECALL_LISTED),
              `${median(recall.found.map((each) => each.ms))} ms`,
            ],
          ]),
        ]
      : []),
  ].join('\n')
}
