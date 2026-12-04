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
