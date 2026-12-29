// Corners come in one family, which styles.css names. The theme has no other size, so a class
// outside the family would draw a square corner and say nothing: it is caught here instead.
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { expect, test } from 'vitest'

const SOURCE = join(import.meta.dirname, '../src')
/** The sizes that have a name, and the two that need none. */
const NAMED = ['sm', 'md', 'lg', 'full', 'none']
/** The largest corner written in pixels: a part of a box (one corner of a message), a small mark. */
const BOX = 10

const files = (folder: string): string[] =>
  readdirSync(folder, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? files(join(folder, entry.name))
      : /\.(tsx?|css)$/.test(entry.name)
        ? [join(folder, entry.name)]
        : [],
  )

/** Whether a corner's size is one the family has: a name, or pixels no larger than a box's. */
function inFamily(size: string | undefined): boolean {
  if (size === undefined) return false
  if (NAMED.includes(size)) return true
  const written = /^\[(.+)\]$/.exec(size)?.[1]
  if (written === undefined) return false
  if (written === 'inherit') return true
  return written
    .split('_')
    .every((part) => /^\d+px$/.test(part) && Number.parseInt(part, 10) <= BOX)
}

test('every corner class is one of the family', () => {
  const outside: string[] = []
  for (const file of files(SOURCE)) {
    readFileSync(file, 'utf8')
      .split('\n')
      .forEach((line, index) => {
        // A class, with or without the side it rounds: rounded-lg, rounded-t-[4px], rounded.
        for (const match of line.matchAll(
          /(?<![\w-])rounded(?:-(?:[trblse]{1,2}))?(?:-(\[[^\]]*\]|[a-z0-9]+))?(?![\w-])/g,
        )) {
          if (!inFamily(match[1])) {
            outside.push(`${relative(SOURCE, file)}:${index + 1} ${match[0]}`)
          }
        }
      })
  }
  expect(outside).toEqual([])
})

test('the styles round by the family too', () => {
  const styles = readFileSync(join(SOURCE, 'styles.css'), 'utf8')
  const outside = [...styles.matchAll(/border-radius:\s*([^;]+);/g)]
    .map((match) => (match[1] ?? '').trim())
    .filter((value) => {
      if (value === '0' || value === 'inherit') return false
      if (/^var\(--radius-(sm|md|lg)(, \d+px)?\)$/.test(value)) return false
      return !(/^\d+px$/.test(value) && Number.parseInt(value, 10) <= BOX)
    })
  expect(outside).toEqual([])
  // No other size has a name.
  const named = [...styles.matchAll(/--radius-([a-z0-9]+):/g)].map((match) => match[1])
  expect([...new Set(named)].sort()).toEqual(['lg', 'md', 'sm'])
})
