// Updating Bazilion (BAZ-113): what `GET /api/update` answers, and what the daemon and the process
// that started it tell each other. The daemon knows which release is out and waits for running
// turns; the process that started it (`bazilion dashboard`) installs the release, starts it and
// puts the previous one back when it does not start.

/**
 * A daemon that ends with this status asks whoever started it to install the release named in
 * the home's `update.json`, then start Bazilion again. 75 is EX_TEMPFAIL in sysexits.h ("try
 * again"), which nothing else in Bazilion exits with.
 */
export const UPDATE_EXIT_CODE = 75

/** The file in the home that the daemon and the process that started it pass the update through. */
export const UPDATE_FILE = 'update.json'

/** Where the release notes are. */
export const WHATS_NEW_URL = 'https://bazilion.com/docs/whats-new/'

/**
 * How this Bazilion is updated, as the process that started the daemon found it. It reaches the
 * daemon as JSON in `BAZILION_UPDATER`; a daemon started some other way has none.
 */
export interface Updater {
  /** Whoever started the daemon installs a release and starts Bazilion again by itself. */
  inPlace: boolean
  /** When it does not: why, as a sentence. */
  why?: string
  /** The command that updates this install by hand. */
  command?: string
}

/** `waiting`: for running turns to finish; `restarting`: the daemon is stopping for the update. */
export type UpdatePhase = 'idle' | 'waiting' | 'restarting'

/** How the last update went. */
export interface UpdateOutcome {
  from: string
  to: string
  /** When it ended, in milliseconds. */
  at: number
  ok: boolean
  /** What happened, in a sentence. */
  message: string
  /** The last lines of what the install or the new release said, when it failed. */
  detail?: string
}

/** `GET /api/update`, and the live feed's `update` event. */
export interface UpdateStatus {
  /**
   * Grows with every change the daemon makes to what is below, and from one daemon to the next:
   * an answer with a lower one than the last seen is older, and to be left aside.
   */
  revision: number
  /** The release this daemon is. */
  current: string
  /** The newest release the last check found; null before the first answer. */
  latest: string | null
  /** `latest` is newer than `current`. */
  available: boolean
  /** Bazilion looks for new releases by itself (the BAZILION_UPDATE_CHECK setting). */
  checks: boolean
  /** The daemon's own environment sets BAZILION_UPDATE_CHECK, so the stored setting has no say. */
  checksFromEnvironment: boolean
  /** When the last check ended, in milliseconds; null before the first. */
  checkedAt: number | null
  /** Why the last check found nothing out, when it failed. */
  checkError: string | null
  /** The newest release needs a Node.js this install does not have: what it asks for. */
  needsNode: string | null
  updater: Updater
  phase: UpdatePhase
  /** The release being installed, while `phase` is not `idle`. */
  target: string | null
  /** What runs now: the update waits for the turns, and stops the jobs. */
  running: { turns: number; jobs: number }
  /** The last update's outcome, until it is dismissed. */
  last: UpdateOutcome | null
  whatsNew: string
}

/** `POST /api/update`: the release the person was shown, so a newer one is not installed unseen. */
export interface StartUpdateRequest {
  version: string
}

/**
 * `update.json` in the home. The daemon writes `requested` and ends with UPDATE_EXIT_CODE; the
 * process that started it goes through the next states, and the daemon that then starts reads
 * how it went. `seen` is set once the person has dismissed the outcome.
 */
export interface UpdateFile {
  from: string
  to: string
  requestedAt: number
  state: 'requested' | 'installing' | 'starting' | 'done' | 'failed'
  finishedAt?: number
  message?: string
  detail?: string
  seen?: boolean
}

const RELEASE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/

/** A release version as Bazilion publishes them: three numbers, nothing after. */
export function isReleaseVersion(text: unknown): text is string {
  return typeof text === 'string' && RELEASE.test(text)
}

/** Negative when release `a` is older than `b`, positive when newer, 0 when the same. */
export function compareReleases(a: string, b: string): number {
  const left = RELEASE.exec(a)
  const right = RELEASE.exec(b)
  if (!left || !right) throw new Error(`not a release version: ${left ? b : a}`)
  for (const part of [1, 2, 3]) {
    const difference = Number(left[part]) - Number(right[part])
    if (difference !== 0) return difference
  }
  return 0
}

/**
 * Whether a Node.js version is one a release accepts. Bazilion's `engines.node` has always been
 * one caret range (`^26.12.1`); a range written another way is not understood, and counts as not
 * accepted, so that the update is left to the installer, which brings its own Node.js.
 */
export function nodeSatisfies(node: string, range: string): boolean {
  const wanted = /^\^(\d+)\.(\d+)\.(\d+)$/.exec(range.trim())
  const have = RELEASE.exec(node)
  if (!wanted || !have) return false
  const [major, minor, patch] = [1, 2, 3].map((part) => Number(have[part])) as [
    number,
    number,
    number,
  ]
  const [wantMajor, wantMinor, wantPatch] = [1, 2, 3].map((part) => Number(wanted[part])) as [
    number,
    number,
    number,
  ]
  return major === wantMajor && (minor > wantMinor || (minor === wantMinor && patch >= wantPatch))
}

/** The Updater in a BAZILION_UPDATER value; null when there is none or it cannot be read. */
export function parseUpdater(raw: string | undefined): Updater | null {
  if (!raw) return null
  try {
    const value = JSON.parse(raw) as Partial<Updater> | null
    if (!value || typeof value.inPlace !== 'boolean') return null
    return {
      inPlace: value.inPlace,
      ...(typeof value.why === 'string' ? { why: value.why } : {}),
      ...(typeof value.command === 'string' ? { command: value.command } : {}),
    }
  } catch {
    return null
  }
}

/** Whether a parsed `update.json` has the shape above. */
export function isUpdateFile(value: unknown): value is UpdateFile {
  if (!value || typeof value !== 'object') return false
  const file = value as Record<string, unknown>
  return (
    isReleaseVersion(file.from) &&
    isReleaseVersion(file.to) &&
    typeof file.requestedAt === 'number' &&
    typeof file.state === 'string' &&
    ['requested', 'installing', 'starting', 'done', 'failed'].includes(file.state)
  )
}
