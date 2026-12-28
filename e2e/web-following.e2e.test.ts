// The conversation while a reply is written: who follows its end, who is left where they read, and
// the timeline's handle meanwhile.

import { expect as pw } from '@playwright/test'
import { expect, test } from 'vitest'
import { besideTheMarks, RAIL, type Rail, startWeb, withWriter } from './web.ts'

startWeb()

/** How far the end of the conversation is below its view. */
const LEFT = `(() => {
  const log = document.querySelector('[role="log"]')
  return log.scrollHeight - log.scrollTop - log.clientHeight
})()`

test('a reader at the end stays there while a long reply is written, and is offered no way down', async () => {
  await withWriter('Scribe', async ({ session, page, log, way, say }) => {
    // Looked at while the reply is written. In every frame: is the way down offered? The reader
    // never scrolls, so it never should be. And each time the conversation changes its size,
    // once the page has answered that (an observer made after the page's own hears of it after
    // them): how far is the end? It is what the next frame shows.
    await page.evaluate(`(() => {
      const seen = (window.__written = { frames: 0, offered: 0, sizes: 0, farthest: 0 })
      const look = () => {
        seen.frames++
        if (document.querySelector('button[aria-label="Go to the latest message"]')) seen.offered++
        requestAnimationFrame(look)
      }
      look()
      const log = document.querySelector('[role="log"]')
      new ResizeObserver(() => {
        seen.sizes++
        seen.farthest = Math.max(seen.farthest, log.scrollHeight - log.scrollTop - log.clientHeight)
      }).observe(log.firstElementChild)
    })()`)
    await say('Write the plan out at length.')
    await pw(log).toContainText('That is the whole plan.', { timeout: 60_000 })
    await pw(log).toHaveAttribute('aria-busy', 'false', { timeout: 20_000 })
    await page.waitForTimeout(500)
    const seen = (await page.evaluate(`(() => {
      const log = document.querySelector('[role="log"]')
      return { ...window.__written, views: log.scrollHeight / log.clientHeight, left: ${LEFT} }
    })()`)) as {
      frames: number
      offered: number
      sizes: number
      farthest: number
      views: number
      left: number
    }
    // Several views were written, and not in one piece (a slow computer draws several at once).
    expect(seen.views).toBeGreaterThan(2)
    expect(seen.sizes).toBeGreaterThan(3)
    // No frame showed the reader anywhere but at the end of what was written by then, they are
    // at the end of it all, and were never offered a way there.
    expect(seen.farthest).toBeLessThan(2)
    expect(seen.left).toBeLessThan(2)
    expect(seen.offered).toBe(0)
    await pw(way).toHaveCount(0)

    // Their own step up is another matter: the way down is there, and brings them back to follow.
    await log.hover()
    await page.mouse.wheel(0, -300)
    await pw(way).toBeVisible()
    await way.click()
    await pw(way).toHaveCount(0)
    await pw.poll(() => page.evaluate(LEFT), { timeout: 5_000 }).toBeLessThan(40)
    expect(session.problems).toEqual([])
  })
})

test('typing lines in the chat box moves the conversation only to keep its end in sight', async () => {
  await withWriter('Typist', async ({ session, page, log, way, say }) => {
    await say('Write the plan out at length.')
    await pw(log).toContainText('That is the whole plan.', { timeout: 60_000 })
    await pw(log).toHaveAttribute('aria-busy', 'false', { timeout: 20_000 })
    await pw.poll(() => page.evaluate(LEFT), { timeout: 5_000 }).toBeLessThan(2)
    // Every move of the conversation from here, in every frame and at every scroll event: the box
    // growing a line may take it down to keep the end in sight, and nothing may take it up (the
    // box was measured folded to one line, which made the conversation taller for a moment and
    // pulled it up from the end, at every key).
    await page.evaluate(`(() => {
      const log = document.querySelector('[role="log"]')
      const seen = (window.__typed = { moves: 0, ups: 0, last: log.scrollTop })
      const look = () => {
        if (log.scrollTop < seen.last - 1) seen.ups++
        if (log.scrollTop > seen.last + 1) seen.moves++
        seen.last = log.scrollTop
      }
      log.addEventListener('scroll', look)
      const frame = () => {
        look()
        requestAnimationFrame(frame)
      }
      frame()
    })()`)
    const box = page.getByPlaceholder('Message Typist')
    await box.click()
    for (const [n, line] of ['One line', 'and a second', 'a third', 'and a fourth one'].entries()) {
      if (n > 0) await box.press('Shift+Enter')
      await box.pressSequentially(line, { delay: 20 })
    }
    // The box grew to four lines, and the page has drawn what that did.
    expect(await box.evaluate((field) => field.clientHeight)).toBeGreaterThan(80)
    await page.waitForTimeout(300)
    const seen = (await page.evaluate('window.__typed')) as { moves: number; ups: number }
    // Taken down as the box grew, and never up.
    expect(seen.moves).toBeGreaterThan(0)
    expect(seen.ups).toBe(0)
    expect(await page.evaluate(LEFT)).toBeLessThan(2)
    await pw(way).toHaveCount(0)
    expect(session.problems).toEqual([])
  })
})

test('a reader who goes up while a reply is written is not taken back down, and is offered the way', async () => {
  await withWriter('Copyist', async ({ session, page, log, way, say }) => {
    await say('Write the plan out three times.')
    // Well into the reply, and following it.
    await pw
      .poll(() => log.evaluate((el) => el.scrollHeight / el.clientHeight), { timeout: 60_000 })
      .toBeGreaterThan(2.5)
    await pw(way).toHaveCount(0)
    // A hand going up at an easy pace, a few pixels in each frame, while the reply is drawn
    // again in each: between two drawings it covers far less than what counts as the end. Were
    // each drawing to take the reader back there, they would never leave it.
    const box = await log.boundingBox()
    if (!box) throw new Error('the conversation is not on the page')
    // Looked at in every frame, from their first move up to their last: was the view higher
    // than in the frame before, and was it ever put back down? (By more than the browser moves
    // it to keep a reader's place.)
    await page.evaluate(`(() => {
      const seen = (window.__hand = { up: 0, back: 0, frames: 0 })
      const log = document.querySelector('[role="log"]')
      let last = log.scrollTop
      let since = 0
      const look = () => {
        const top = log.scrollTop
        if (seen.up > 0) since++
        if (top < last - 1) {
          seen.up++
          seen.frames = since + 1
        } else if (seen.up > 0 && top > last + 4) seen.back++
        last = top
        requestAnimationFrame(look)
      }
      look()
    })()`)
    const hand = await session.context.newCDPSession(page)
    await hand.send('Input.synthesizeScrollGesture', {
      x: Math.round(box.x + box.width / 2),
      y: Math.round(box.y + box.height / 2),
      yDistance: 240,
      speed: 300,
      gestureSourceType: 'mouse',
    })
    // What is written from then on is below them: the way down is offered, and they stay.
    await pw(way).toBeVisible()
    // The hand's way up shows in the frames, most of them a step higher (a move that is undone
    // before its frame shows in none), and no frame shows the view put back.
    const hands = (await page.evaluate('window.__hand')) as {
      up: number
      back: number
      frames: number
    }
    expect(hands.up).toBeGreaterThan(3)
    expect(hands.up / hands.frames).toBeGreaterThan(0.5)
    expect(hands.back).toBe(0)
    const top = await log.evaluate((el) => el.scrollTop)
    await pw(log.getByText('That is the whole plan.')).toHaveCount(3, { timeout: 60_000 })
    await pw(log).toHaveAttribute('aria-busy', 'false', { timeout: 20_000 })
    await page.waitForTimeout(300)
    // Not taken down by any of it: where they were, give or take what the browser does to keep
    // their place, with more than a view of the reply below them.
    expect(Math.abs((await log.evaluate((el) => el.scrollTop)) - top)).toBeLessThan(40)
    expect(await page.evaluate(LEFT)).toBeGreaterThan(await log.evaluate((el) => el.clientHeight))
    // Pressed, it takes them to the end, which they follow again.
    await way.click()
    await pw(way).toHaveCount(0)
    await pw.poll(() => page.evaluate(LEFT), { timeout: 5_000 }).toBeLessThan(40)
    expect(session.problems).toEqual([])
  })
})

test('the handle of the timeline while a reply is written: held at the end the reader follows on, dragged up they are not taken back down, and taken on the way to the end they stay where they took it', async () => {
  await withWriter('Scrivener', async ({ session, page, log, way, say }) => {
    await say('Write the plan out for a while.')
    // Well into the reply, and following it.
    await pw
      .poll(() => log.evaluate((el) => el.scrollHeight / el.clientHeight), { timeout: 60_000 })
      .toBeGreaterThan(2)
    await pw(way).toHaveCount(0)
    const railNow = () => page.evaluate(RAIL) as Promise<Rail>
    const frame = () =>
      page.evaluate('new Promise((done) => requestAnimationFrame(() => done(null)))')
    const sizes = () => log.evaluate((el) => ({ top: el.scrollTop, total: el.scrollHeight }))
    const left = () => page.evaluate(LEFT) as Promise<number>
    const view = await log.evaluate((el) => el.clientHeight)
    /**
     * Until more was written since `then` than counts as the end, with what `meanwhile` does in
     * between. The reply lasts long enough for all of it; a test that outlives it says so.
     */
    const written = async (then: { total: number }, meanwhile?: () => Promise<void>) => {
      const until = Date.now() + 15_000
      while ((await sizes()).total < then.total + 80) {
        if (Date.now() > until) throw new Error('nothing more is written: the reply is over')
        await (meanwhile ? meanwhile() : page.waitForTimeout(50))
      }
    }
    /** A hand that is never quite still: a pixel up and back, around a height of the rail. */
    const tremble = (x: number, y: number) => {
      let up = false
      return async () => {
        up = !up
        await page.mouse.move(x, up ? y - 1 : y)
        await page.waitForTimeout(40)
      }
    }

    // The handle is at the end of the rail. Taken there and held by a hand that trembles, while
    // more is written: the reader is at the end all along, and is offered no way down.
    const rail = await railNow()
    const grip = rail.handle.bottom - 6
    /** How far the conversation goes for a pixel of the handle, as the rail stood when taken. */
    const each =
      (rail.total - rail.view) / (rail.bottom - rail.top - (rail.handle.bottom - rail.handle.top))
    await page.mouse.move(rail.x, grip)
    await page.mouse.down()
    await written(await sizes(), tremble(rail.x, grip))
    await page.mouse.move(rail.x, grip)
    await pw.poll(left).toBeLessThan(2)
    await pw(way).toHaveCount(0)

    // Dragged up, a few pixels in each frame, while the reply is drawn again in each.
    for (let step = 1; step <= 24; step++) {
      await page.mouse.move(rail.x, grip - step * 5)
      await frame()
    }
    // They have left the end: the way down is offered. Held still, the handle keeps the
    // conversation where it is, while what is written goes on below.
    await pw(way).toBeVisible()
    const held = await sizes()
    await written(held)
    expect(Math.abs((await sizes()).top - held.top)).toBeLessThan(2)
    // And held by a hand that trembles: the conversation moves by that pixel's worth, not by
    // what is written meanwhile.
    const trembling = await sizes()
    await written(trembling, tremble(rail.x, grip - 120))
    await page.mouse.move(rail.x, grip - 120)
    await frame()
    expect(Math.abs((await sizes()).top - trembling.top)).toBeLessThan(each + 2)
    // Dragged to the top of the rail and let go: the start of the conversation.
    await page.mouse.move(rail.x, 2, { steps: 4 })
    await pw.poll(() => log.evaluate((el) => el.scrollTop)).toBe(0)
    await page.mouse.up()

    // The round button takes them to the end, which the conversation follows from the press
    // on. Two presses sent together, so that the second finds the conversation on its way.
    const hand = await session.context.newCDPSession(page)
    const mouse = (type: string, x: number, y: number) =>
      hand.send('Input.dispatchMouseEvent', {
        type: type as 'mousePressed',
        x,
        y,
        button: type === 'mouseMoved' ? 'none' : 'left',
        buttons: type === 'mousePressed' ? 1 : 0,
        clickCount: type === 'mouseMoved' ? 0 : 1,
      })
    const theButtonThen = async (x: number, y: number) => {
      const button = await way.boundingBox()
      if (!button) throw new Error('no way down is offered')
      const onButton = [button.x + button.width / 2, button.y + button.height / 2] as const
      await Promise.all([
        mouse('mouseMoved', ...onButton),
        mouse('mousePressed', ...onButton),
        mouse('mouseReleased', ...onButton),
        mouse('mouseMoved', x, y),
        mouse('mousePressed', x, y),
        mouse('mouseReleased', x, y),
      ])
      await page.mouse.move(0, 0)
    }
    /**
     * Until the conversation has come to rest: a press beside the handle takes it there smoothly,
     * and it is on its way for a moment.
     */
    const atRest = async () => {
      const until = Date.now() + 5_000
      let top = (await sizes()).top
      for (let still = 0; still < 5; ) {
        if (Date.now() > until) throw new Error('the conversation does not come to rest')
        await frame()
        const now = (await sizes()).top
        still = now === top ? still + 1 : 0
        top = now
      }
    }
    /** Where the reader is stays where it is while more is written, far from the end. */
    const theyStay = async () => {
      await atRest()
      const put = await sizes()
      await written(put)
      expect(Math.abs((await sizes()).top - put.top)).toBeLessThan(2)
      expect(await left()).toBeGreaterThan(view)
      await pw(way).toBeVisible()
    }

    // On its way, the handle is pressed where it is, on no mark, and let go: the conversation
    // stops there, near its start, and that is where they are.
    const atTop = await railNow()
    await theButtonThen(
      atTop.x,
      besideTheMarks(atTop, atTop.handle.top + 8, atTop.handle.bottom - 2),
    )
    await theyStay()
    expect((await sizes()).top, 'stopped near the start').toBeLessThan(view)

    // On its way again, the rail is pressed below the handle: the handle comes to the pointer,
    // short of the end, and that is where they are.
    const again = await railNow()
    const below = Math.round(again.handle.bottom + 60)
    expect(below, 'room on the rail below the handle').toBeLessThan(again.bottom - 60)
    await theButtonThen(again.x, below)
    await pw
      .poll(async () => {
        const now = await railNow()
        return now.handle.top <= below && below <= now.handle.bottom
      })
      .toBe(true)
    await theyStay()

    // Pressed and left alone, the button takes them to the end, which they follow again.
    await way.click()
    await page.mouse.move(0, 0)
    await pw.poll(left, { timeout: 10_000 }).toBeLessThan(2)
    await written(await sizes())
    await pw.poll(left).toBeLessThan(2)
    await pw(way).toHaveCount(0)
    expect(session.problems).toEqual([])
  })
})

test('the handle of the timeline taken at the end keeps the reader there when words come in before the hand moves', async () => {
  await withWriter('Clerk', async ({ session, page, log, way, say }) => {
    await say('Write the plan out at length.')
    await pw(log).toContainText('That is the whole plan.', { timeout: 60_000 })
    await pw(log).toHaveAttribute('aria-busy', 'false', { timeout: 20_000 })
    await pw.poll(() => page.evaluate(LEFT), { timeout: 5_000 }).toBeLessThan(2)
    const rail = (await page.evaluate(RAIL)) as Rail
    const grip = rail.handle.bottom - 6
    await page.mouse.move(rail.x, grip)
    await page.mouse.down()
    // More of a reply, laid out below the view in the very moment of the hand's first move: the
    // page hears of the move first. Counted from the view, one pixel of it left them above what
    // had come in, and they no longer followed.
    await page.evaluate(`window.addEventListener('pointermove', () => {
      const more = document.createElement('div')
      more.style.height = '60px'
      document.querySelector('[role="log"]').firstElementChild.append(more)
    }, { capture: true, once: true })`)
    await page.mouse.move(rail.x, grip - 1)
    await page.mouse.move(rail.x, grip)
    await pw.poll(() => page.evaluate(LEFT), { timeout: 5_000 }).toBeLessThan(2)
    const { total } = (await page.evaluate(RAIL)) as Rail
    expect(total - rail.total, 'what came in is there').toBeGreaterThan(50)
    await page.mouse.up()
    await pw(way).toHaveCount(0)
    expect(session.problems).toEqual([])
  })
})

test('a long group of steps stays open while the Agent works through it, and folds when it is done', async () => {
  await withWriter('Noter', async ({ session, page, log, say }) => {
    await pw(log).toBeVisible()
    // Every state the group was drawn in, and whether the reply had come by then.
    await page.evaluate(`(() => {
      const seen = (window.groupStates = [])
      const log = document.querySelector('[role="log"]')
      new MutationObserver(() => {
        for (const button of log.querySelectorAll('button[aria-expanded]')) {
          const steps = /^(\\d+) steps?/.exec(button.textContent ?? '')
          if (!steps) continue
          const state = steps[1] + ' ' + button.getAttribute('aria-expanded') + ' ' +
            log.textContent.includes('All the notes are done.')
          if (seen[seen.length - 1] !== state) seen.push(state)
        }
      }).observe(log, { subtree: true, childList: true, attributes: true, characterData: true })
    })()`)
    await say('Go through the notes one by one.')
    await pw(log).toContainText('All the notes are done.', { timeout: 60_000 })
    await pw(log).toHaveAttribute('aria-busy', 'false', { timeout: 20_000 })
    const group = log.locator('button[aria-expanded]').filter({ hasText: /^8 steps/ })
    // Done, and longer than a group shown open: it is folded to its line.
    await pw(group).toHaveAttribute('aria-expanded', 'false')
    const states = (await page.evaluate('window.groupStates')) as string[]
    // It grew to all eight steps, and stayed open until the Agent wrote its reply.
    expect(states).toContain('8 true false')
    expect(states.filter((state) => state.endsWith(' false false'))).toEqual([])
    expect(session.problems).toEqual([])
  })
})

test('what a reader opens at the end of a conversation stays where it is, and they are offered the way down', async () => {
  await withWriter(
    'Teller',
    async ({ session, page, log, way, say }) => {
      await say('Count to thirty.')
      await pw(log).toContainText('Counted to thirty.', { timeout: 60_000 })
      await pw(log).toHaveAttribute('aria-busy', 'false', { timeout: 20_000 })
      await page.waitForTimeout(500)
      expect(await page.evaluate(LEFT)).toBeLessThan(2)
      // The step, closed: its thirty lines show when it is opened.
      const step = log.locator('li > button[aria-expanded="false"]')
      const opened = log.locator('li > button[aria-expanded="true"]')
      await pw(step).toHaveCount(1)
      const place = async () => ({
        y: (await step.or(opened).boundingBox())?.y,
        height: await log.evaluate(
          (el) => el.firstElementChild?.getBoundingClientRect().height ?? 0,
        ),
      })
      const closed = await place()
      await step.click()
      await pw(opened).toHaveCount(1)
      await page.waitForTimeout(300)
      const shown = await place()
      // It made the conversation longer by more than counts as its end, below where they read:
      // the step has not moved, and the way to the end is offered.
      expect(shown.height - closed.height).toBeGreaterThan(40)
      expect(Math.abs((shown.y ?? 0) - (closed.y ?? -100))).toBeLessThan(2)
      await pw(way).toBeVisible()
      // Closed again, they are at the end as before, with nothing offered.
      await opened.click()
      await pw(step).toHaveCount(1)
      await pw(way).toHaveCount(0)
      expect(await page.evaluate(LEFT)).toBeLessThan(2)

      // Opened again, and something sent before the page has drawn anything in between, as a
      // busy computer has it: what they sent is at the end, and they with it. The step they
      // opened a moment before is no reason to leave their own message below them.
      await page.getByPlaceholder('Message Teller').fill('Thanks, that is all.')
      await page.evaluate(`(() => {
        document.querySelector('[role="log"] li > button[aria-expanded="false"]').click()
        document
          .querySelector('textarea[placeholder="Message Teller"]')
          .dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
      })()`)
      await pw(log).toContainText('Noted. Tell me what you would like me to do next.', {
        timeout: 20_000,
      })
      await pw(log).toHaveAttribute('aria-busy', 'false', { timeout: 20_000 })
      await pw(opened).toHaveCount(1)
      await page.waitForTimeout(300)
      await pw(page.getByRole('button', { name: /new message/ })).toHaveCount(0)
      await pw(way).toHaveCount(0)
      expect(await page.evaluate(LEFT)).toBeLessThan(2)
      expect(session.problems).toEqual([])
    },
    // A window in which thirty lines are more than a view.
    { width: 1280, height: 520 },
  )
})
