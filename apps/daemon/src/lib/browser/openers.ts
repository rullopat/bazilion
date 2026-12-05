// Which tab opened which, in an Agent's own browser. Playwright reports a pop-up to the tab that
// opened it only while that tab is open: a page that opens a window and closes itself leaves a tab
// that Playwright says nobody opened. Chrome announces every new tab with the target that opened it
// (`Target.targetCreated`, `openerId`) while that opener still runs the script that opened it; the
// pair is noted there, so it holds whether or not Chrome still names the opener later. The opener's
// tab is known by its target, asked of each tab as soon as it appears.

import type { BrowserContext, CDPSession, Page } from 'playwright'

/**
 * Note which tab opened which, through `cdp` (a session on the whole browser), for the tabs of
 * `context`. The answer names the opener's Page, also one that has closed since.
 */
export async function trackOpeners(
  cdp: CDPSession,
  context: BrowserContext,
): Promise<(page: Page) => Promise<Page | null>> {
  /** A tab's target → the target of the tab that opened it, while the tab lives. */
  const openedBy = new Map<string, string>()
  /** A target → its tab, while it lives or a tab it opened still does. */
  const tabs = new Map<string, Page>()
  /** Targets gone whose tab is kept for a tab they opened. */
  const gone = new Set<string>()
  const targets = new WeakMap<Page, Promise<string | null>>()

  const targetOf = (page: Page): Promise<string | null> => {
    let target = targets.get(page)
    if (!target) {
      target = (async () => {
        const session = await context.newCDPSession(page)
        try {
          const { targetInfo } = await session.send('Target.getTargetInfo')
          tabs.set(targetInfo.targetId, page)
          return targetInfo.targetId
        } finally {
          await session.detach().catch(() => {})
        }
      })().catch(() => null)
      targets.set(page, target)
    }
    return target
  }
  /** Forget a gone target's tab once no tab it opened is left. */
  const release = (target: string) => {
    if (!gone.has(target) || [...openedBy.values()].includes(target)) return
    gone.delete(target)
    tabs.delete(target)
  }

  cdp.on('Target.targetCreated', ({ targetInfo }) => {
    if (targetInfo.type === 'page' && targetInfo.openerId)
      openedBy.set(targetInfo.targetId, targetInfo.openerId)
  })
  cdp.on('Target.targetDestroyed', ({ targetId }) => {
    const opener = openedBy.get(targetId)
    openedBy.delete(targetId)
    gone.add(targetId)
    release(targetId)
    if (opener) release(opener)
  })
  // Every tab's target is asked as soon as the tab is known, while it is still open.
  context.on('page', (page) => void targetOf(page))
  for (const page of context.pages()) void targetOf(page)
  await cdp.send('Target.setDiscoverTargets', { discover: true })

  return async (page) => {
    const target = await targetOf(page)
    const opener = target ? openedBy.get(target) : undefined
    return (opener && tabs.get(opener)) || null
  }
}
