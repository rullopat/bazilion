import { closeSync, existsSync, realpathSync } from 'node:fs'
import { basename, isAbsolute, join, posix, resolve } from 'node:path'
import { type AgentFile, mimeTypeOf, type SentFile } from '@bazilion/api-types'
import { expandTilde } from '../core/home-path.ts'
import { isContained, openContainedFile } from './safe-files.ts'
import { CONTAINER_WORKSPACE } from './shell/docker.ts'
import { SANDBOX_INPUTS_DIR, SANDBOX_MEMORY_DIR } from './shell/tooling.ts'

// A file an Agent names (a path in its reply, a file the owner sent it), found as its file tools
// reach it: in its Team's workspace, its Team's memory or its uploads, and nowhere else. The name
// is the one the Agent used: relative to its working folder, a path on this computer (whole, or
// from `~` as it is told its folders), or a container path (/workspace, /memory, /inputs) of a
// turn in Docker, whichever way that turn ran. Links are followed, and one that leads out of those
// folders leads nowhere. No database: the worker finds them too.

/** Where an Agent's files are. */
export interface AgentFilePlaces {
  /** The Team's workspace (`team.path`, which may be a link). */
  workspace: string
  /** The Team's memory (`team.memoryPath`). */
  memory: string
  /** The Agent's uploads. */
  uploads: string
  /**
   * The Team's coding folder inside the workspace, where a turn in Docker works ('.' for none);
   * given only while turns run in Docker.
   */
  cwd?: string
}

export function agentFilePlaces(
  agent: { team: { path: string; memoryPath: string }; agent: { dir: string } },
  cwd?: string,
): AgentFilePlaces {
  return {
    workspace: agent.team.path,
    memory: agent.team.memoryPath,
    uploads: join(agent.agent.dir, 'uploads'),
    ...(cwd ? { cwd } : {}),
  }
}

function folders(places: AgentFilePlaces): { container: string; host: string }[] {
  return [
    { container: CONTAINER_WORKSPACE, host: places.workspace },
    { container: SANDBOX_MEMORY_DIR, host: places.memory },
    { container: SANDBOX_INPUTS_DIR, host: places.uploads },
  ]
}

/** Whether a host path is one of the folders' own or inside one, by its letters alone. */
function within(places: AgentFilePlaces, path: string): boolean {
  return folders(places).some(({ host }) => {
    const own = [resolve(host)]
    try {
      own.push(realpathSync(host))
    } catch {}
    return own.some((folder) => isContained(folder, path))
  })
}

/** The host paths a name may mean, the likeliest first. */
function candidates(places: AgentFilePlaces, named: string): string[] {
  const path = expandTilde(named.trim())
  if (!path || path.includes('\0')) return []
  for (const folder of folders(places)) {
    if (path === folder.container || path.startsWith(`${folder.container}/`)) {
      const rest = posix.relative(folder.container, posix.normalize(path))
      if (rest.startsWith('..')) return []
      return [rest ? join(folder.host, ...rest.split('/')) : folder.host]
    }
  }
  // A path anywhere else on this computer is never looked at: a name in a reply is no reason to
  // reach a disk that may hang or mount.
  if (isAbsolute(path)) return within(places, resolve(path)) ? [resolve(path)] : []
  // Relative to where the turn worked: the Team's coding folder for a turn in Docker, the
  // workspace on this computer; the workspace too for a path that is not in that folder.
  const own = [resolve(places.workspace, path)]
  if (places.cwd && places.cwd !== '.') {
    own.unshift(resolve(places.workspace, ...places.cwd.split('/'), path))
  }
  return own
}

/** The real folder of the Agent's that a host path leads into, links followed. */
function rootOf(places: AgentFilePlaces, host: string): string | null {
  let target: string
  try {
    target = realpathSync(host)
  } catch {
    return null
  }
  for (const folder of folders(places)) {
    try {
      const real = realpathSync(folder.host)
      if (isContained(real, target)) return real
    } catch {}
  }
  return null
}

/**
 * The file an Agent names, opened to be read (the caller closes `fd`), or null when it is not a
 * regular file of its workspace, its memory or its uploads, links resolved.
 */
export function openNamedFile(
  places: AgentFilePlaces,
  named: string,
): { file: AgentFile; fd: number; size: number } | null {
  for (const host of candidates(places, named)) {
    if (!existsSync(host)) continue
    const root = rootOf(places, host)
    if (!root) return null
    try {
      const { fd, size } = openContainedFile(host, root)
      const name = basename(host)
      return {
        file: { path: named, name, byteLength: size, mimeType: mimeTypeOf(name) },
        fd,
        size,
      }
    } catch {
      return null
    }
  }
  return null
}

/** What the file an Agent names is, or null when it is none of its files. */
export function findNamedFile(places: AgentFilePlaces, named: string): AgentFile | null {
  const opened = openNamedFile(places, named)
  if (!opened) return null
  closeSync(opened.fd)
  return opened.file
}

/**
 * A finder for a conversation's history: each name is looked up once, and only names that look
 * like a file's (a name with an ending, or a path).
 */
export function namedFileFinder(places: AgentFilePlaces): (named: string) => AgentFile | null {
  const found = new Map<string, AgentFile | null>()
  return (named) => {
    if (!found.has(named)) found.set(named, findNamedFile(places, named))
    return found.get(named) ?? null
  }
}

/**
 * A path or a file name, as a reply writes one: `report.pdf`, `out/q3.csv`, `/workspace/a.md`,
 * `~/.bazilion/teams/shop/plan.md`.
 */
const PATH_LIKE =
  /^(?:\.{0,2}\/)?(?:\.?[\w@+~-][\w.@+~-]*\/)*[\w@+~-][\w.@+~-]*\.[A-Za-z0-9]{1,10}$/
/** The same, with spaces: a Markdown link's target is a whole path, whatever it holds. */
const LINKED_PATH =
  /^(?:\.{0,2}\/)?(?:\.?[\w@+~-][\w.@+~ -]*\/)*[\w@+~-][\w.@+~ -]*\.[A-Za-z0-9]{1,10}$/

/**
 * The strings of a reply that may name a file of the Agent's: code spans, the targets of
 * Markdown links that are no web address, and words that look like a path or a file name.
 */
export function namedInText(text: string): string[] {
  const named = new Set<string>()
  const take = (value: string, shape = PATH_LIKE) => {
    const path = value.trim()
    if (path.length > 0 && path.length <= 1024 && shape.test(path)) named.add(path)
  }
  for (const [, code] of text.matchAll(/`([^`\n]+)`/g)) take(code ?? '')
  for (const [, target] of text.matchAll(/\]\(([^)\s]+)\)/g)) {
    if (!target || /^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('#')) continue
    try {
      take(decodeURIComponent(target), LINKED_PATH)
    } catch {
      // A target that is no valid address names nothing.
    }
  }
  // Words outside code: a path ends at a space, a quote or a bracket, and loses the full stop
  // or comma that ends its sentence.
  const prose = text.replace(/```[\s\S]*?```/g, ' ').replace(/`[^`\n]*`/g, ' ')
  for (const [word] of prose.matchAll(/[^\s"'()<>[\]{}`*|]+/g)) take(word.replace(/[.,;:!?]+$/, ''))
  return [...named]
}

/** The note a turn adds for each file the owner sent (`lib/attachments.ts`). */
const SENT_NOTE = /^\[file saved to (.+) \(([^,()]+), [^()]+\) — open it with your tools\]$/gm

/**
 * The files the owner sent with a message, from the notes the turn added to it, and the message
 * without them: the owner wrote the message, the notes are for the Agent.
 */
export function sentFiles(content: string): { files: SentFile[]; content: string } {
  const files: SentFile[] = []
  for (const [note, path, mimeType] of content.matchAll(SENT_NOTE)) {
    if (!path || !mimeType) continue
    // Saved as `<8 hex>-<name>`, so that two of the same name stay two.
    const name = basename(path).replace(/^[0-9a-f]{8}-/, '')
    files.push({
      path,
      note,
      name,
      mimeType: mimeType === 'unknown' ? mimeTypeOf(name) : mimeType,
    })
  }
  if (files.length === 0) return { files, content }
  return { files, content: content.replace(SENT_NOTE, '').trimEnd() }
}
