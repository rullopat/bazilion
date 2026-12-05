// What the web UI does for one interaction, measured in the page: the components React draws
// (overall, and inside the parts of the page a test names), the Markdown it parses, how long each
// key or click took to show, and how long the page was blocked. The counts are the same on every
// computer, so tests assert on them; the times depend on the computer, and are reported.
//
// Drawing is counted through the hook React offers its developer tools: after each commit it
// passes the tree, and PerformedWork (flag 1) marks the components whose render ran in it. What
// React left alone is the tree of the commit before (a fiber whose child is its alternate's
// child), and nothing in it was drawn. Markdown is counted where DOMPurify reads what marked made,
// through DOMParser.

import { appendFileSync } from 'node:fs'
import type { BrowserContext, Page } from 'playwright'
import { expect } from 'vitest'

const PROBE = `(() => {
  const perf = {
    watch: [],
    drawn: 0,
    within: {},
    rebuilt: {},
    parsed: 0,
    frames: [],
    events: new Map(),
    lastCommit: 0,
    most: {},
    heard: [],
  }
  window.__perf = perf
  const walk = (fiber, inside) => {
    for (let child = fiber.child; child; child = child.sibling) {
      let here = inside
      if (child.tag === 5 && perf.watch.length > 0) {
        for (const selector of perf.watch)
          if (!here.includes(selector) && child.stateNode.matches(selector)) here = [...here, selector]
      }
      if (child.flags & 1) {
        perf.drawn++
        for (const selector of here) perf.within[selector] = (perf.within[selector] ?? 0) + 1
      }
      // An element made again by a render above it (its props are a new object), or a new one.
      if ((child.tag === 5 || child.tag === 6) && (!child.alternate || child.memoizedProps !== child.alternate.memoizedProps))
        for (const selector of here) perf.rebuilt[selector] = (perf.rebuilt[selector] ?? 0) + 1
      if (child.alternate && child.child === child.alternate.child) continue
      walk(child, here)
    }
  }
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    supportsFiber: true,
    isDisabled: false,
    renderers: new Map(),
    inject: () => 1,
    onCommitFiberRoot: (_id, root) => {
      perf.lastCommit = performance.now()
      const before = { ...perf.within }
      walk(root.current, [])
      for (const selector of Object.keys(perf.within)) {
        const now = perf.within[selector] - (before[selector] ?? 0)
        if (now > (perf.most[selector] ?? 0)) perf.most[selector] = now
      }
    },
    onPostCommitFiberRoot() {},
    onCommitFiberUnmount() {},
    setStrictMode() {},
  }
  // What the live feed tells the page of each Agent, as it arrives.
  const Source = window.EventSource
  window.EventSource = class extends Source {
    constructor(...args) {
      super(...args)
      this.addEventListener('activity', (message) => {
        try {
          perf.heard.push(JSON.parse(message.data).agents ?? [])
        } catch {}
      })
    }
  }
  const heardOf = (agentId) => {
    for (let at = perf.heard.length - 1; at >= 0; at--) {
      const found = perf.heard[at].find((activity) => activity.agentId === agentId)
      if (found) return found
    }
    return null
  }
  // When the Agent's conversation last moved on, once the page has heard of the Agent at all.
  perf.lastActivity = (agentId) =>
    new Promise((resolve) => {
      const look = () => {
        const now = heardOf(agentId)
        if (now) resolve(now.lastActivityAt)
        else setTimeout(look, 50)
      }
      look()
    })
  // The page has heard that a turn of the Agent ended: idle, its conversation moved on.
  perf.turnEnded = (agentId, before) =>
    new Promise((resolve) => {
      const look = () => {
        const now = heardOf(agentId)
        if (now && !now.working && now.lastActivityAt !== before) resolve()
        else setTimeout(look, 50)
      }
      look()
    })
  const parse = DOMParser.prototype.parseFromString
  DOMParser.prototype.parseFromString = function (...args) {
    perf.parsed++
    return parse.apply(this, args)
  }
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) perf.frames.push(entry.duration)
  }).observe({ type: 'long-animation-frame' })
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      if (!entry.interactionId) continue
      perf.events.set(entry.interactionId, Math.max(perf.events.get(entry.interactionId) ?? 0, entry.duration))
    }
  }).observe({ type: 'event', durationThreshold: 16 })
  perf.start = (watch) => {
    perf.watch = watch
    perf.drawn = 0
    perf.within = {}
    perf.rebuilt = {}
    perf.parsed = 0
    perf.frames = []
    perf.events = new Map()
    perf.most = {}
  }
  // Settled: no commit for a while, and two frames painted after the last.
  perf.settled = (quietMs) =>
    new Promise((resolve) => {
      const look = () => {
        if (performance.now() - perf.lastCommit < quietMs) return setTimeout(look, quietMs / 2)
        requestAnimationFrame(() => requestAnimationFrame(resolve))
      }
      look()
    })
  perf.read = () => ({
    drawn: perf.drawn,
    within: { ...perf.within },
    rebuilt: { ...perf.rebuilt },
    parsed: perf.parsed,
    frames: [...perf.frames],
    events: [...perf.events.values()],
    most: { ...perf.most },
  })
})()`

/** Count from the next page loaded in this context on. */
export async function installProbe(context: BrowserContext): Promise<void> {
  await context.addInitScript(PROBE)
}

export interface Work {
  /** Components drawn in all. */
  drawn: number
  /** Components drawn inside each part of the page named by its selector. */
  within: Record<string, number>
  /** The most components drawn inside each part in one update (one commit). */
  most: Record<string, number>
  /**
   * Elements and texts made again inside each part, by a render above them, or new: what shows
   * the work of a list whose rows are plain markup, which `within` does not count.
   */
  rebuilt: Record<string, number>
  /** Markdown texts parsed. */
  parsed: number
  /** How long each key or click took to show, longest first (only those of 16 ms or more). */
  interactions: number[]
  /** The time the page was blocked by frames of 50 ms or more, and the longest of them. */
  blockedMs: number
  longestFrameMs: number
}

/** How long to wait without a commit before an interaction's work counts as over. */
const QUIET_MS = 400

/** What the page did while `action` ran, until it settled. */
export async function measure(
  page: Page,
  action: () => Promise<void>,
  within: string[] = [],
): Promise<Work> {
  await page.evaluate(`window.__perf.settled(${QUIET_MS})`)
  await page.evaluate(`window.__perf.start(${JSON.stringify(within)})`)
  await action()
  await page.evaluate(`window.__perf.settled(${QUIET_MS})`)
  const read = (await page.evaluate('window.__perf.read()')) as {
    drawn: number
    within: Record<string, number>
    rebuilt: Record<string, number>
    parsed: number
    frames: number[]
    events: number[]
    most: Record<string, number>
  }
  return {
    drawn: read.drawn,
    within: Object.fromEntries(within.map((selector) => [selector, read.within[selector] ?? 0])),
    most: Object.fromEntries(within.map((selector) => [selector, read.most[selector] ?? 0])),
    rebuilt: Object.fromEntries(within.map((selector) => [selector, read.rebuilt[selector] ?? 0])),
    parsed: read.parsed,
    interactions: read.events.sort((a, b) => b - a),
    blockedMs: Math.round(read.frames.reduce((sum, frame) => sum + frame, 0)),
    longestFrameMs: Math.round(Math.max(0, ...read.frames)),
  }
}

/** The median of what `interactions` measured, 0 when none took 16 ms or more. */
export function median(values: number[]): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)] ?? 0
}

export interface Measured {
  surface: string
  interaction: string
  /** How many items the collection had. */
  items: number
  /** Components drawn inside the collection (or elements made again, where `rebuilt`). */
  drawnInside: number
  /** Elements made again inside it. */
  rebuiltInside?: number
  work: Work
}

/** What one suite file measured, for its report. */
export const measured: Measured[] = []

/**
 * A turn of `agentId`, which `turn` runs through the API, until the page has heard from the live
 * feed that it ended. What the end of a turn changes on the page (what is loaded again then) is
 * counted on every computer, however late in the turn the feed tells it.
 */
export function turnOf(page: Page, agentId: string, turn: () => Promise<unknown>) {
  return async (): Promise<void> => {
    const id = JSON.stringify(agentId)
    const before = await page.evaluate(`window.__perf.lastActivity(${id})`)
    await turn()
    await page.evaluate(`window.__perf.turnEnded(${id}, ${JSON.stringify(before)})`)
  }
}

/**
 * Record what an interaction did beside a collection of `items`, and expect it drew fewer
 * components inside the collection than the collection has items: one item's worth, or none.
 * An interaction of several keys or moves (`times`) is counted per key or move. Another Agent at
 * work (`perUpdate`) is counted per update the page took in: how many it hears of the turn
 * (started, a step, ended) depends on how long the turn takes beside the feed's pace. With
 * `rebuilt`, the elements made again count, for a list whose rows are plain markup.
 */
export function expectNotRedrawn(
  surface: string,
  interaction: string,
  items: number,
  inside: string,
  work: Work,
  {
    times = 1,
    rebuilt = false,
    perUpdate = false,
  }: { times?: number; rebuilt?: boolean; perUpdate?: boolean } = {},
): void {
  const drawnInside = (rebuilt ? work.rebuilt : perUpdate ? work.most : work.within)[inside] ?? 0
  measured.push({
    surface,
    interaction,
    items,
    drawnInside,
    rebuiltInside: work.rebuilt[inside] ?? 0,
    work,
  })
  expect(
    drawnInside / times,
    `${surface}: drawn inside${perUpdate ? ' in one update' : ''} while ${interaction}`,
  ).toBeLessThan(items)
}

/**
 * What a suite file measured, as a table: added to the file `BAZILION_PERF_REPORT` names, to read
 * the times on this computer beside the counts the tests assert on.
 */
export function report(title: string): void {
  const file = process.env.BAZILION_PERF_REPORT
  if (!file || measured.length === 0) return
  const lines = [
    `## ${title}`,
    '',
    '| Surface | Interaction | Items | Counted inside | Rebuilt inside | Drawn in all | Parsed | Slowest to show (ms) | Blocked (ms) |',
    '|---|---|---:|---:|---:|---:|---:|---:|---:|',
    ...measured.map(
      (row) =>
        `| ${row.surface} | ${row.interaction} | ${row.items} | ${row.drawnInside} | ${row.rebuiltInside ?? ''} | ${row.work.drawn} | ${row.work.parsed} | ${row.work.interactions[0] ?? 0} | ${row.work.blockedMs} |`,
    ),
    '',
  ]
  appendFileSync(file, `${lines.join('\n')}\n`)
}
