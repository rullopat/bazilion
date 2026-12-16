import { DomainError } from '../errors.ts'
import { windowsNameProblem } from '../windows-names.ts'

const SLUG = /^[a-z0-9][a-z0-9-]*$/

export function validateSlug(s: string): void {
  if (!SLUG.test(s)) {
    throw new DomainError(
      400,
      `invalid slug "${s}": must match /^[a-z0-9][a-z0-9-]*$/ (lowercase letters, digits, hyphens; must start with letter or digit)`,
    )
  }
  // It names a folder in the home.
  const problem = windowsNameProblem(s)
  if (problem) throw new DomainError(400, `invalid slug "${s}": ${problem}`)
}

/** A template's name, trimmed; a blank one is refused (leaving the name out gives the id). */
export function templateName(value: string): string {
  const name = value.trim()
  if (!name) throw new DomainError(400, 'A template needs a name')
  return name
}
