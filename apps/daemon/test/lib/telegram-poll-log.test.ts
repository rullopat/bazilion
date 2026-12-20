// What the log says while Telegram gives no updates: why, once per reason, and when they come
// again, never the bot token.

import { GrammyError, HttpError } from 'grammy'
import { expect, test } from 'vitest'
import { failureCause, pollOutage, spokenDuration } from '../../src/lib/telegram/poll-log.ts'

const TOKEN = '123456:stand-in-token'

/** A request node-fetch could not make: its message holds the URL, and with it the token. */
function unreachable(reason: string, code: string): HttpError {
  const fetchError = Object.assign(
    new Error(
      `request to https://api.telegram.org/bot${TOKEN}/getUpdates failed, reason: ${reason}`,
    ),
    { code, errno: code, type: 'system' },
  )
  return new HttpError("Network request for 'getUpdates' failed!", fetchError)
}

test('a request that never reached Telegram says the reason node-fetch gave, without the URL', () => {
  const cause = failureCause(
    unreachable('getaddrinfo ENOTFOUND api.telegram.org', 'ENOTFOUND'),
    TOKEN,
  )
  expect(cause).toBe('getaddrinfo ENOTFOUND api.telegram.org')
  expect(failureCause(unreachable('connect ECONNREFUSED 149.154.167.220:443', 'x'), TOKEN)).toBe(
    'connect ECONNREFUSED 149.154.167.220:443',
  )
})

test('an answer of Telegram says its code and description', () => {
  const error = new GrammyError(
    "Call to 'getUpdates' failed! (502: Bad Gateway)",
    { ok: false, error_code: 502, description: 'Bad Gateway' },
    'getUpdates',
    {},
  )
  expect(failureCause(error, TOKEN)).toBe('Telegram answered 502: Bad Gateway')
})

test('the token never shows, whatever the cause says', () => {
  const odd = new HttpError("Network request for 'getUpdates' failed!", new Error(`bad ${TOKEN}`))
  expect(failureCause(odd, TOKEN)).toBe('bad [redacted]')
  const other = new Error('see https://api.telegram.org/bot987:abc_DEF-1/getUpdates')
  expect(failureCause(other, TOKEN)).not.toContain('987:abc_DEF-1')
})

test('a time without updates is said once per reason, and its end with how long it lasted', () => {
  const outage = pollOutage()
  expect(outage.answered(0)).toBeUndefined()

  const start = 1_000_000
  expect(outage.failed('Telegram answered 502: Bad Gateway', start)).toBe(
    'telegram: no updates from Telegram (Telegram answered 502: Bad Gateway); trying again, and saying here when they come',
  )
  expect(outage.failed('Telegram answered 502: Bad Gateway', start + 5_000)).toBeUndefined()
  expect(outage.failed('getaddrinfo ENOTFOUND api.telegram.org', start + 10_000)).toBe(
    'telegram: still no updates from Telegram (getaddrinfo ENOTFOUND api.telegram.org)',
  )
  for (let i = 3; i < 60; i++) {
    expect(
      outage.failed('getaddrinfo ENOTFOUND api.telegram.org', start + i * 5_000),
    ).toBeUndefined()
  }
  expect(outage.answered(start + 370_000)).toBe(
    'telegram: updates come again, after 6 min 10 s without them',
  )
  expect(outage.answered(start + 400_000)).toBeUndefined()

  // The next time is a time of its own: its reason is said again.
  expect(outage.failed('Telegram answered 502: Bad Gateway', start + 500_000)).toContain(
    'no updates from Telegram (Telegram answered 502',
  )
})

test('lengths of time read as people say them', () => {
  expect(spokenDuration(0)).toBe('0 s')
  expect(spokenDuration(40_400)).toBe('40 s')
  expect(spokenDuration(60_000)).toBe('1 min')
  expect(spokenDuration(370_000)).toBe('6 min 10 s')
  expect(spokenDuration(7_200_000)).toBe('2 h')
  expect(spokenDuration(7_500_000)).toBe('2 h 5 min')
})
