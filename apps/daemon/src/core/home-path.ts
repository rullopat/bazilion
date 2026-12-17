// The owner's home folder as `~`, the way a shell writes it. An Agent is told this computer's
// folders so (its prompt, what a tool says of itself): whole, they name the owner's account, and
// every request to a model carries them. What takes a path from an Agent takes `~` back, as its
// commands' shell and Pi's own file tools do.

import { homedir } from 'node:os'
import { join, resolve, sep } from 'node:path'

/** A path of this computer as an Agent is told it: `~/…` inside the owner's home folder. */
export function tildePath(path: string): string {
  const home = resolve(homedir())
  // Windows takes `/` between a path's parts too, and an Agent's commands write it so there.
  const native = sep === '\\' ? path.replaceAll('/', sep) : path
  if (native === home) return '~'
  // With `/` on Windows too: an Agent's commands run in bash there.
  return native.startsWith(`${home}${sep}`)
    ? `~/${native.slice(home.length + 1).replaceAll(sep, '/')}`
    : path
}

/** A path as an Agent gives it, with the owner's home folder in place of a leading `~`. */
export function expandTilde(path: string): string {
  if (path === '~') return homedir()
  const inHome = path.startsWith('~/') || (sep === '\\' && path.startsWith('~\\'))
  return inHome ? join(homedir(), path.slice(2)) : path
}
