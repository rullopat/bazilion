import { expect, test } from 'vitest'
import {
  connectionNeedsSwitch,
  OUTSIDE,
  type PolicyDocument,
  switchAndConnect,
} from '../src/lib/team-policy'

const open: PolicyDocument = {
  kind: 'live',
  name: 'sales',
  userMd: null,
  readsAboutYou: true,
  mode: 'open',
  members: [],
  edges: [],
}

test('a teammate connection in an open Team asks to switch first; one to other Teams does not', () => {
  expect(connectionNeedsSwitch(open, 'iris', 'ben', true)).toBe(true)
  expect(connectionNeedsSwitch(open, 'iris', OUTSIDE, true)).toBe(false)
  expect(connectionNeedsSwitch(open, 'iris', 'ben', false)).toBe(false)
  expect(connectionNeedsSwitch({ ...open, mode: 'restricted' }, 'iris', 'ben', true)).toBe(false)
  expect(switchAndConnect(open, 'iris', 'ben')).toMatchObject({
    mode: 'restricted',
    edges: [{ from: 'iris', to: 'ben' }],
  })
})
