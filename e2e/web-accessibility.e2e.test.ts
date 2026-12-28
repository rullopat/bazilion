// Every page passes the automatic accessibility checks, light and dark.

import { expect, test } from 'vitest'
import { accessibilityProblems } from './accessibility.ts'
import { open, pages, startWeb } from './web.ts'

startWeb()

test('every page passes the automatic accessibility checks, light and dark', async () => {
  const problems: string[] = []
  for (const dark of [false, true]) {
    const session = await open({ dark })
    for (const path of pages()) {
      await session.go(path)
      problems.push(...(await accessibilityProblems(session.page, `${dark ? 'dark ' : ''}${path}`)))
    }
    expect(session.problems).toEqual([])
  }
  expect(problems).toEqual([])
})
