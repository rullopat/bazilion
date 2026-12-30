import { existsSync, mkdirSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'

/**
 * Make the home when it is not there: for its owner alone (mode 700). Folders missing above it
 * are ordinary folders, made with the mode of any new one.
 */
export function makeHome(home: string): void {
  if (existsSync(home)) return
  mkdirSync(dirname(home), { recursive: true })
  try {
    mkdirSync(home, { mode: 0o700 })
  } catch (error) {
    // Made meanwhile by someone else.
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  }
}

export interface Paths {
  home: string
  db: string
  /**
   * Bootstrap auth file shared by the daemon and the CLI: `{token, remote?}`.
   * - `token` is the plaintext of the bootstrap web token. The daemon reads
   *   it once at startup to derive the encryption key for the `secrets`
   *   table (PBKDF2 over it) and to validate that it matches a row in
   *   `web_tokens` (so a corrupted file fails loudly). The CLI reads it as
   *   its loopback bearer.
   * - `remote` (set via `bazilion login`) is a CLI-only override pointing at
   *   a remote daemon. The local daemon ignores this field.
   */
  authFile: string
  profilesDir: string
  agentsDir: string
  skillsDir: string
  teamsDir: string
  /**
   * Every Team's memory, a folder each (`teamMemoryDir`): the notes its Agents keep with the
   * memory tools, and their search index. In the home rather than in the Team's folder, which may
   * be a project of the owner's: its Git repository is not the place for them, and a backup,
   * which keeps a linked Team as the link, takes them from here.
   */
  memoryDir: string
  /**
   * Where 0.94.0 to 0.100.0 kept the model files memory search ran on in Bazilion's own
   * process. Nothing is put there now: a start removes those files, and the folder with them.
   */
  modelsDir: string
  /**
   * Managed browser profiles, one owner-only slot per Agent. This sits
   * OUTSIDE both Agent inputs and Team workspaces so a browser
   * profile can never be mounted into a Docker sandbox or exposed
   * through Team file browsing. It may contain live site cookies/session
   * state and is excluded from backup/export.
   */
  browsersDir: string
  /**
   * Files on their way to a page (`browser_upload`): copies, one folder per upload, kept while
   * Bazilion holds the page that was given them by their path. Beside the browser profiles for
   * the same reason: nothing an Agent runs in a sandbox reaches them, and no backup takes them.
   */
  browserUploadsDir: string
  /** The database as it was before each schema upgrade, kept until the owner deletes it. */
  upgradesDir: string
  /** Saved results, a file each named by its id (`core/repos/results.ts`). */
  resultsDir: string
  /**
   * Files a turn's worker copied for `deliver_file`, one folder per delivery, until the daemon
   * saves them as results: inside `resultsDir`, so that saving one is a rename. Nothing an Agent
   * runs in a sandbox reaches them, and no backup takes them.
   */
  resultsIncomingDir: string
  profileDir(id: string): string
  agentDir(id: string): string
  skillDir(name: string): string
  teamDir(slug: string): string
  teamMemoryDir(teamId: string): string
  browserDir(agentId: string): string
}

export function resolvePaths(home?: string): Paths {
  const root = canonicalPath(
    resolve(home ?? process.env.BAZILION_HOME ?? join(homedir(), '.bazilion')),
  )
  return {
    home: root,
    db: join(root, 'bazilion.db'),
    authFile: join(root, 'auth.json'),
    profilesDir: join(root, 'profiles'),
    agentsDir: join(root, 'agents'),
    skillsDir: join(root, 'skills'),
    teamsDir: join(root, 'teams'),
    memoryDir: join(root, 'memory'),
    modelsDir: join(root, 'models'),
    browsersDir: join(root, 'browsers'),
    browserUploadsDir: join(root, 'browsers', 'uploads'),
    upgradesDir: join(root, 'upgrades'),
    resultsDir: join(root, 'results'),
    resultsIncomingDir: join(root, 'results', 'incoming'),
    profileDir(id) {
      return join(root, 'profiles', id)
    },
    agentDir(id) {
      return join(root, 'agents', id)
    },
    skillDir(name) {
      return join(root, 'skills', name)
    },
    teamDir(slug) {
      return join(root, 'teams', slug)
    },
    teamMemoryDir(teamId) {
      return join(root, 'memory', teamId)
    },
    browserDir(agentId) {
      return join(root, 'browsers', agentId)
    },
  }
}

/**
 * Resolve a path, the home root first of all, to its canonical realpath (following symlinks in
 * every existing segment; a not-yet-existing tail is kept). The daemon and the CLI
 * validate each other's absolute paths against their canonical form —
 * `realpathSync(dir) === dir` guards against symlink escapes — so a home
 * reached through a symlinked segment (macOS ships /tmp and /var as symlinks
 * to /private/…) would turn every derived path non-canonical and fail closed
 * on every worker spawn and session read. Resolving once, here,
 * makes every derived path canonical for the process lifetime.
 */
export function canonicalPath(root: string): string {
  let resolved = root
  const unresolvedTail: string[] = []
  while (true) {
    try {
      resolved = realpathSync(resolved)
      break
    } catch {
      const parent = dirname(resolved)
      if (parent === resolved) break // reached the filesystem root
      unresolvedTail.unshift(basename(resolved))
      resolved = parent
    }
  }
  return join(resolved, ...unresolvedTail)
}
