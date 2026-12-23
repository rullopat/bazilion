import type { Message } from '@bazilion/api-types'
import { expect, test } from 'vitest'
import {
  messageState,
  messageText,
  openMessageLine,
  pairKey,
  trafficByPair,
} from '../src/lib/messages.ts'

const message = (from: string, to: string, at: number): Message => ({
  id: `${from}-${to}-${at}`,
  fromAgentId: from,
  toAgentId: to,
  replyTo: null,
  causalChainId: 'chain',
  causalHop: 0,
  payload: '{"text":"hi"}',
  createdAt: at,
  readAt: null,
  state: 'waiting',
  stateReason: null,
  stateAt: at,
  files: [],
  notice: null,
})

test('a message shows its text, whatever its payload looks like', () => {
  expect(messageText('{"text":"hello"}')).toBe('hello')
  expect(messageText('plain words')).toBe('plain words')
  expect(messageText('{"other":1}')).toBe('{"other":1}')
})

test('messages are counted per pair of Agents, each way', () => {
  const traffic = trafficByPair([message('a', 'b', 1), message('a', 'b', 5), message('b', 'a', 3)])
  expect(pairKey('b', 'a')).toBe('a|b')
  expect(traffic.get('a|b')).toEqual({ forward: 2, back: 1, lastAt: 5 })
  expect(traffic.size).toBe(1)
})

test('an open message of an exchange says whose turn it is', () => {
  expect(openMessageLine('Ada', 'Bob', { replyTo: null, state: 'waiting' })).toBe(
    "Ada's request waits for Bob",
  )
  expect(openMessageLine('Ada', 'Bob', { replyTo: null, state: 'working' })).toBe(
    "Bob is working on Ada's request",
  )
  expect(openMessageLine('Bob', 'Ada', { replyTo: 'm', state: 'waiting' })).toBe(
    "Bob's answer waits for Ada",
  )
  expect(openMessageLine('Bob', 'Ada', { replyTo: 'm', state: 'working' })).toBe(
    "Ada is reading Bob's answer",
  )
})

test('every state of a message has its words', () => {
  for (const state of [
    'waiting',
    'working',
    'answered',
    'ended',
    'failed',
    'withdrawn',
    'stopped',
  ] as const)
    expect(messageState({ state }).label).not.toBe('')
  expect(messageState({ state: 'waiting' })).toEqual({ label: 'Unread', tone: 'warning' })
})
