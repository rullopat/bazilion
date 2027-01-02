// Every page passes the automatic accessibility checks, light and dark, in a window and on a
// phone: a narrow page hides words and folds parts away, and what is left must still be named
// and within a keyboard's reach.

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

// A test for each theme: the two walks together take as long as the one above.
for (const dark of [false, true]) {
  test(`every page passes them on a phone too, ${dark ? 'dark' : 'light'}`, async () => {
    const problems: string[] = []
    const session = await open({ width: 390, height: 844, touch: true, dark })
    for (const path of pages()) {
      await session.go(path)
      problems.push(
        ...(await accessibilityProblems(session.page, `${dark ? 'dark ' : ''}phone ${path}`)),
      )
    }
    expect(session.problems).toEqual([])
    expect(problems).toEqual([])
  })
}
