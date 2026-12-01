// A tab open across an upgrade learns from any response that the server runs another build.
import { afterEach, expect, test } from 'vitest'
import {
  _resetBuildForTest,
  BUILD_HEADER,
  isServerUpdated,
  noteServerBuild,
  PAGE_BUILD,
} from '../src/lib/build.ts'

afterEach(() => _resetBuildForTest())

/** An answer of the daemon as the web server passes it on: not to be kept, unless said. */
const answer = (build: string | null, keeping = 'no-store') =>
  new Headers({ 'cache-control': keeping, ...(build === null ? {} : { [BUILD_HEADER]: build }) })

test('only a build other than the page’s marks it out of date', () => {
  // Unit tests run without Vite's define: the page is the development build.
  expect(PAGE_BUILD).toBe('dev')
  noteServerBuild(answer(null))
  noteServerBuild(answer('dev'))
  expect(isServerUpdated()).toBe(false)
  noteServerBuild(answer('2026-11-27T19:30:00.000Z'))
  expect(isServerUpdated()).toBe(true)
})

test('an answer the browser kept says nothing about which build answers now', () => {
  // The start of a saved file, kept for an hour: after an upgrade the page of the new build reads
  // the build before in it.
  noteServerBuild(answer('the build before', 'private, max-age=3600'))
  noteServerBuild(new Headers({ [BUILD_HEADER]: 'the build before' }))
  // Not a word inside another one.
  noteServerBuild(answer('the build before', 'private, max-age=3600, x-no-store-here'))
  expect(isServerUpdated()).toBe(false)
  noteServerBuild(answer('the build after', 'private, No-Store'))
  expect(isServerUpdated()).toBe(true)
})
