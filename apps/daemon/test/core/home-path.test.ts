import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { expandTilde, tildePath } from '../../src/core/home-path.ts'
import { ownerHome } from '../fixtures/owner-home.ts'

const home = join(tmpdir(), 'mira')
beforeEach(() => ownerHome(home))
afterEach(() => {
  vi.unstubAllEnvs()
})

test('a folder of the owner’s home is told from ~, any other whole', () => {
  expect(tildePath(home)).toBe('~')
  expect(tildePath(join(home, '.bazilion', 'teams', 'shop'))).toBe('~/.bazilion/teams/shop')
  // Another account whose name starts the same, and a folder outside any home.
  expect(tildePath(join(`${home}-old`, 'site'))).toBe(join(`${home}-old`, 'site'))
  expect(tildePath(join(tmpdir(), 'site'))).toBe(join(tmpdir(), 'site'))
  // Written with `/`, as an Agent's commands write it on Windows too, it is the same folder.
  expect(tildePath(home.replaceAll(sep, '/'))).toBe('~')
  expect(tildePath(join(home, 'shop', 'site').replaceAll(sep, '/'))).toBe('~/shop/site')
  // A home folder given with a separator at its end is the same folder.
  ownerHome(`${home}${sep}`)
  expect(tildePath(join(home, 'site'))).toBe('~/site')
})

test('a path an Agent gives from ~ is the same folder, and nothing else changes', () => {
  expect(expandTilde('~')).toBe(home)
  expect(expandTilde('~/.bazilion/teams/shop')).toBe(join(home, '.bazilion', 'teams', 'shop'))
  for (const path of ['', 'menu.md', './~/menu.md', '~mira/menu.md', join(tmpdir(), 'menu.md')])
    expect(expandTilde(path)).toBe(path)
})
