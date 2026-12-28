// A look at a list that changes while it is looked at: the look asked for after the change must
// not be answered by one that started before it (the devices on Setup → You and your devices).
import { expect, test } from 'vitest'
import { oneAfterAnother } from '../src/lib/utils.ts'

/** A promise and the way to end it from outside. */
function held(): { promise: Promise<void>; end: () => void; fail: (error: Error) => void } {
  let end = () => {}
  let fail = (_error: Error) => {}
  const promise = new Promise<void>((resolve, reject) => {
    end = resolve
    fail = reject
  })
  return { promise, end, fail }
}

test('a look asked for while another is on its way starts when that one has ended', async () => {
  // The list as the daemon has it, and what each look read of it.
  let list = 'no device'
  const read: string[] = []
  const first = held()
  const looks = [first.promise, Promise.resolve()]
  const look = oneAfterAnother(async () => {
    const seen = list
    await looks.shift()
    read.push(seen)
  })

  const one = look()
  // The first look has read the list and waits for its answer to come back.
  await new Promise((resolve) => setTimeout(resolve))
  // The device is saved while it is still on its way; the page looks again.
  list = 'one device'
  const two = look()
  await new Promise((resolve) => setTimeout(resolve))
  expect(read).toEqual([])
  first.end()
  await one
  await two
  // The second look read the list after the change, not what the first one had.
  expect(read).toEqual(['no device', 'one device'])
})

test('a look that fails does not stop the ones after it, and says so to who asked', async () => {
  let fails = true
  const look = oneAfterAnother(async () => {
    if (fails) throw new Error('the daemon is away')
  })
  await expect(look()).rejects.toThrow('the daemon is away')
  fails = false
  await expect(look()).resolves.toBeUndefined()
})
