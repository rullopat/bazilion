import type { AboutYou, SetAboutYouRequest } from '@bazilion/api-types'
import { defineCommand } from 'citty'
import { createClient } from '../client.ts'
import { givenText, textFlags } from '../command-helpers.ts'

const showCmd = defineCommand({
  meta: { name: 'show', description: 'Print About you' },
  async run() {
    const { text } = await createClient().get<AboutYou>('/api/about-you')
    process.stdout.write(text)
    if (text && !text.endsWith('\n')) process.stdout.write('\n')
  },
})

const setCmd = defineCommand({
  meta: {
    name: 'set',
    description: 'Replace About you (from --file, --from-stdin, or inline text)',
  },
  args: textFlags,
  async run({ args }) {
    const text = await givenText(args)
    const body: SetAboutYouRequest = { text }
    await createClient().put('/api/about-you', body)
    console.log(
      `updated About you (${Buffer.byteLength(text, 'utf8')} bytes); Agents read it from their next turn`,
    )
  },
})

const clearCmd = defineCommand({
  meta: { name: 'clear', description: 'Clear About you to empty' },
  async run() {
    const body: SetAboutYouRequest = { text: '' }
    await createClient().put('/api/about-you', body)
    console.log('cleared About you')
  },
})

export const aboutYouCommand = defineCommand({
  meta: {
    name: 'about-you',
    description:
      "What every Team's Agents are told about you (a Team's own notes: `bazilion team user-md`)",
  },
  subCommands: { show: showCmd, set: setCmd, clear: clearCmd },
})
