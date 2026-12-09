// What an installed Bazilion holds against the npm-shrinkwrap.json it carries
// (scripts/shrinkwrap.mjs): npm installs a package from its shrinkwrap when the registry says it
// has one, so every install and update of a release gets the tree that release was checked with.
// Used by the pack smoke test and the check after publishing.

import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/** Each package installed otherwise than the shrinkwrap says, one line each; none when it matches. */
export function notAsShrinkwrapped(packageDir) {
  const shrinkwrap = join(packageDir, 'npm-shrinkwrap.json')
  if (!existsSync(shrinkwrap)) return ['npm-shrinkwrap.json is not in the package']
  const differing = []
  for (const [path, entry] of Object.entries(
    JSON.parse(readFileSync(shrinkwrap, 'utf8')).packages,
  )) {
    if (path === '') continue
    const installed = join(packageDir, path, 'package.json')
    // An optional package is left out where it does not run (another system's native build).
    if (!existsSync(installed)) {
      if (!entry.optional) differing.push(`${path}: not installed`)
      continue
    }
    const { version } = JSON.parse(readFileSync(installed, 'utf8'))
    if (version !== entry.version) differing.push(`${path}: ${version}, not ${entry.version}`)
  }
  return differing
}
