// What an Agent is doing, said while it does it (BAZ-164): the line under its conversation and
// under its name in the list says what its model is at (waited for, loaded first, reading, with
// how far), and a script is captioned with what it says it is for.

import { expect as pw } from '@playwright/test'
import { expect, test } from 'vitest'
import { DEMO_MODEL } from './demo.ts'
import { startSlowSwap } from './swap-stand-in.ts'
import { instance, model, open, removeAgent, startWeb, withWriter } from './web.ts'

startWeb()

/** The chat model of the llama-swap stand-in. */
const SWAP_MODEL = 'qwen4-35b'

test('a working Agent says what its model is at, and a script says what it is for', async () => {
  await withWriter('Scout', async ({ session, page, log, say }) => {
    await say('Compare the offers with a script.')
    // Its model has been asked and has said nothing yet: it is waited for, by name, and the
    // seconds count up without the page asking.
    const line = page.getByText(/^Scout is working: /)
    const waiting = `^Scout is working: waiting for ${DEMO_MODEL}`
    await pw(line).toHaveText(new RegExp(`${waiting}(, 1 s)?$`), { timeout: 10_000 })
    await pw(line).toHaveText(new RegExp(`${waiting}, [12] s$`), { timeout: 10_000 })
    // The list says the same under the Agent's name.
    const row = page
      .getByRole('navigation', { name: 'Teams and Agents' })
      .getByRole('link', { name: /^Scout/ })
    await pw(row).toContainText(`Working: waiting for ${DEMO_MODEL}`)

    // It says a few words, then writes a script, which takes a while and shows nowhere until it
    // is whole: the line says so, by the script's first line once that is written.
    await pw(log).toContainText('I will compare them in one script.', { timeout: 10_000 })
    await pw(line).toHaveText('Scout is working: writing the script “Compare the three offers”', {
      timeout: 10_000,
    })

    // The script runs: its step is named by that line and shows the call it is at, and the
    // list says both in a line.
    const step = log.getByRole('button', { name: /^Ran the script Compare the three offers/ })
    await pw(step).toBeVisible({ timeout: 10_000 })
    await pw(row).toContainText(
      'Working: running the script “Compare the three offers”, running a command',
    )
    await pw(log).toContainText('… bash sleep 3 && echo spring')
    await pw(line).toHaveCount(0)

    await pw(log).toContainText('The spring offer is the best of the three.', { timeout: 30_000 })
    await pw(log).toHaveAttribute('aria-busy', 'false', { timeout: 20_000 })
    await pw(line).toHaveCount(0)
    await pw(row).not.toContainText('Working')

    // Opened, the step lists the call it made with what it worked on, then the script itself.
    await step.click()
    await pw(log).toContainText('✓ bash sleep 3 && echo spring')
    await pw(log).toContainText('// Compare the three offers')
    expect(session.problems).toEqual([])
  })
})

test('a script that does not say what it is for is captioned with what it called', async () => {
  await withWriter('Adder', async ({ session, log, say }) => {
    await say('Add the two lists with a script.')
    await pw(log).toContainText('Both lists are added.', { timeout: 30_000 })
    await pw(log).toHaveAttribute('aria-busy', 'false', { timeout: 20_000 })
    await pw(log.getByRole('button', { name: /^Ran a script that called bash ×2/ })).toBeVisible()
    expect(session.problems).toEqual([])
  })
})

test('a model on a llama.cpp server says how far it has read what it was sent', async () => {
  // The same stand-in, connected as a llama.cpp server: a request to it asks how far it is.
  await instance.api('/api/config/providers/llamacpp/connect', {
    method: 'POST',
    body: { fields: { LLAMACPP_URL: model.url }, models: [DEMO_MODEL], test: false },
  })
  const { agent } = await instance.api<{ agent: { id: string } }>('/api/agents', {
    body: {
      profileId: 'default',
      name: 'Reader',
      teamId: 'launch',
      model: `llamacpp:${DEMO_MODEL}`,
    },
  })
  try {
    const session = await open()
    await session.go(`/?agent=${agent.id}`)
    const page = session.page
    const log = page.getByRole('log', { name: 'Conversation with Reader' })
    await page.getByPlaceholder('Message Reader').fill('Read the long brief.')
    await page.keyboard.press('Enter')
    // What it reads anew (9,000 tokens less the 1,000 its server had), by how far it is, with
    // how long the rest takes at the pace so far.
    const line = page.getByText(/^Reader is working: /)
    const reading = /^Reader is working: reading 8k tokens, (\d+)%(, about \d+ s left)?$/
    await pw(line).toHaveText(reading, { timeout: 15_000 })
    const percent = async () => Number(reading.exec((await line.textContent()) ?? '')?.[1])
    const first = await percent()
    await pw.poll(percent, { timeout: 10_000 }).toBeGreaterThan(first)
    await pw(line).toHaveText(/, about \d+ s left$/)
    await pw(log).toContainText('The brief is read.', { timeout: 30_000 })
    await pw(log).toHaveAttribute('aria-busy', 'false', { timeout: 20_000 })
    await pw(line).toHaveCount(0)
    expect(session.problems).toEqual([])
  } finally {
    await instance.api(`/api/agents/${agent.id}/cancel`, { method: 'POST' }).catch(() => {})
    await removeAgent(agent.id)
    await instance.api('/api/config/providers/llamacpp', { method: 'DELETE' }).catch(() => {})
  }
})

test('a model that a llama-swap server loads first says where the load is, then how far it reads', async () => {
  // A llama-swap server whose model is not loaded: it holds the first request while it loads
  // the model, and says where the load is to whoever follows its status.
  const swap = await startSlowSwap({
    model: SWAP_MODEL,
    window: 524_288,
    stages: [
      { message: 'Loading weights', progress: 0.05, ms: 4_500 },
      { message: 'Preparing sessions and cache', progress: 0.9, ms: 2_500 },
    ],
    reads: { total: 21_000, cache: 3_000, pieces: 16, every: 250 },
    reply: 'The brief asks for three offers by Friday.',
  })
  let agentId: string | undefined
  try {
    await instance.api('/api/config/providers/llama-swap/connect', {
      method: 'POST',
      body: { fields: { LLAMA_SWAP_URL: swap.url }, models: [SWAP_MODEL], test: false },
    })
    const { agent } = await instance.api<{ agent: { id: string } }>('/api/agents', {
      body: {
        profileId: 'default',
        name: 'Loader',
        teamId: 'launch',
        model: `llama-swap:${SWAP_MODEL}`,
      },
    })
    agentId = agent.id
    const session = await open()
    await session.go(`/?agent=${agent.id}`)
    const page = session.page
    const log = page.getByRole('log', { name: 'Conversation with Loader' })
    await page.getByPlaceholder('Message Loader').fill('Read the long brief.')
    await page.keyboard.press('Enter')

    // The server's own words for where the load is, and how long the model has been waited
    // for: the seconds go on while the server says nothing new.
    const line = page.getByText(/^Loader is working: /)
    const loading = `Loader is working: loading ${SWAP_MODEL}`
    await pw(line).toHaveText(new RegExp(`^${loading}: loading weights(, \\d+ s)?$`), {
      timeout: 15_000,
    })
    await pw(line).toHaveText(new RegExp(`^${loading}: loading weights, [2-9] s$`), {
      timeout: 10_000,
    })
    const row = page
      .getByRole('navigation', { name: 'Teams and Agents' })
      .getByRole('link', { name: /^Loader/ })
    await pw(row).toContainText(`Working: loading ${SWAP_MODEL}: loading weights`)
    await pw(line).toHaveText(new RegExp(`^${loading}: preparing sessions and cache, \\d+ s$`), {
      timeout: 10_000,
    })

    // Loaded, it reads what it was sent: 21,000 tokens less the 3,000 its server had.
    await pw(line).toHaveText(/^Loader is working: reading 18k tokens, \d+%/, { timeout: 15_000 })
    await pw(log).toContainText('The brief asks for three offers by Friday.', { timeout: 30_000 })
    await pw(log).toHaveAttribute('aria-busy', 'false', { timeout: 20_000 })
    await pw(line).toHaveCount(0)
    await pw(row).not.toContainText('Working')
    expect(session.problems).toEqual([])
  } finally {
    if (agentId) {
      await instance.api(`/api/agents/${agentId}/cancel`, { method: 'POST' }).catch(() => {})
      await removeAgent(agentId)
    }
    await instance.api('/api/config/providers/llama-swap', { method: 'DELETE' }).catch(() => {})
    await swap.close()
  }
})
