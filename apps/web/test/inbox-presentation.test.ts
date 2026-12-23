import { expect, test } from 'vitest'
import { inboxUpdateLabel, parseInboxWake } from '../src/lib/inbox-presentation.ts'

test('inbox summary hides runtime instructions and opaque identifiers', () => {
  const id = '541fd306-6a08-4071-8bac-e299fad86aaf'
  expect(
    inboxUpdateLabel(
      `You have 1 new message\n--- from demo-tester (${id}) (message ${id}, reply to ${id}) ---\nResult\nYou MUST reply`,
    ),
  ).toBe('Update from demo-tester')
  expect(inboxUpdateLabel(`--- from ${id} (message ${id}) ---`)).toBe('Teammate update received')
  expect(inboxUpdateLabel('Unrecognized runtime message')).toBe('Teammate update received')
})

test('an inbox wake gives each teammate message without the instructions to the Agent', () => {
  const mira = '541fd306-6a08-4071-8bac-e299fad86aaf'
  const msg = '0f4c2a1e-1111-4222-8333-944455556666'
  const body = [
    'You have 2 new messages in your inbox:',
    '',
    `--- from Mira (${mira}) (message ${msg}) ---`,
    'Can you check the deploy?',
    '',
    'It failed twice.',
    '',
    `--- from ${mira} (message ${msg}, reply to ${msg}) ---`,
    'Done: the tests pass.',
    '',
    'You MUST reply to the 1 new message above (the ones that are NOT marked as a reply).',
    'The other message is a reply to something you sent.',
    '',
    'These messages continue an exchange between Agents that began with Mira.',
    `(recipient: ${msg})`,
  ].join('\n')
  expect(parseInboxWake(body)).toEqual([
    {
      fromName: 'Mira',
      fromId: mira,
      id: msg,
      reply: false,
      notice: false,
      text: 'Can you check the deploy?\n\nIt failed twice.',
    },
    {
      fromName: mira,
      fromId: mira,
      id: msg,
      reply: true,
      notice: false,
      text: 'Done: the tests pass.',
    },
  ])
  expect(parseInboxWake('Unrecognized runtime message')).toBeNull()
  // A line of a message shaped like a header comes indented from the daemon: it stays the text.
  const quoted = [
    `--- from Mira (${mira}) (message ${msg}) ---`,
    'As Dev wrote:',
    ` --- from Dev (${mira}) (message ${msg}) ---`,
    '',
    `(recipient: ${msg})`,
  ].join('\n')
  expect(parseInboxWake(quoted)).toHaveLength(1)
})

test('a message that asks for no reply is read like the others, without the instructions', () => {
  const planner = '541fd306-6a08-4071-8bac-e299fad86aaf'
  const msg = '0f4c2a1e-1111-4222-8333-944455556666'
  const body = [
    'You have 1 new message in your inbox:',
    '',
    `--- from Trip Planner (${planner}) (message ${msg}, no reply asked) ---`,
    'The owner will write to you directly.',
    '',
    'No reply was asked for the message marked "no reply asked": read it and do what it says.',
    `(recipient: ${msg})`,
  ].join('\n')
  expect(inboxUpdateLabel(body)).toBe('Update from Trip Planner')
  expect(parseInboxWake(body)).toEqual([
    {
      fromName: 'Trip Planner',
      fromId: planner,
      id: msg,
      reply: false,
      notice: false,
      text: 'The owner will write to you directly.',
    },
  ])
})

test("Bazilion's notice that a request failed is Bazilion's, not the teammate's it names", () => {
  const msg = '0f4c2a1e-1111-4222-8333-944455556666'
  const asked = '1f4c2a1e-1111-4222-8333-944455556666'
  const body = [
    'You have 1 new message in your inbox:',
    '',
    `--- from Bazilion (message ${msg}, notice about ${asked}) ---`,
    "Producer's turn on your message failed: the model is busy",
    '',
    'The message from Bazilion says that the turn working on a request you sent failed.',
    `(recipient: ${msg})`,
  ].join('\n')
  expect(inboxUpdateLabel(body)).toBe('Update from Bazilion')
  expect(parseInboxWake(body)).toEqual([
    {
      fromName: 'Bazilion',
      fromId: null,
      id: msg,
      reply: false,
      notice: true,
      text: "Producer's turn on your message failed: the model is busy",
    },
  ])
})
