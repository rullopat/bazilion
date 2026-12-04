import type { TeamTemplate } from '@bazilion/api-types'
import { expect, test } from 'vitest'
import { importPlan, teamTemplateFileText } from '../src/components/manage/TeamTemplateFile.tsx'

const launch: TeamTemplate = {
  id: 'launch-crew',
  name: 'Launch crew',
  userMd: 'Ship on Fridays.',
  policyMode: 'restricted',
  readsAboutYou: false,
  slots: [
    {
      profileId: 'writer',
      agentName: 'Quill',
      modelOverride: null,
      reasoningLevel: 'medium',
      layoutPosition: { x: 10, y: 20 },
    },
    {
      profileId: 'default',
      agentName: 'Mira',
      modelOverride: 'lmstudio:qwen3',
      reasoningLevel: null,
      layoutPosition: null,
    },
  ],
  edges: [
    { from: 0, to: 1 },
    { from: 1, to: 'outside' },
  ],
  createdAt: 1,
  updatedAt: 2,
}

test('Export writes the file the CLI prints, in the words the CLI uses', () => {
  const text = teamTemplateFileText(launch)
  expect(text.endsWith('}\n')).toBe(true)
  const file = JSON.parse(text)
  expect(file).toEqual({
    id: 'launch-crew',
    name: 'Launch crew',
    aboutYou: 'Ship on Fridays.',
    policyMode: 'restricted',
    readsAboutYou: false,
    slots: [
      {
        agentTemplate: 'writer',
        agentName: 'Quill',
        modelOverride: null,
        reasoningLevel: 'medium',
        layoutPosition: { x: 10, y: 20 },
      },
      {
        agentTemplate: 'default',
        agentName: 'Mira',
        modelOverride: 'lmstudio:qwen3',
        reasoningLevel: null,
        layoutPosition: null,
      },
    ],
    edges: launch.edges,
  })
  expect(text).not.toContain('profileId')
  expect(text).not.toContain('userMd')
})

test('Import takes that file back as the API takes it, and says what it replaces', () => {
  const text = teamTemplateFileText(launch)
  const fresh = importPlan(text, [])
  expect(fresh).toEqual({
    input: {
      id: 'launch-crew',
      name: 'Launch crew',
      userMd: 'Ship on Fridays.',
      policyMode: 'restricted',
      readsAboutYou: false,
      slots: launch.slots,
      edges: launch.edges,
    },
    replaces: null,
  })
  const again = importPlan(text, [launch])
  expect('input' in again && again.replaces?.id).toBe('launch-crew')
})

test('Import refuses what is not a template, and a file from before 0.77.0 with the CLI’s hint', () => {
  expect(importPlan('not json', [])).toEqual({
    problem: 'The file is not JSON: choose one that Export or the CLI wrote.',
  })
  expect(importPlan('[]', [])).toEqual({
    problem: 'The JSON is not a Team template: it needs an "id".',
  })
  expect(importPlan('{"name":"No id"}', [])).toEqual({ problem: 'The JSON needs an "id".' })
  expect(importPlan('{"id":"x","slots":{}}', [])).toEqual({ problem: '"slots" must be a list.' })
  const old = JSON.stringify({
    id: 'launch-crew',
    name: 'Launch crew',
    userMd: 'Ship on Fridays.',
    slots: [{ profileId: 'writer', agentName: 'Quill' }],
  })
  expect(importPlan(old, [])).toEqual({
    problem:
      'This file was exported before 0.77.0: rename "userMd" to "aboutYou" and each slot\'s "profileId" to "agentTemplate".',
  })
})

test('a malformed file says what is wrong with it, in the file’s words, and never throws', () => {
  const plan = (file: object) => importPlan(JSON.stringify({ id: 'crew', ...file }), [])
  const slot = { agentTemplate: 'writer', agentName: 'Quill' }
  // The shapes that once threw a TypeError: a slot that is null, or not an object.
  expect(plan({ slots: [null] })).toEqual({ problem: 'Slot 0 must be an object.' })
  expect(plan({ slots: [slot, 'Quill'] })).toEqual({ problem: 'Slot 1 must be an object.' })
  expect(plan({ slots: [slot, [1, 2]] })).toEqual({ problem: 'Slot 1 must be an object.' })
  expect(plan({ slots: [{ agentName: 'Quill' }] })).toEqual({
    problem: 'Slot 0 needs "agentTemplate": the ID of an Agent template.',
  })
  expect(plan({ slots: [{ agentTemplate: 7, agentName: 'Quill' }] })).toEqual({
    problem: 'Slot 0 needs "agentTemplate": the ID of an Agent template.',
  })
  expect(plan({ slots: [{ agentTemplate: 'writer' }] })).toEqual({
    problem: 'Slot 0 needs "agentName".',
  })
  expect(plan({ name: 7 })).toEqual({ problem: '"name" must be text.' })
  expect(plan({ aboutYou: { text: 'x' } })).toEqual({ problem: '"aboutYou" must be text or null.' })
  expect(plan({ readsAboutYou: 'yes' })).toEqual({
    problem: '"readsAboutYou" must be true or false.',
  })
  expect(plan({ edges: { from: 0, to: 1 } })).toEqual({ problem: '"edges" must be a list.' })
  expect(importPlan('null', [])).toEqual({
    problem: 'The JSON is not a Team template: it needs an "id".',
  })
  expect(importPlan('"crew"', [])).toEqual({
    problem: 'The JSON is not a Team template: it needs an "id".',
  })
  // What the daemon checks goes as it is, and the daemon says which slot is wrong.
  const passed = plan({ slots: [{ ...slot, reasoningLevel: 'loud' }], edges: [{ from: 0 }] })
  expect('input' in passed && passed.input.slots).toEqual([
    { profileId: 'writer', agentName: 'Quill', reasoningLevel: 'loud' },
  ])
  expect('input' in passed && passed.input.edges).toEqual([{ from: 0 }])
})
