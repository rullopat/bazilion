// Every page in a real browser renders without a page error, a console error or a failed request, in
// another language and time zone too, where the server's clock and the browser's differ; and the
// keyboard reaches the controls.

import { expect as pw } from '@playwright/test'
import { expect, test } from 'vitest'
import { FOCUSED, ids, open, pages, startWeb } from './web.ts'

startWeb()

test('every page renders without errors', async () => {
  const session = await open()
  for (const path of pages()) {
    await session.go(path)
    await pw(session.page.locator('main')).toBeVisible()
  }
  expect(session.problems).toEqual([])
})

test('every page renders without errors in another language and time zone', async () => {
  // Times written on the server in its zone and again in the browser in another: React #418.
  const session = await open({ locale: 'de-DE', timezoneId: 'Pacific/Auckland' })
  for (const path of pages()) await session.go(path)
  expect(session.problems).toEqual([])
})

test('the keyboard reaches the controls of the main pages, and each shows it has the focus', async () => {
  const session = await open()
  const unmarked: string[] = []
  const left: string[] = []
  const paths = ['/', `/?agent=${ids.mira}`, '/usage', '/attention', '/agents', '/config']
  for (const path of [...paths, '/config/you?open=about-you']) {
    await session.go(path)
    await session.page.locator('body').click({ position: { x: 1, y: 1 } })
    const seen = new Set<string>()
    let inEditor: string | null = null
    for (let step = 0; step < 80; step++) {
      // Out of a Markdown editor's text: Escape, then Tab.
      if (inEditor) await session.page.keyboard.press('Escape')
      await session.page.keyboard.press('Tab')
      const focused = (await session.page.evaluate(FOCUSED)) as {
        key: string
        name: string
        marked: boolean
        editor: boolean
      } | null
      if (inEditor && focused && !focused.editor) left.push(`${path}: ${inEditor}`)
      inEditor = focused?.editor ? focused.name : null
      if (!focused || seen.has(focused.key)) break
      seen.add(focused.key)
      if (!focused.marked) unmarked.push(`${path}: ${focused.name}`)
    }
    expect(seen.size, path).toBeGreaterThan(3)
  }
  expect(unmarked).toEqual([])
  // About you's text was reached, and left.
  expect(left.filter((entry) => entry.startsWith('/config/you?open=about-you: '))).toHaveLength(1)
  expect(session.problems).toEqual([])
})
