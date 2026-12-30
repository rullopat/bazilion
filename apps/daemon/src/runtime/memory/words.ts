// A search by words, as SQLite's full-text search (FTS5) is asked it. A query is words,
// "quoted phrases" and what to leave out after a `-`. A word also finds longer words that start
// with it; a word with a separator in it (`go-live`, `2026.4.10`) is found as the phrase its
// parts make, since the index splits text at every such separator.

/**
 * A query's parts: words and "quoted phrases" to find, and those after a `-` to leave out, each
 * as it is written (a phrase with its quotes, a left-out one with its `-`).
 */
export function queryParts(query: string): { positive: string[]; negative: string[] } {
  const positive: string[] = []
  const negative: string[] = []
  for (const match of query.matchAll(/(-?)("[^"]*"?|[^\s"]+)/g)) {
    const [, minus, body] = match
    if (!body || body === '"' || body === '""') continue
    // An unclosed quote runs to the end.
    const part = body.startsWith('"') && !body.endsWith('"') ? `${body}"` : body
    if (part === '""' || part === '-') continue
    if (minus) negative.push(`-${part}`)
    else positive.push(part)
  }
  return { positive, negative }
}

const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u
const CJK_RUN = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu

/**
 * Text as the index keeps it for the search by words. The tokenizer makes one word of a run of
 * Chinese, Japanese or Korean characters, which would be found only whole: each character is
 * set apart, and a query's run is searched as the phrase its characters make.
 */
export function wordsText(text: string): string {
  return text.replace(CJK_RUN, (run) => ` ${Array.from(run).join(' ')} `)
}

/** The parts the tokenizer makes of a term, which starts a new word at every separator. */
function tokens(term: string): string[] {
  return wordsText(term)
    .split(/[^\p{L}\p{N}'_]+/u)
    .map((part) => part.replace(/[^\p{L}\p{N}'_]/gu, '').toLowerCase())
    .filter(Boolean)
}

/** One part of a query as FTS5 matches it: a word and what starts with it, or a phrase. */
function matcher(part: string): string | undefined {
  const quoted = part.startsWith('"')
  const found = tokens(quoted ? part.slice(1, -1) : part)
  if (found.length === 0) return undefined
  // An apostrophe closes nothing inside FTS5's double quotes; a double quote is never a token.
  if (quoted || found.length > 1 || CJK.test(part)) return `"${found.join(' ')}"`
  return `"${found[0]}"*`
}

/** A query as the full-text index is asked it. */
export interface WordSearch {
  /** Notes that hold every word; absent when the query names nothing to find. */
  every?: string
  /** Notes that hold at least one of several words. */
  some?: string
  /** Notes that hold something the query leaves out. */
  without?: string
  /** The query without what it leaves out, as a model is asked it; absent when it is the query. */
  asked?: string
  /** Each word or phrase to find, by itself. */
  each: string[]
}

export function wordSearch(query: string): WordSearch {
  const { positive, negative } = queryParts(query)
  const wanted = positive.map(matcher).filter((each): each is string => each !== undefined)
  const unwanted = negative
    .map((part) => matcher(part.slice(1)))
    .filter((each): each is string => each !== undefined)
  const left = unwanted.length > 0 ? { without: `(${unwanted.join(' OR ')})` } : {}
  const asked = negative.length > 0 ? { asked: positive.join(' ') } : {}
  // FTS5's NOT needs something to take from: a query of exclusions alone finds nothing.
  if (wanted.length === 0) return { ...left, ...asked, each: [] }
  const without = unwanted.map((each) => ` NOT ${each}`).join('')
  return {
    every: `(${wanted.join(' AND ')})${without}`,
    ...(wanted.length > 1 ? { some: `(${wanted.join(' OR ')})${without}` } : {}),
    ...left,
    ...asked,
    each: wanted,
  }
}

/**
 * What a query looks for, as it would stand in a note: its words and phrases in lower case,
 * without what it leaves out and without the marks around a word (`WN-5503?`). The line of a
 * note that says most of them is the one a hit shows.
 */
export function shownWords(query: string): string[] {
  const words = queryParts(query)
    .positive.map((part) =>
      part
        .replace(/^"|"$/g, '')
        .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')
        .toLowerCase(),
    )
    .filter(Boolean)
  return [...new Set(words)]
}
