// Setup: accounts, apps, models per ability, and the first run.

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect as pw } from '@playwright/test'
import type { Locator } from 'playwright'
import { expect, test } from 'vitest'
import { PNG, selector, startSwap, WAV } from '../apps/daemon/test/lib/llama-swap-server.ts'
import { accessibilityProblems } from './accessibility.ts'
import { signIn } from './browser.ts'
import { startInstance } from './instance.ts'
import {
  ANIMATIONS_OVER,
  browser,
  ids,
  instance,
  model,
  open,
  removeAgent,
  sessions,
  startWeb,
} from './web.ts'

startWeb()

test('a common connection asks only for what it needs and keeps its secret', async () => {
  const session = await open()
  await session.go('/config/accounts')
  await session.page.getByRole('button', { name: 'Add', exact: true }).click()
  const all = session.page.getByRole('dialog', { name: 'Add an account or app' })
  await all.getByRole('searchbox', { name: 'Search accounts and apps' }).fill('notion')
  await all.getByRole('button', { name: /^Notion/ }).click()
  const dialog = session.page.getByRole('dialog', { name: 'Connect Notion' })
  const add = dialog.getByRole('button', { name: 'Connect Notion' })
  await pw(add).toBeDisabled()
  // Checked once it has faded in: halfway, its colours are blended with the page behind it.
  await session.page.evaluate(
    // A cancelled animation rejects its `finished`: it is over all the same.
    `Promise.allSettled(document.getAnimations()
      .filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity)
      .map((animation) => animation.finished))`,
  )
  expect(await accessibilityProblems(session.page, 'the Connect Notion dialog')).toEqual([])
  await dialog.getByLabel('Integration secret').fill('ntn_PRIVATE_E2E_VALUE')
  // What the app would download and run is never started here.
  await session.page.route('**/api/mcp-servers/*/check', (route) => route.abort())
  await add.click()
  await pw(dialog).toBeHidden()
  try {
    // Its own page, with the secret by its name alone.
    await pw(session.page.getByRole('heading', { level: 1, name: 'notion' })).toBeVisible()
    await pw(session.page.getByRole('region', { name: 'Keys and variables' })).toContainText(
      'NOTION_TOKEN',
    )
    expect(await session.page.content()).not.toContain('ntn_PRIVATE_E2E_VALUE')
    // The refused look was this test's own.
    expect(session.problems.filter((problem) => !/check|ERR_FAILED/.test(problem))).toEqual([])
  } finally {
    // No later turn may start it: it would download the server.
    const { servers } = await instance.api<{ servers: Array<{ id: string }> }>('/api/mcp-servers')
    for (const server of servers)
      await instance.api(`/api/mcp-servers/${server.id}`, { method: 'DELETE' })
  }
})

test('a model whose server does not say its window gets one set by hand, and its row says so', async () => {
  const { providers } = await instance.api<{ providers: Array<{ id: string; models: string[] }> }>(
    '/api/config/providers',
  )
  const before = providers.find((provider) => provider.id === 'lmstudio')?.models ?? []
  // A model the stand-in has not loaded: LM Studio says no window for it.
  await instance.api('/api/config/providers/lmstudio/models', {
    method: 'PUT',
    body: { models: [...before, 'unloaded-model'] },
  })
  try {
    const session = await open()
    await session.go('/config/accounts?open=lmstudio')
    const chat = session.page.getByRole('region', { name: 'Chat models' })
    await pw(chat).toContainText('Context window not known')
    await chat.getByRole('button', { name: 'Set the context window of unloaded-model' }).click()
    const dialog = session.page.getByRole('dialog', { name: 'Context window of unloaded-model' })
    await session.page.evaluate(
      `Promise.allSettled(document.getAnimations()
        .filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity)
        .map((animation) => animation.finished))`,
    )
    expect(await accessibilityProblems(session.page, 'the context window dialog')).toEqual([])
    const save = dialog.getByRole('button', { name: 'Save' })
    await dialog.getByLabel('Tokens').fill('a lot')
    await pw(save).toBeDisabled()
    await dialog.getByLabel('Tokens').fill('24,576')
    await save.click()
    await pw(dialog).toBeHidden()
    await pw(chat).toContainText('25k context, set by you')
    // The stand-in's own model keeps the window its server says.
    await pw(chat).toContainText('33k context, from the server')
    expect(session.problems).toEqual([])
  } finally {
    // Taking the model out of Chat forgets its window too.
    await instance.api('/api/config/providers/lmstudio/models', {
      method: 'PUT',
      body: { models: before },
    })
  }
})

test("a local server's list is read again on its page and in Chat models, and what it no longer lists is said", async () => {
  const { providers } = await instance.api<{ providers: Array<{ id: string; models: string[] }> }>(
    '/api/config/providers',
  )
  const before = providers.find((provider) => provider.id === 'lmstudio')?.models ?? []
  // In Chat, a model the server has since unloaded; the server has loaded another.
  await instance.api('/api/config/providers/lmstudio/models', {
    method: 'PUT',
    body: { models: [...before, 'unloaded-model'] },
  })
  model.setModels([model.model, 'paper-writer-8b'])
  try {
    const session = await open()
    const { page } = session
    await session.go('/config/accounts?open=lmstudio')
    const sheet = page.getByRole('region', { name: 'Chat models' })
    await sheet.getByRole('button', { name: 'Refresh' }).click()
    await pw(sheet).toContainText(
      'The server also lists 1 model that is not in Chat: paper-writer-8b. Choose models to add it.',
    )
    const gone = sheet.getByText('No longer listed by the server')
    await pw(gone).toHaveCount(1)
    expect(await accessibilityProblems(page, 'a provider read again on its page')).toEqual([])

    // Loaded again: nothing is said about it.
    model.setModels([model.model, 'paper-writer-8b', 'unloaded-model'])
    await sheet.getByRole('button', { name: 'Refresh' }).click()
    await pw(gone).toHaveCount(0)

    await sheet.getByRole('button', { name: 'Choose models' }).click()
    const picker = page.getByRole('dialog', { name: 'Chat models' })
    const part = picker.getByRole('region', { name: 'LM Studio' })
    await part.getByRole('checkbox', { name: /paper-writer-8b/ }).check()
    // The server unloads what was just ticked and loads another: the tick stays, and says so.
    model.setModels([model.model, 'unloaded-model', 'paper-writer-14b'])
    await part.getByRole('button', { name: "Refresh LM Studio's list" }).click()
    await pw(part.getByRole('checkbox', { name: /paper-writer-14b/ })).not.toBeChecked()
    const ticked = part.getByRole('checkbox', { name: /paper-writer-8b/ })
    await pw(ticked).toBeChecked()
    await pw(part.locator('label').filter({ hasText: 'paper-writer-8b' })).toContainText(
      'No longer listed by the server',
    )
    expect(await accessibilityProblems(page, 'Chat models read again')).toEqual([])
    await picker.getByRole('button', { name: 'Cancel' }).click()
    await pw(picker).toBeHidden()
    expect(session.problems).toEqual([])
  } finally {
    model.setModels([model.model])
    await instance.api('/api/config/providers/lmstudio/models', {
      method: 'PUT',
      body: { models: before },
    })
  }
})

test('llama-swap’s models are offered on the page of what they make, and its own page says where the others go', async () => {
  const swap = await startSwap()
  try {
    await instance.api('/api/config/providers/llama-swap/connect', {
      method: 'POST',
      body: { fields: { LLAMA_SWAP_URL: swap.url }, models: ['chat'], test: false },
    })
    const session = await open()
    const { page } = session
    await session.go('/config?open=images')
    const card = page.getByRole('region', { name: 'For every Agent' })
    await card.getByRole('combobox', { name: 'Default model' }).click()
    await page.getByRole('option', { name: /qwen-image-2\.1-turbo.*llama-swap/ }).click()
    await pw(card).toContainText('Not saved yet')
    await page.evaluate(ANIMATIONS_OVER)
    expect(await accessibilityProblems(page, 'Images with a llama-swap model')).toEqual([])
    await card.getByRole('button', { name: 'Save' }).click()
    await pw(card.getByRole('button', { name: 'Save' })).toBeDisabled()
    await pw(page.getByRole('list', { name: 'Models you can choose from' })).toContainText(
      'Runs on your llama-swap server',
    )
    const { images } = await instance.api<{ images: { selected: string } }>('/api/config/models')
    expect(images.selected).toBe('llama-swap:qwen-image-2.1-turbo')

    await session.go('/config/accounts?open=llama-swap')
    const sheet = page.getByRole('region', { name: 'Chat models' })
    await sheet.getByRole('button', { name: 'Refresh' }).click()
    // Every name it lists for chat that is not in Chat, and the lines it has a model for that
    // have none (BAZ-168): Images has one, chosen above.
    await pw(sheet).toContainText(
      'Not in use yet: 4 chat models (qwen4-35b, qwen4, qwen4-35b-1m, chat-1m), and a model for Picture to SVG, Video, Music and sound, Transcription, Speech, Voice design, Voice cloning, Decisions, Moderation and Memory search.',
    )
    await pw(sheet).toContainText(
      'Its other models are chosen elsewhere: qwen-image-2.1-turbo under Images; qwen3-tts-customvoice under Speech; qwen3-tts-voicedesign under Voice design; qwen3-tts-base under Voice cloning; qwen3-asr under Transcription; minimax-h3 under Video; yue2-3b under Music and sound; embeddinggemma-2 and qwen3-reranker-0.6b under Memory search; qwen3guard-gen-4b under Moderation; pplx-decider-flash-v1.3 under Decisions; unlimited-svg under Picture to SVG.',
    )
    await pw(sheet).not.toContainText('Bazilion does not use')

    // Its chat model's own reasoning levels are the ones offered; the level a template already has
    // stays in the list, with the one the model answers at.
    await instance.api('/api/profiles', {
      method: 'POST',
      body: { id: 'levels', name: 'Levels', defaultModel: 'llama-swap:chat' },
    })
    await session.go('/templates/agents/levels')
    const settings = page.getByRole('region', { name: 'Settings' })
    await pw(settings).toContainText('chat has no medium: it answers at high.')
    const reasoning = settings.getByRole('combobox', { name: 'Reasoning' })
    await reasoning.click()
    await pw(page.getByRole('option')).toHaveText([
      'Model’s default (high)',
      'off',
      'low',
      'medium',
      'high',
      'xhigh',
    ])
    await page.getByRole('option', { name: 'low', exact: true }).click()
    await pw(settings).not.toContainText('it answers at')
    await reasoning.click()
    await pw(page.getByRole('option')).toHaveText([
      'Model’s default (high)',
      'off',
      'low',
      'high',
      'xhigh',
    ])
    await page.getByRole('option', { name: 'Model’s default (high)' }).click()
    await pw(reasoning).toHaveText('Model’s default (high)')
    await settings.getByRole('button', { name: 'Save' }).click()
    await pw(settings).toContainText('Saved.')
    expect(
      (await instance.api<{ profile: unknown }>('/api/profiles/levels')).profile,
    ).toMatchObject({ reasoningLevel: 'default' })
    await instance.api('/api/profiles/levels', { method: 'DELETE' })
    expect(session.problems).toEqual([])
  } finally {
    // Removing it takes its models out of the settings that chose them.
    await instance.api('/api/config/providers/llama-swap', { method: 'DELETE' })
    await swap.stop()
  }
})

test('connecting llama-swap takes everything it lists, each part with a tick before anything is saved, and a connected one adds what it lists since', async () => {
  const swap = await startSwap()
  const models = () => instance.api<ModelsSaved>('/api/config/models')
  type ModelsSaved = { chat: { value: string }[] } & Record<string, { selected?: string }>
  try {
    const session = await open()
    const { page } = session
    await session.go('/config/accounts')
    await page.getByRole('button', { name: 'Add', exact: true }).click()
    const all = page.getByRole('dialog', { name: 'Add an account or app' })
    await all.getByRole('searchbox', { name: 'Search accounts and apps' }).fill('llama-swap')
    await all.getByRole('button', { name: /^llama-swap/ }).click()
    const dialog = page.getByRole('dialog', { name: 'Connect llama-swap' })
    // The stand-in answers at an address of its own: typed, its list is read.
    const address = dialog.getByLabel('Address')
    await address.fill(swap.url)
    await address.press('Enter')
    const chat = dialog.getByRole('group', { name: /^Models your Agents can use/ })
    const boxes = chat.getByRole('checkbox')
    await pw(boxes).toHaveCount(5)
    // Every name it lists for chat is ticked, the one that is asked for a reply first; a mark
    // that every row would carry is on none.
    await pw(chat.locator('label')).toContainText([
      /^chat/,
      /^qwen4-35b/,
      /^qwen4/,
      /^qwen4-35b-1m/,
      /^chat-1m/,
    ])
    for (const box of await boxes.all()) await pw(box).toBeChecked()
    await pw(chat).not.toContainText('Suggested')
    await pw(dialog).toContainText(
      'The test sends one short message to chat, the first one ticked.',
    )

    // Each line of What Agents can do that has no model, with the model it would get.
    const fills = dialog.getByRole('group', { name: /^What else your Agents can do with it/ })
    await pw(fills.locator('label')).toHaveText([
      /^Images\s*image, now qwen-image-2\.1-turbo$/,
      /^Picture to SVG\s*svg, now unlimited-svg$/,
      /^Video\s*video, now minimax-h3$/,
      /^Music and sound\s*music, now yue2-3b$/,
      /^Transcription\s*transcribe, now qwen3-asr$/,
      /^Speech\s*speech, now qwen3-tts-customvoice$/,
      /^Voice design\s*speech-design, now qwen3-tts-voicedesign$/,
      /^Voice cloning\s*speech-clone, now qwen3-tts-base$/,
      /^Decisions\s*decide, now pplx-decider-flash-v1\.3$/,
      /^Moderation\s*guard, now qwen3guard-gen-4b$/,
      /^Memory search\s*by meaning with embed, now embeddinggemma-2 · reranked by rerank, now qwen3-reranker-0\.6b$/,
    ])
    for (const box of await fills.getByRole('checkbox').all()) await pw(box).toBeChecked()
    await page.evaluate(ANIMATIONS_OVER)
    expect(await accessibilityProblems(page, 'connecting llama-swap, everything ticked')).toEqual(
      [],
    )
    // Looking stored nothing; one line is left as it is.
    expect((await models()).images?.selected).toBe('off')
    await fills.getByRole('checkbox', { name: /^Video/ }).uncheck()
    await dialog.getByRole('button', { name: 'Connect and test' }).click()

    const done = page.getByRole('dialog', { name: 'llama-swap', exact: true })
    await pw(done.getByRole('status')).toContainText('llama-swap is connected')
    await pw(done.getByRole('status')).toContainText('5 models are in Chat.')
    await pw(done.getByRole('status')).toContainText(
      'Its models now do images, picture to SVG, music and sound, transcription, speech, voice design, voice cloning, decisions, moderation and memory search.',
    )
    await pw(done.getByRole('status')).toContainText('It can also be chosen for video.')
    const asked = swap.received.filter((request) => request.path === '/v1/chat/completions')
    expect(asked.map((request) => request.json?.model)).toEqual(['chat'])
    const saved = await models()
    expect(
      saved.chat.map((entry) => entry.value).filter((value) => value.startsWith('llama-swap:')),
    ).toEqual([
      'llama-swap:chat',
      'llama-swap:qwen4-35b',
      'llama-swap:qwen4',
      'llama-swap:qwen4-35b-1m',
      'llama-swap:chat-1m',
    ])
    expect(
      [
        'images',
        'svg',
        'video',
        'audio',
        'transcription',
        'speech',
        'voice-design',
        'voice-cloning',
        'decisions',
        'moderation',
      ].map((ability) => saved[ability]?.selected),
    ).toEqual([
      'llama-swap:image',
      'llama-swap:svg',
      'off',
      'llama-swap:music',
      'llama-swap:transcribe',
      'llama-swap:speech',
      'llama-swap:speech-design',
      'llama-swap:speech-clone',
      'llama-swap:decide',
      'llama-swap:guard',
    ])
    const search = await instance.api<{ chosen: string; embeddings?: string; reranker?: string }>(
      '/api/config/memory-search',
    )
    expect(search).toMatchObject({
      chosen: 'reranked',
      embeddings: 'llama-swap:embed',
      reranker: 'llama-swap:rerank',
    })
    await done.getByRole('button', { name: 'Done' }).click()
    await pw(done).toBeHidden()

    // Its page, once the server lists a model more: what is not in use is said, and added from
    // one dialog where everything is ticked.
    const listed: unknown[] = swap.listed.data
    const chatModel = (id: string) => ({
      id,
      architecture: { input_modalities: ['text'], output_modalities: ['text'] },
      context_window: 131_072,
      meta: { llamaswap: { type: 'model', aliases: [] } },
      status: { value: 'unloaded' },
    })
    listed.push(chatModel('newcomer'))
    await session.go('/config/accounts?open=llama-swap')
    const sheet = page.getByRole('region', { name: 'Chat models' })
    await sheet.getByRole('button', { name: 'Refresh' }).click()
    await pw(sheet).toContainText('Not in use yet: 1 chat model (newcomer), and a model for Video.')
    await sheet.getByRole('button', { name: 'Add everything' }).click()
    const take = page.getByRole('dialog', { name: 'Add what llama-swap lists' })
    await pw(take.getByRole('checkbox', { name: /^newcomer/ })).toBeChecked()
    await pw(take.getByRole('checkbox', { name: /^Video/ })).toBeChecked()
    await pw(take.getByRole('checkbox')).toHaveCount(2)
    await page.evaluate(ANIMATIONS_OVER)
    expect(await accessibilityProblems(page, 'adding what a connected server lists')).toEqual([])
    // Unticked, nothing is left to add; ticked again, both are saved together.
    await take.getByRole('checkbox', { name: /^newcomer/ }).uncheck()
    await take.getByRole('checkbox', { name: /^Video/ }).uncheck()
    await pw(take.getByRole('button', { name: 'Add', exact: true })).toBeDisabled()
    expect((await models()).video?.selected).toBe('off')
    await take.getByRole('checkbox', { name: /^newcomer/ }).check()
    await take.getByRole('checkbox', { name: /^Video/ }).check()
    await take.getByRole('button', { name: 'Add 2' }).click()
    await pw(take).toBeHidden()
    await pw(sheet).toContainText('Everything the server lists is in use.')
    await pw(sheet.getByRole('button', { name: 'Add everything' })).toHaveCount(0)
    const after = await models()
    expect(after.video?.selected).toBe('llama-swap:video')
    expect(after.chat.map((entry) => entry.value)).toContain('llama-swap:newcomer')
    expect(session.problems).toEqual([])

    // What the dialog shows is held against the server's list and the settings when it saves.
    // The server lists one model more, and Video is without a model again.
    listed.push(chatModel('latecomer'))
    await instance.api('/api/config/fields/BAZILION_VIDEO_MODEL', { method: 'DELETE' })
    await sheet.getByRole('button', { name: 'Refresh' }).click()
    await pw(sheet).toContainText(
      'Not in use yet: 1 chat model (latecomer), and a model for Video.',
    )
    await sheet.getByRole('button', { name: 'Add everything' }).click()
    await pw(take.getByRole('checkbox')).toHaveCount(2)
    // Meanwhile, elsewhere: Video gets None, and a terminal adds a model the server lists since.
    listed.push(chatModel('from-a-terminal'))
    await instance.api('/api/config/fields/BAZILION_VIDEO_MODEL', {
      method: 'PUT',
      body: { value: 'off' },
    })
    await instance.api('/api/config/providers/llama-swap/models', {
      method: 'PUT',
      body: { add: ['from-a-terminal'] },
    })
    await take.getByRole('button', { name: 'Add 2' }).click()
    // Nothing is saved; the dialog says why, and shows what the list says now.
    await pw(take.getByRole('alert')).toContainText(
      'BAZILION_VIDEO_MODEL is not what llama-swap would fill now',
    )
    await pw(take.getByRole('alert')).toContainText(
      'Nothing was saved. This is what its list says now.',
    )
    await pw(take.getByRole('checkbox')).toHaveCount(1)
    await pw(take.getByRole('checkbox', { name: /^latecomer/ })).toBeChecked()
    expect((await models()).chat.map((entry) => entry.value)).not.toContain('llama-swap:latecomer')
    await page.evaluate(ANIMATIONS_OVER)
    expect(await accessibilityProblems(page, 'a refused addition, read again')).toEqual([])
    await take.getByRole('button', { name: 'Add 1' }).click()
    await pw(take).toBeHidden()
    // None stays None, and the model the terminal added is in Chat beside the new one.
    const kept = await models()
    expect(kept.video?.selected).toBe('off')
    expect(kept.chat.map((entry) => entry.value)).toEqual(
      expect.arrayContaining([
        'llama-swap:newcomer',
        'llama-swap:from-a-terminal',
        'llama-swap:latecomer',
      ]),
    )
    await pw(sheet).toContainText('Everything the server lists is in use.')

    // Connected again over its page, the page no longer says what it read of the server
    // before: another address is another server's list.
    await page.getByRole('button', { name: 'Change the address' }).click()
    const again = page.getByRole('dialog', { name: 'Connect llama-swap' })
    await pw(again.getByRole('checkbox').first()).toBeChecked()
    await again.getByRole('button', { name: 'Connect and test' }).click()
    const redone = page.getByRole('dialog', { name: 'llama-swap', exact: true })
    await redone.getByRole('button', { name: 'Done' }).click()
    await pw(redone).toBeHidden()
    await pw(sheet.getByRole('button', { name: 'Refresh' })).toBeVisible()
    await pw(sheet).not.toContainText('Everything the server lists is in use.')
    // The refusal is the only request that failed.
    expect(session.problems.filter((problem) => !/\b409\b/.test(problem))).toEqual([])
  } finally {
    // Removing it takes its models out of the settings that chose them, and the way of
    // searching notes that it set with them.
    await instance.api('/api/config/providers/llama-swap', { method: 'DELETE' })
    await instance.api('/api/config/fields/BAZILION_VIDEO_MODEL', { method: 'DELETE' })
    await swap.stop()
  }
})

test('llama-swap is taken whole by what its list says: a long list shows every name it ticks, and models the list says nothing of wait to be chosen', async () => {
  const swap = await startSwap()
  // An address where a server was and is no more: nothing answers there.
  const gone = await startSwap()
  const away = gone.url
  await gone.stop()
  try {
    const session = await open()
    const { page } = session
    // The form of a llama-swap whose saved address is `saved`, opened from its page: the form
    // asks that address first, whatever answers at the usual one on this computer.
    const form = async (saved: string) => {
      await instance.api('/api/config/fields/LLAMA_SWAP_URL', {
        method: 'PUT',
        body: { value: saved },
      })
      await session.go('/config/accounts?open=llama-swap')
      const status = page.getByRole('status').filter({ hasText: 'Saved, not in use' })
      await status.getByRole('button', { name: 'Connect' }).click()
      return page.getByRole('dialog', { name: 'Connect llama-swap' })
    }
    const entry = (id: string) => ({ id, meta: { llamaswap: { type: 'model', aliases: [] } } })

    // More chat models than a long catalog shows at once: each is ticked, so each is shown.
    swap.listed.data = Array.from({ length: 64 }, (_, index) => ({
      ...entry(`model-${String(index + 1).padStart(2, '0')}`),
      architecture: { input_modalities: ['text'], output_modalities: ['text'] },
      context_window: 131_072,
    })) as unknown as typeof swap.listed.data
    // Nothing answers at the address the form has, and it says so. The address corrected, the
    // list that arrives is shown as it is for a server that answered at once: the empty list
    // before it decides nothing.
    const long = await form(away)
    await pw(long).toContainText(`Nothing answers at ${away}`)
    const address = long.getByLabel('Address')
    await address.fill(swap.url)
    await address.press('Enter')
    const boxes = long
      .getByRole('group', { name: /^Models your Agents can use/ })
      .getByRole('checkbox')
    await pw(boxes).toHaveCount(64)
    await pw(boxes.last()).toBeChecked()
    await pw(long.getByRole('checkbox', { name: /^model-64/ })).toBeChecked()
    await pw(long).not.toContainText('search to narrow them down')
    await pw(long.getByRole('searchbox')).toHaveCount(0)
    await long.getByRole('button', { name: 'Close' }).click()
    await pw(long).toBeHidden()

    // A list that says nothing of its models, as a llama-swap configured without such facts
    // gives it: they are offered for chat as any server's are, one is suggested, none is taken.
    const names = [
      'llama3-8b',
      'nomic-embed-text',
      'bge-reranker',
      'whisper-large',
      'phi-4-mini',
      'gemma-3-4b',
      'mistral-small',
      'qwen3-4b',
    ]
    swap.listed.data = names.map(entry) as unknown as typeof swap.listed.data
    const dialog = await form(swap.url)
    const chat = dialog.getByRole('group', { name: /^Models your Agents can use/ })
    await pw(chat.getByRole('checkbox')).toHaveCount(1)
    await pw(chat.getByRole('checkbox', { name: /^llama3-8b/ })).toBeChecked()
    await pw(chat.getByRole('button', { name: 'See all 8' })).toBeVisible()
    await pw(
      dialog.getByRole('group', { name: /^What else your Agents can do with it/ }),
    ).toHaveCount(0)
    await dialog.getByRole('button', { name: 'Connect and test' }).click()
    const done = page.getByRole('dialog', { name: 'llama-swap', exact: true })
    await pw(done.getByRole('status')).toContainText('llama-swap is connected')
    await pw(done.getByRole('status')).toContainText('1 model is in Chat.')
    await done.getByRole('button', { name: 'Open it' }).click()

    // Its page says which models it cannot place, and offers no way to add them unseen.
    const sheet = page.getByRole('region', { name: 'Chat models' })
    await sheet.getByRole('button', { name: 'Refresh' }).click()
    await pw(sheet).toContainText(
      `Its list does not say what 7 models are for, so they are not added with the rest: ${names.slice(1).join(', ')}. Choose models to add the ones that are chat models.`,
    )
    await pw(sheet.getByRole('button', { name: 'Add everything' })).toHaveCount(0)
    await pw(sheet).not.toContainText('Everything the server lists is in use.')
    await page.evaluate(ANIMATIONS_OVER)
    expect(await accessibilityProblems(page, 'a server whose list says nothing')).toEqual([])
    expect(session.problems).toEqual([])
  } finally {
    await instance.api('/api/config/providers/llama-swap', { method: 'DELETE' })
    await swap.stop()
  }
})

test('a llama-swap that asks for a key is connected with the key typed in its form, and a model taken out of Chat afterwards is not in use at once', async () => {
  const swap = await startSwap()
  swap.key = 'the-key-it-asks-for'
  try {
    const session = await open()
    const { page } = session
    // Its form, opened from its page with the stand-in's address saved: the form asks that
    // address, whatever answers at the usual one on this computer.
    await instance.api('/api/config/fields/LLAMA_SWAP_URL', {
      method: 'PUT',
      body: { value: swap.url },
    })
    await session.go('/config/accounts?open=llama-swap')
    const status = page.getByRole('status').filter({ hasText: 'Saved, not in use' })
    await status.getByRole('button', { name: 'Connect' }).click()
    const dialog = page.getByRole('dialog', { name: 'Connect llama-swap' })

    // The server answers and refuses its list: the form says what it wants, which is not a
    // server to start, and shows the field for it among the rarer settings.
    await pw(dialog).toContainText(
      `llama-swap at ${swap.url} asks for an API key. Type it under More settings.`,
    )
    await pw(dialog).not.toContainText('Nothing answers')
    const key = dialog.getByLabel('API key (only if llama-swap asks for one)')
    await pw(key).toBeVisible()
    const chat = dialog.getByRole('group', { name: /^Models your Agents can use/ })
    await pw(chat.getByRole('checkbox')).toHaveCount(0)
    await pw(dialog.getByRole('button', { name: 'Connect', exact: true })).toBeDisabled()
    await page.evaluate(ANIMATIONS_OVER)
    expect(await accessibilityProblems(page, 'a server that asks for a key')).toEqual([])

    // A key that is not the server's is said as that.
    await key.fill('another-key')
    await key.press('Enter')
    await pw(dialog).toContainText(
      `llama-swap at ${swap.url} does not take this API key. Type another under More settings.`,
    )
    // Its own, typed and not saved: the list is read with it, and everything is ticked as for
    // a server that asks for none.
    await key.fill('the-key-it-asks-for')
    await key.press('Enter')
    await pw(chat.getByRole('checkbox')).toHaveCount(5)
    await pw(chat.getByRole('checkbox', { name: /^chat\b/ }).first()).toBeChecked()
    await pw(dialog).not.toContainText('API key. Type')
    const more = dialog.getByRole('group', { name: /^What else your Agents can do with it/ })
    await pw(more.getByRole('checkbox', { name: /^Images/ })).toBeChecked()
    // Looking saved nothing: the key is still only in the form.
    const fields = async () =>
      (
        await instance.api<{
          providers: Array<{ id: string; fields: Array<{ envVar: string; set: boolean }> }>
        }>('/api/config/providers')
      ).providers
        .find((provider) => provider.id === 'llama-swap')
        ?.fields.find((field) => field.envVar === 'LLAMA_SWAP_API_KEY')
    expect((await fields())?.set).toBe(false)

    await dialog.getByRole('button', { name: 'Connect and test' }).click()
    const done = page.getByRole('dialog', { name: 'llama-swap', exact: true })
    await pw(done.getByRole('status')).toContainText('llama-swap is connected')
    await pw(done.getByRole('status')).toContainText('5 models are in Chat.')
    expect((await fields())?.set).toBe(true)
    // The short message of the test went with the key, and the key is nowhere on the page.
    const asked = swap.received.filter((request) => request.path === '/v1/chat/completions')
    expect(asked.map((request) => request.headers.get('authorization'))).toEqual([
      'Bearer the-key-it-asks-for',
    ])
    expect(await page.content()).not.toContain('the-key-it-asks-for')
    await done.getByRole('button', { name: 'Open it' }).click()

    // Its page reads the list with the saved key.
    const sheet = page.getByRole('region', { name: 'Chat models' })
    await sheet.getByRole('button', { name: 'Refresh' }).click()
    await pw(sheet).toContainText('Everything the server lists is in use.')

    // A model taken out of Chat is one more the server has that is not in use: said at once,
    // by the list the page has, and added again from there.
    // (Nobody runs on it, so it leaves without a question.)
    await sheet.getByRole('button', { name: 'Remove qwen4-35b-1m from Chat' }).click()
    await pw(sheet).toContainText('Not in use yet: 1 chat model (qwen4-35b-1m).')
    await pw(sheet).not.toContainText('Everything the server lists is in use.')
    await sheet.getByRole('button', { name: 'Add everything' }).click()
    const take = page.getByRole('dialog', { name: 'Add what llama-swap lists' })
    await pw(take.getByRole('checkbox')).toHaveCount(1)
    await pw(take.getByRole('checkbox', { name: /^qwen4-35b-1m/ })).toBeChecked()
    await take.getByRole('button', { name: 'Add 1' }).click()
    await pw(take).toBeHidden()
    await pw(sheet).toContainText('Everything the server lists is in use.')
    await pw(sheet.getByRole('button', { name: 'Remove qwen4-35b-1m from Chat' })).toBeVisible()

    // Refresh reads the page's own part with the list: what a terminal took out of Chat since
    // the page was opened is one more that is not in use, and its row is gone.
    await instance.api('/api/config/providers/llama-swap/models', {
      method: 'PUT',
      body: { models: ['chat', 'qwen4-35b', 'qwen4', 'qwen4-35b-1m'] },
    })
    await sheet.getByRole('button', { name: 'Refresh' }).click()
    await pw(sheet).toContainText('Not in use yet: 1 chat model (chat-1m).')
    await pw(sheet.getByRole('button', { name: 'Remove chat-1m from Chat' })).toHaveCount(0)

    // The server is given another key: its page says that it refuses, not that nothing answers.
    swap.key = 'a-key-given-later'
    await sheet.getByRole('button', { name: 'Refresh' }).click()
    await pw(sheet).toContainText(
      'llama-swap answers and does not list its models: 401 Unauthorized. It asks for an API key, or for another one than the one saved: see Settings, below.',
    )
    await pw(sheet).not.toContainText('Nothing answers')
    await page.evaluate(ANIMATIONS_OVER)
    expect(await accessibilityProblems(page, 'a server that refuses the saved key')).toEqual([])

    // The key it now asks for, saved under Settings: the list is asked again with it, without
    // Refresh, so the refusal is not left standing over a setting that answers it.
    const settings = page.getByRole('region', { name: 'Settings' })
    await settings.getByLabel('API key (only if llama-swap asks for one)').fill('a-key-given-later')
    await settings.getByRole('button', { name: 'save', exact: true }).click()
    await pw(sheet).toContainText('Not in use yet: 1 chat model (chat-1m).')
    await pw(sheet).not.toContainText('does not list its models')
    expect(await page.content()).not.toContain('a-key-given-later')
    expect(session.problems).toEqual([])
  } finally {
    await instance.api('/api/config/providers/llama-swap', { method: 'DELETE' })
    await swap.stop()
  }
})

test('what only a server of one’s own does has its line once the server lists a model for it', async () => {
  const swap = await startSwap()
  const session = await open()
  const { page } = session
  const group = (title: string) => page.getByRole('region', { name: title }).getByRole('link')
  const titles = async (title: string) =>
    (await group(title).allInnerTexts()).map((text) => text.split('\n')[0])
  // An Agent's own models, in its tab: the lines under one heading there.
  const own = async (heading: string) => {
    const lines = page
      .getByRole('heading', { name: heading })
      .locator('xpath=following-sibling::ul[1]')
      .getByRole('listitem')
    return (await lines.allInnerTexts()).map((text) => text.split('\n')[0])
  }
  const others = page.getByRole('heading', { name: 'Decisions and moderation' })
  try {
    // No connected account has such a model: the page lists what it always did.
    await session.go('/config')
    await pw(group('Make')).toHaveCount(3)
    expect(await titles('Think and act')).toEqual([
      'Chat',
      'Web search',
      'Web pages',
      'Browser',
      'Commands',
      'Memory search',
    ])
    expect(await titles('Make')).toEqual(['Images', 'Video', 'Music and sound'])
    expect(await titles('Listen and speak')).toEqual(['Transcription', 'Speech'])
    // Its page, opened by its address all the same, says where such a model comes from.
    await session.go('/config?open=voice-cloning')
    const none = page.getByRole('region', { name: 'For every Agent' })
    await pw(none).toContainText('None of your accounts has a model for this.')
    await pw(none).toContainText('A llama-swap server of your own gives one.')
    await pw(none.getByRole('combobox')).toHaveCount(0)
    // An Agent's own models are the one group they were.
    await session.go(`/?agent=${ids.mira}&panel=agent`)
    await pw(page.getByRole('button', { name: /^Speech/ })).toBeVisible()
    expect(await own('Pictures, sound and speech')).toEqual([
      'Images',
      'Video',
      'Music and sound',
      'Transcription',
      'Speech',
    ])
    await pw(others).toHaveCount(0)

    await instance.api('/api/config/providers/llama-swap/connect', {
      method: 'POST',
      body: { fields: { LLAMA_SWAP_URL: swap.url }, models: ['chat'], test: false },
    })
    await session.go('/config')
    await pw(group('Make')).toHaveCount(4)
    expect(await titles('Think and act')).toEqual([
      'Chat',
      'Web search',
      'Web pages',
      'Browser',
      'Commands',
      'Memory search',
      'Decisions',
      'Moderation',
    ])
    expect(await titles('Make')).toEqual(['Images', 'Picture to SVG', 'Video', 'Music and sound'])
    expect(await titles('Listen and speak')).toEqual([
      'Transcription',
      'Speech',
      'Voice design',
      'Voice cloning',
    ])
    const line = page.getByRole('link', { name: /^Voice cloning/ })
    await pw(line).toContainText('No model chosen')
    await pw(line).toContainText('Off')
    await page.evaluate(ANIMATIONS_OVER)
    expect(await accessibilityProblems(page, 'abilities of a server of one’s own')).toEqual([])

    // Each has the menus every ability has, with the models the server lists for it alone: a
    // speech model that takes a recording, under its own name and the one the server gives it.
    await line.click()
    const card = page.getByRole('region', { name: 'For every Agent' })
    await card.getByRole('combobox', { name: 'Default model' }).click()
    await pw(page.getByRole('option').filter({ hasText: 'llama-swap' })).toHaveText([
      /^qwen3-tts-base\s*llama-swap$/,
      /^speech-clone\s*llama-swap$/,
    ])
    await page.getByRole('option', { name: /^qwen3-tts-base/ }).click()
    await card.getByRole('button', { name: 'Save' }).click()
    await pw(card.getByRole('button', { name: 'Save' })).toBeDisabled()
    await page.evaluate(ANIMATIONS_OVER)
    expect(await accessibilityProblems(page, 'voice cloning with a model')).toEqual([])
    const models = await instance.api<Record<string, { selected: string }>>('/api/config/models')
    expect(models['voice-cloning']?.selected).toBe('llama-swap:qwen3-tts-base')
    await session.go('/config')
    await pw(line).toContainText('qwen3-tts-base')
    await pw(line).toContainText('On')

    // The others, each with the model of its kind and no other, under both of its names.
    for (const [ability, model, alias] of [
      ['voice-design', 'qwen3-tts-voicedesign', 'speech-design'],
      ['svg', 'unlimited-svg', 'svg'],
      ['decisions', 'pplx-decider-flash-v1.3', 'decide'],
      ['moderation', 'qwen3guard-gen-4b', 'guard'],
    ] as const) {
      await session.go(`/config?open=${ability}`)
      await pw(
        page.getByRole('list', { name: 'Models you can choose from' }).getByRole('listitem'),
      ).toHaveText([new RegExp(`^${model.replaceAll('.', '\\.')}`), new RegExp(`^${alias}`)])
    }

    // An Agent's own models for them: the voices and the drawing among the pictures, sound and
    // speech, what decides and what checks in a group of their own.
    await session.go(`/?agent=${ids.mira}&panel=agent`)
    await pw(others).toBeVisible()
    expect(await own('Pictures, sound and speech')).toEqual([
      'Images',
      'Picture to SVG',
      'Video',
      'Music and sound',
      'Transcription',
      'Speech',
      'Voice design',
      'Voice cloning',
    ])
    expect(await own('Decisions and moderation')).toEqual(['Decisions', 'Moderation'])
    await page.evaluate(ANIMATIONS_OVER)
    expect(await accessibilityProblems(page, 'an Agent’s own models in two groups')).toEqual([])
    expect(session.problems).toEqual([])
  } finally {
    // Without its server a model of its own is chosen no longer, and the lines go with it.
    await instance.api('/api/config/providers/llama-swap', { method: 'DELETE' })
    await swap.stop()
  }
  await session.go('/config')
  await pw(group('Make')).toHaveCount(3)
  expect(await titles('Listen and speak')).toEqual(['Transcription', 'Speech'])
  await session.go(`/?agent=${ids.mira}&panel=agent`)
  await pw(page.getByRole('button', { name: /^Speech/ })).toBeVisible()
  await pw(others).toHaveCount(0)
  expect(session.problems).toEqual([])
})

test('an Agent says a text in a recording’s voice and a described one, draws a picture as SVG and asks the small models', async () => {
  const swap = await startSwap()
  await instance.api('/api/teams', { body: { id: 'studio', name: 'Studio' } })
  // Its recording and its picture, in the Team's folder of this scratch home.
  const folder = join(instance.home, 'teams', 'studio')
  writeFileSync(join(folder, 'voice.wav'), WAV)
  writeFileSync(join(folder, 'logo.png'), PNG)
  const { agent } = await instance.api<{ agent: { id: string } }>('/api/agents', {
    body: { profileId: 'default', name: 'Echo', teamId: 'studio' },
  })
  try {
    await instance.api('/api/config/providers/llama-swap/connect', {
      method: 'POST',
      body: { fields: { LLAMA_SWAP_URL: swap.url }, models: ['chat'], test: false },
    })
    await instance.api('/api/config/fields', {
      method: 'PUT',
      body: {
        values: {
          BAZILION_VOICE_CLONING_MODEL: 'llama-swap:speech-clone',
          BAZILION_VOICE_DESIGN_MODEL: 'llama-swap:speech-design',
          BAZILION_SVG_MODEL: 'llama-swap:svg',
          BAZILION_DECISIONS_MODEL: 'llama-swap:decide',
          BAZILION_MODERATION_MODEL: 'llama-swap:guard',
        },
      },
    })
    const session = await open()
    const { page } = session
    await session.go(`/?agent=${agent.id}`, 1500)
    const log = page.getByRole('log', { name: 'Conversation with Echo' })
    const composer = page.getByPlaceholder('Message Echo')
    await composer.fill('Use the models of my own server.')
    await composer.press('Enter')
    await pw(log.getByText('All five are done.')).toBeVisible({ timeout: 30_000 })

    // Each call is a step that says what it did, and none failed.
    for (const caption of [
      /^Read a text out in the voice of voice\.wav/,
      /^Read a text out in a voice it described/,
      /^Made an SVG of logo\.png/,
      /^Asked a decision model 1 question/,
      /^Checked whether a text is safe/,
    ])
      await pw(log.getByRole('button', { name: caption })).toBeVisible()
    await pw(log.getByText('failed', { exact: true })).toHaveCount(0)

    // What the server was sent: the recording with its words and no voice by name, the voice in
    // words, the picture alone, the question by its id, the text to rate.
    const sent = (path: string) =>
      swap.received.filter((request) => request.path === path).map((request) => request.json)
    expect(sent('/v1/audio/speech')).toEqual([
      {
        model: 'qwen3-tts-base',
        input: 'Good morning, everyone.',
        response_format: 'wav',
        reference_audio: `data:audio/wav;base64,${WAV.toString('base64')}`,
        reference_text: 'Testing, one, two, three.',
      },
      {
        model: 'qwen3-tts-voicedesign',
        input: 'Good evening.',
        response_format: 'wav',
        voice: 'voice-design',
        instructions: 'An old man with a low, warm voice.',
      },
    ])
    expect(sent('/v1/systemone')).toEqual([
      {
        model: 'pplx-decider-flash-v1.3',
        state: 'The parcel arrived two days after the date on the order.',
        questions: { late: { type: 'noul', instructions: 'Was the parcel late?' } },
      },
      { model: 'qwen3guard-gen-4b', input: ['See you at the harbour at six.'] },
    ])

    // What was made is saved: two recordings and the drawing, which the conversation shows.
    const { results } = await instance.api<{
      results: { name: string; mimeType: string; model: string | null }[]
    }>(`/api/results?agentId=${agent.id}`)
    expect(results.map(({ name, mimeType, model }) => [name, mimeType, model]).sort()).toEqual([
      ['logo.svg', 'image/svg+xml', 'svg'],
      ['speech.wav', 'audio/wav', 'speech-clone'],
      ['speech.wav', 'audio/wav', 'speech-design'],
    ])
    await pw(log.getByRole('img', { name: /logo\.svg/ })).toBeVisible()
    await page.evaluate(ANIMATIONS_OVER)
    expect(await accessibilityProblems(page, 'a turn with the models of one’s own server')).toEqual(
      [],
    )
    expect(session.problems).toEqual([])
  } finally {
    await instance.api('/api/config/providers/llama-swap', { method: 'DELETE' })
    await instance
      .api('/api/teams/studio', { method: 'DELETE', body: { agents: [agent.id] } })
      .catch(() => {})
    await swap.stop()
  }
})

test('a name llama-swap gives several models is chosen like a model, and a reply says which one answered', async () => {
  const swap = await startSwap()
  swap.selectors = [
    selector('either-size', ['chat', 'qwen4-35b-1m'], {
      name: 'Either size',
      description: 'Whichever of the two is loaded.',
    }),
  ]
  // The larger one is the one loaded: it answers, and nothing is loaded for the smaller.
  swap.running = ['qwen4-35b-1m']
  let agentId: string | undefined
  try {
    await instance.api('/api/config/providers/llama-swap/connect', {
      method: 'POST',
      body: { fields: { LLAMA_SWAP_URL: swap.url }, models: ['chat'], test: false },
    })
    const session = await open()
    const { page } = session
    await session.go('/config/accounts?open=llama-swap')
    const sheet = page.getByRole('region', { name: 'Chat models' })
    await sheet.getByRole('button', { name: 'Choose models' }).click()
    const picker = page.getByRole('dialog', { name: 'Chat models' })
    const part = picker.getByRole('region', { name: 'llama-swap' })
    const row = part.locator('label').filter({ hasText: 'Either size' })
    // It says what it is and which models it stands for, with what both of them have.
    await pw(row).toContainText('either-size')
    await pw(row).toContainText('Whichever of the two is loaded.')
    await pw(row).toContainText('One of qwen4-35b, qwen4-35b-1m: the server picks at each request.')
    await pw(row).toContainText('524k context · sees images')
    await row.getByRole('checkbox').check()
    await page.evaluate(ANIMATIONS_OVER)
    expect(await accessibilityProblems(page, 'Chat models with a selector')).toEqual([])
    await picker.getByRole('button', { name: 'Save' }).click()
    await pw(picker).toBeHidden()
    await pw(sheet).toContainText(
      'One of qwen4-35b, qwen4-35b-1m: the server picks at each request.',
    )

    // An Agent on it is answered by the loaded model, and its reply says which that was.
    const { agent } = await instance.api<{ agent: { id: string } }>('/api/agents', {
      body: { profileId: 'default', name: 'Sizer', model: 'llama-swap:either-size' },
    })
    agentId = agent.id
    await session.go(`/?agent=${agent.id}&panel=none`)
    const composer = page.getByPlaceholder('Message Sizer')
    await composer.fill('Which one are you?')
    await composer.press('Enter')
    const log = page.getByRole('log', { name: 'Conversation with Sizer' })
    await pw(log).toContainText('Here, qwen4-35b-1m.', { timeout: 60_000 })
    const answered = log.getByTitle('The model that answered')
    await pw(answered).toHaveText('Answered by qwen4-35b-1m')
    // Asked by the name the Agent has: which model answers is the server's to choose.
    const chats = swap.received.filter((request) => request.path === '/v1/chat/completions')
    expect(chats.map((request) => request.json?.model)).toEqual(['either-size'])
    await page.evaluate(ANIMATIONS_OVER)
    expect(await accessibilityProblems(page, 'a reply that names its model')).toEqual([])
    // Opened again, the conversation says the same.
    await page.reload()
    await pw(log.getByTitle('The model that answered')).toHaveText('Answered by qwen4-35b-1m')
    expect(session.problems).toEqual([])
  } finally {
    if (agentId) await removeAgent(agentId)
    await instance.api('/api/config/providers/llama-swap', { method: 'DELETE' })
    await swap.stop()
  }
})

test('memory search takes its models from menus of what the connected accounts have, each with its fallback', async () => {
  const swap = await startSwap()
  const session = await open()
  const { page } = session
  const shot = (name: string) =>
    process.env.BAZILION_E2E_SHOTS
      ? page.screenshot({
          path: join(process.env.BAZILION_E2E_SHOTS, `${name}.png`),
          fullPage: true,
        })
      : Promise.resolve()
  const settings = page.getByRole('region', { name: 'Settings' })
  const found = page.getByRole('region', { name: 'How notes are found now' })
  // A menu is named by its label and what it holds; an option by its name and what is said of it.
  const MENUS = {
    embedding: /^Embedding model /,
    embeddingFallback: /^Embedding fallback /,
    reranker: /^Reranker (?!fallback)/,
    rerankerFallback: /^Reranker fallback /,
  }
  const menu = (which: keyof typeof MENUS) => settings.getByRole('combobox', { name: MENUS[which] })
  const choose = async (which: keyof typeof MENUS, option: RegExp) => {
    await menu(which).click()
    await page.getByRole('option', { name: option }).click()
  }
  const save = settings.getByRole('button', { name: 'Save' })
  try {
    // A new home: by meaning is chosen, and nothing embeds yet.
    await session.go('/config')
    const line = page.getByRole('link', { name: /Memory search/ })
    await pw(line).toContainText('By their words for now')
    await line.click()
    await pw(found).toContainText('Searching by meaning needs an embedding model')
    // The connected server does not say which of its models embed: the menu has them all.
    await pw(found).toContainText('Choose one under Embedding model above.')
    await pw(found.getByRole('button')).toHaveCount(0)
    // What conversations said is searched too, by words while no model of the owner's reads it.
    await pw(found).toContainText('An Agent finds what its own conversations said by their words.')
    // A fallback stands behind a model there is.
    await pw(menu('embeddingFallback')).toBeDisabled()
    // No connected account reranks: the menu says who does.
    await settings.getByRole('radio', { name: /By meaning, reranked/ }).check()
    await pw(settings).toContainText(
      'None of your accounts has one. llama.cpp and llama-swap have one: connect one of them under Accounts and apps.',
    )
    await page.evaluate(ANIMATIONS_OVER)
    expect(await accessibilityProblems(page, 'memory search without a model')).toEqual([])
    await shot('memory-search-nothing')

    // An account whose listing says which of its models embed and rerank: those are in the
    // menus, each also under the other name the server gives it.
    await instance.api('/api/config/providers/llama-swap/connect', {
      method: 'POST',
      body: { fields: { LLAMA_SWAP_URL: swap.url }, models: ['chat'], test: false },
    })
    await instance.api('/api/teams/launch/memory/trips/coast.md', {
      method: 'PUT',
      body: { content: '# The coast\n\nWe take the night train on Friday.' },
    })
    await session.go('/config?open=memory-search')
    await menu('embedding').click()
    await pw(page.getByRole('option').first()).toHaveText(/^None\s*notes are found by their words$/)
    await pw(page.getByRole('option').filter({ hasText: 'llama-swap' })).toHaveText([
      /^embeddinggemma-2\s*llama-swap$/,
      /^embed\s*llama-swap · now embeddinggemma-2$/,
    ])
    await page.keyboard.press('Escape')
    await choose('embedding', /^embeddinggemma-2, /)
    await pw(settings).toContainText('Not saved yet')
    await save.click()
    await pw(found.getByText('By meaning', { exact: true }).first()).toBeVisible()
    await pw(found).toContainText('llama-swap:embeddinggemma-2')
    await pw(found).not.toContainText('needs an embedding model')
    await pw(found).not.toContainText('still to embed')
    // The model is on a server of the owner's own, so it reads conversations too.
    await pw(found).toContainText('An Agent finds what its own conversations said by meaning.')
    await pw(found).not.toContainText('They are not sent to')
    // The menu shows what is stored.
    await pw(settings).toHaveCount(1)
    await pw(menu('embedding')).toHaveText('embeddinggemma-2')
    await page.evaluate(ANIMATIONS_OVER)
    await shot('memory-search-meaning')

    // Reranking asks for one more model: the page says so while none is chosen.
    await settings.getByRole('radio', { name: /By meaning, reranked/ }).check()
    await save.click()
    await pw(found).toContainText('Reranking needs a reranker')
    await pw(found).toContainText('Choose one under Reranker above.')
    await pw(found).toContainText('By meaning for now')
    await page.evaluate(ANIMATIONS_OVER)
    expect(await accessibilityProblems(page, 'memory search without a reranker')).toEqual([])
    await shot('memory-search-needs-reranker')

    // The reranker and the model behind each of the two, from the menus beside them.
    await pw(menu('rerankerFallback')).toBeDisabled()
    await choose('reranker', /^qwen3-reranker-0\.6b, /)
    await pw(menu('rerankerFallback')).toBeEnabled()
    await choose('rerankerFallback', /^rerank, /)
    await choose('embeddingFallback', /^embed, /)
    await save.click()
    await pw(found).toContainText('By meaning, reranked')
    await pw(found).toContainText('llama-swap:embeddinggemma-2, then llama-swap:embed')
    await pw(found).toContainText('llama-swap:qwen3-reranker-0.6b, then llama-swap:rerank')
    await pw(found).not.toContainText('Reranking needs a reranker')
    // The fallback embeds the notes too, and the card waits for it.
    await pw(found).not.toContainText('still to embed')
    expect(
      swap.received.some(
        (request) => request.path === '/v1/embeddings' && request.json?.model === 'embed',
      ),
    ).toBe(true)
    await page.evaluate(ANIMATIONS_OVER)
    expect(await accessibilityProblems(page, 'memory search reranked')).toEqual([])
    await shot('memory-search-reranked')

    // An Agent's search is the one the page says.
    const hits = await instance.api<Array<{ key: string }>>(
      '/api/teams/launch/memory/search?q=when%20do%20we%20travel',
    )
    expect(hits[0]?.key).toBe('trips/coast.md')
    expect(swap.received.some((request) => request.path === '/v1/rerank')).toBe(true)

    // A model taken away leaves its fallback where it is, and switched off.
    await choose('reranker', /^None, /)
    await pw(menu('rerankerFallback')).toBeDisabled()
    await pw(menu('rerankerFallback')).toHaveText('rerank')
    expect(session.problems).toEqual([])
  } finally {
    // Removing it takes its models out of the settings that chose them.
    await instance.api('/api/config/providers/llama-swap', { method: 'DELETE' })
    await instance.api('/api/config/fields', {
      method: 'PUT',
      body: { values: { BAZILION_MEMORY_SEARCH: '' } },
    })
    await instance.api('/api/teams/launch/memory/trips/coast.md', { method: 'DELETE' })
    await swap.stop()
  }
})

test('the review model has a fallback beside it, saved with it', async () => {
  const behind = 'paper-writer-8b'
  const session = await open()
  const { page } = session
  const { providers } = await instance.api<{ providers: Array<{ id: string; models: string[] }> }>(
    '/api/config/providers',
  )
  const before = providers.find((provider) => provider.id === 'lmstudio')?.models ?? []
  // A second chat model on the stand-in, which lists one.
  await instance.api('/api/config/providers/lmstudio/models', {
    method: 'PUT',
    body: { models: [...before, behind] },
  })
  const review = page.getByRole('region', { name: 'Review model' })
  const menu = (name: string | RegExp) => review.getByRole('combobox', { name })
  const stored = async () => {
    const { commandReview } = await instance.api<{
      commandReview: { selected: string | null; fallback: string | null }
    }>('/api/config/models')
    return { selected: commandReview.selected, fallback: commandReview.fallback }
  }
  try {
    await session.go('/config?open=commands')
    // A fallback stands behind a model there is.
    await pw(menu(/^Fallback/)).toBeDisabled()
    await menu('Review model').click()
    await page.getByRole('option', { name: new RegExp(model.model) }).click()
    await pw(menu(/^Fallback/)).toBeEnabled()
    await menu(/^Fallback/).click()
    await page.getByRole('option', { name: new RegExp(behind) }).click()
    await page.evaluate(ANIMATIONS_OVER)
    expect(await accessibilityProblems(page, 'the review model with its fallback')).toEqual([])
    await review.getByRole('button', { name: 'Save' }).click()
    await pw
      .poll(stored)
      .toEqual({ selected: `lmstudio:${model.model}`, fallback: `lmstudio:${behind}` })
    // What is stored is what the page shows when it is opened again.
    await session.go('/config?open=commands')
    await pw(menu('Review model')).toContainText(model.model)
    await pw(menu(/^Fallback/)).toContainText(behind)
    // Without the fallback again: an empty choice clears the setting.
    await menu(/^Fallback/).click()
    await page.getByRole('option', { name: /^None: the command waits for you/ }).click()
    await review.getByRole('button', { name: 'Save' }).click()
    await pw.poll(stored).toEqual({ selected: `lmstudio:${model.model}`, fallback: null })
    expect(session.problems).toEqual([])
  } finally {
    await instance.api('/api/config/fields', {
      method: 'PUT',
      body: {
        values: { BAZILION_COMMAND_REVIEW_MODEL: '', BAZILION_COMMAND_REVIEW_FALLBACK_MODEL: '' },
      },
    })
    await instance.api('/api/config/providers/lmstudio/models', {
      method: 'PUT',
      body: { models: before },
    })
  }
})

test('the model that searches X is chosen from a menu, with a fallback beside it', async () => {
  const session = await open()
  const { page } = session
  // A made-up key: nothing is sent to xAI, whose models are the ones Bazilion knows of.
  await instance.api('/api/config/fields', {
    method: 'PUT',
    body: { values: { XAI_API_KEY: 'xai-not-a-real-key-000000000000' } },
  })
  const settings = page.getByRole('region', { name: 'Settings' })
  const model = settings.getByRole('combobox', { name: /^X search model / })
  const fallback = settings.getByRole('combobox', { name: /^X search fallback / })
  const stored = async () => {
    const { tools } = await instance.api<{
      tools: Array<{ id: string; fields: Array<{ envVar: string; value?: string }> }>
    }>('/api/config/tools')
    const fields = tools.find((tool) => tool.id === 'web-search')?.fields ?? []
    const value = (name: string) => fields.find((field) => field.envVar === name)?.value ?? ''
    return {
      model: value('BAZILION_X_SEARCH_MODEL'),
      fallback: value('BAZILION_X_SEARCH_FALLBACK_MODEL'),
    }
  }
  try {
    await session.go('/config?open=web-search')
    await settings.getByRole('button', { name: 'More settings' }).click()
    // It starts on the default model, which a fallback can stand behind.
    await pw(model).toHaveText('Default: grok-4.7')
    await pw(fallback).toBeEnabled()
    await model.click()
    await pw(page.getByRole('option').first()).toHaveText('Default: grok-4.7')
    await page.getByRole('option', { name: /^grok-4\.6, / }).click()
    // The same model behind itself is no fallback, and the page says so.
    await fallback.click()
    await page.getByRole('option', { name: /^grok-4\.6, / }).click()
    await pw(settings).toContainText('The same model, so there is no fallback.')
    await fallback.click()
    await page.getByRole('option', { name: /^grok-4\.5, / }).click()
    await pw(settings).not.toContainText('The same model')
    await page.evaluate(ANIMATIONS_OVER)
    expect(await accessibilityProblems(page, 'the X search model with its fallback')).toEqual([])
    await settings.getByRole('button', { name: 'Save' }).click()
    await pw.poll(stored).toEqual({ model: 'grok-4.6', fallback: 'grok-4.5' })
    expect(session.problems).toEqual([])
  } finally {
    await instance.api('/api/config/fields', {
      method: 'PUT',
      body: {
        values: {
          BAZILION_X_SEARCH_MODEL: '',
          BAZILION_X_SEARCH_FALLBACK_MODEL: '',
          XAI_API_KEY: '',
        },
      },
    })
  }
})

test('an ability’s page connects the account a model needs and comes back with it chosen', async () => {
  const session = await open()
  const { page } = session
  try {
    await session.go('/config?open=audio')
    await pw(page.getByText('None of your accounts can do this yet.')).toBeVisible()
    await page.getByRole('link', { name: 'Connect ElevenLabs' }).click()
    // ElevenLabs has no chat model to ask: connecting saves its key and sends nothing.
    const connect = page.getByRole('dialog', { name: 'Connect ElevenLabs' })
    await connect.getByLabel(/API key/).fill('sk_not_a_real_elevenlabs_key_0000')
    await connect.getByRole('button', { name: 'Connect', exact: true }).click()
    // Back on the page, with the model chosen and not yet saved.
    await pw(connect).toBeHidden()
    const card = page.getByRole('region', { name: 'For every Agent' })
    const chosen = card.getByRole('combobox', { name: 'Default model' })
    await pw(chosen).toContainText('ElevenLabs')
    await pw(card.getByRole('button', { name: 'Save' })).toBeEnabled()
    await page.evaluate(ANIMATIONS_OVER)
    expect(await accessibilityProblems(page, 'an ability after connecting its account')).toEqual([])
    // Leaving keeps the old choice: nothing was saved.
    const { audio } = await instance.api<{ audio: { selected: string } }>('/api/config/models')
    expect(audio.selected).toBe('off')
    expect(session.problems).toEqual([])
  } finally {
    await instance.api('/api/config/providers/elevenlabs', { method: 'DELETE' })
  }
})

test('an ability has a default and a fallback, and a template and an Agent choose their own', async () => {
  type Models = {
    images: {
      selected: string
      fallback: string
      chosenBy: { kind: string; id: string; model: string | null; fallback: string | null }[]
    }
  }
  const images = async () => (await instance.api<Models>('/api/config/models')).images
  const { agent } = await instance.api<{ agent: { id: string } }>('/api/agents', {
    body: { profileId: 'default', name: 'Easel', teamId: 'launch' },
  })
  const session = await open()
  const { page } = session
  const pick = async (from: Locator, name: string, option: RegExp) => {
    await from.getByRole('combobox', { name: new RegExp(`^${name}`) }).click()
    await page.getByRole('option', { name: option }).click()
  }
  try {
    for (const [id, field] of [
      ['openai', 'OPENAI_API_KEY'],
      ['openrouter', 'OPENROUTER_API_KEY'],
    ] as const)
      await instance.api(`/api/config/providers/${id}/connect`, {
        body: { fields: { [field]: 'sk-not-a-real-key-000000000000' }, models: [], test: false },
      })
    await session.go('/config?open=images')
    const card = page.getByRole('region', { name: 'For every Agent' })
    await pick(card, 'Default model', /^GPT Image 2 \(OpenAI\)/)
    await pick(card, 'Fallback, when the provider refuses', /^Gemini.*OpenRouter$/)
    await card.getByRole('button', { name: 'Save' }).click()
    await pw(card.getByRole('button', { name: 'Save' })).toBeDisabled()
    await pw.poll(async () => (await images()).selected).toBe('openai:gpt-image-2')
    const behind = (await images()).fallback
    expect(behind).toMatch(/^openrouter:/)

    // The Agent, from the ability's page: another model. The row says so and comes first.
    const who = page.getByRole('region', { name: 'Templates and Agents' })
    await who.getByRole('searchbox').fill('Easel')
    await who.getByRole('button', { name: 'Change the models of Easel' }).click()
    const dialog = page.getByRole('dialog', { name: 'Images: Easel' })
    await pw(dialog.getByRole('combobox', { name: /^Model/ })).toContainText('GPT Image 2')
    await pick(dialog, 'Model', /^None/)
    await page.evaluate(ANIMATIONS_OVER)
    expect(await accessibilityProblems(page, 'an Agent’s image model')).toEqual([])
    await dialog.getByRole('button', { name: 'Save' }).click()
    await pw(dialog).toBeHidden()
    await pw(who.getByRole('list', { name: 'Agents' })).toContainText('None')
    expect((await images()).chosenBy).toEqual([
      expect.objectContaining({ kind: 'agent', id: agent.id, model: 'off', fallback: null }),
    ])

    // The same choice in the Agent's own tab, saved as it is made and undone.
    await session.go(`/?agent=${agent.id}&panel=agent`)
    const line = page.getByRole('button', { name: /^Images/ })
    await pw(line).toContainText('None')
    await line.click()
    await page.getByRole('combobox', { name: 'Images: model' }).click()
    await page.getByRole('option', { name: /^Gemini/ }).click()
    await pw(page.getByText('Images changed. It applies from the next turn.')).toBeVisible()
    await pw(line).toContainText('Gemini')
    await page.evaluate(ANIMATIONS_OVER)
    expect(await accessibilityProblems(page, 'an Agent’s abilities')).toEqual([])
    await page.getByRole('button', { name: 'Undo' }).click()
    await pw(line).toContainText('None')
    await pw
      .poll(async () => (await images()).chosenBy.map((choice) => choice.model))
      .toEqual(['off'])

    // A template: its Agents follow it, unless they chose.
    await session.go('/templates/agents/default')
    const settings = page.getByRole('region', { name: 'Settings' })
    await settings.getByRole('button', { name: /^Images/ }).click()
    await settings.getByRole('combobox', { name: 'Images: fallback' }).click()
    await page.getByRole('option', { name: /^None/ }).click()
    await settings.getByRole('button', { name: 'Save' }).click()
    await pw
      .poll(async () => (await images()).chosenBy.find((choice) => choice.kind === 'template'))
      .toMatchObject({ id: 'default', model: null, fallback: 'off' })
    expect(session.problems).toEqual([])
  } finally {
    await instance.api(`/api/agents/${agent.id}`, { method: 'DELETE' })
    await instance.api('/api/profiles/default', {
      method: 'PATCH',
      body: { abilityModels: { images: { model: null, fallback: null } } },
    })
    for (const id of ['openai', 'openrouter'])
      await instance.api(`/api/config/providers/${id}`, { method: 'DELETE' })
    await instance.api('/api/config/fields', {
      method: 'PUT',
      body: { values: { BAZILION_IMAGE_MODEL: 'off', BAZILION_IMAGE_FALLBACK_MODEL: 'off' } },
    })
  }
})

test('an app that is signed out says so, is signed in from its page, renamed and deleted', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'bazilion-e2e-sign-in-'))
  const signedIn = join(folder, 'signed-in')
  const { server } = await instance.api<{ server: { id: string } }>('/api/mcp-servers', {
    body: {
      // Long enough that one of its tools goes past what models take.
      name: 'calendar_and_mail',
      transport: 'stdio',
      command: process.execPath,
      args: [
        join(import.meta.dirname, '../apps/daemon/test/fixtures/mcp-sign-in.mjs'),
        'code',
        signedIn,
      ],
    },
  })
  const session = await open()
  const { page } = session
  try {
    await instance.api(`/api/mcp-servers/${server.id}/check`, { body: {} })
    // Said on every page of Setup, and at the top of the list.
    await session.go('/config/accounts')
    await pw(page.getByText('calendar_and_mail is signed out.')).toBeVisible()
    await pw(page.getByRole('link', { name: /^Accounts and apps/ })).toContainText('signed out')
    expect(await accessibilityProblems(page, 'accounts with an app signed out')).toEqual([])
    // The bell counts it, in a window and where a narrow bar shows the bell alone.
    const bell = { name: /^Attention, \d+ open items?$/ }
    await pw(page.getByRole('link', bell)).toBeVisible()
    const phone = await open({ width: 390, height: 844, touch: true })
    await phone.go('/config/accounts')
    await pw(phone.page.getByRole('link', bell)).toBeVisible()
    expect(
      await accessibilityProblems(phone.page, 'accounts with an app signed out, on a phone'),
    ).toEqual([])
    expect(phone.problems).toEqual([])
    await page.getByRole('link', { name: 'Sign in to calendar_and_mail' }).click()
    const card = page.getByRole('region', { name: 'It is signed out' })
    await card.getByRole('button', { name: 'Sign in' }).click()
    await pw(card.getByRole('link', { name: 'Open the sign-in page' })).toHaveAttribute(
      'href',
      'https://login.example.com/device',
    )
    await pw(card).toContainText('K7PQ4RTM')
    await page.evaluate(ANIMATIONS_OVER)
    expect(await accessibilityProblems(page, 'an app being signed in')).toEqual([])
    // The owner signs in there: the page finds out by itself.
    writeFileSync(signedIn, '')
    await pw(page.getByText('Signed in as you@example.com.')).toBeVisible({ timeout: 30_000 })
    await pw(card).toHaveCount(0)

    // The list says so too.
    await page.getByRole('link', { name: 'Accounts and apps', exact: true }).first().click()
    await pw(page.getByText('calendar_and_mail is signed out.')).toHaveCount(0)
    await page.getByRole('link', { name: /^calendar_and_mail/ }).click()

    // A shorter name gives back the tool the long one lost.
    await pw(page.getByText('Agents do not get 1 tool of it.')).toBeVisible()
    const settings = page.getByRole('region', { name: 'Settings' })
    await settings.getByLabel('Name').fill('cal')
    await settings.getByRole('button', { name: 'Save' }).click()
    await pw(page.getByRole('heading', { level: 1, name: 'cal', exact: true })).toBeVisible()
    await pw(page.getByText('Agents do not get 1 tool of it.')).toHaveCount(0)
    await pw(page.getByText('Agents have 4 tools of it.')).toBeVisible()

    await page.getByRole('button', { name: 'Delete', exact: true }).click()
    await page
      .getByRole('dialog', { name: 'Delete cal?' })
      .getByRole('button', { name: 'Delete cal' })
      .click()
    await pw(page).toHaveURL(/\/config\/accounts$/)
    await pw(page.getByRole('heading', { name: 'Apps your Agents work in' })).toHaveCount(0)
    expect((await instance.api<{ servers: unknown[] }>('/api/mcp-servers')).servers).toEqual([])
    expect(session.problems).toEqual([])
  } finally {
    await instance.api(`/api/mcp-servers/${server.id}`, { method: 'DELETE' }).catch(() => {})
    rmSync(folder, { recursive: true, force: true })
  }
})

test('a web service is added with its key, and deleted from its own page', async () => {
  const session = await open()
  const { page } = session
  try {
    await session.go('/config/accounts?add=brave')
    const dialog = page.getByRole('dialog', { name: 'Connect Brave Search' })
    await dialog.getByLabel(/API key/).fill('BSA-not-a-real-key-000000')
    await dialog.getByRole('button', { name: 'Save' }).click()
    await pw(page.getByRole('heading', { level: 1, name: 'Brave Search' })).toBeVisible()
    await page.getByRole('link', { name: 'Open Web search' }).click()
    await pw(page.getByRole('region', { name: 'Settings' })).toContainText('Now: Brave.')
    await session.go('/config/accounts?open=brave')
    await page.getByRole('button', { name: 'Delete', exact: true }).click()
    await page
      .getByRole('dialog', { name: 'Delete Brave Search?' })
      .getByRole('button', { name: 'Delete Brave Search' })
      .click()
    await pw(page).toHaveURL(/\/config\/accounts$/)
    await pw(page.getByRole('heading', { name: 'Web services' })).toHaveCount(0)
    expect(session.problems).toEqual([])
  } finally {
    await instance.api('/api/config/fields', {
      method: 'PUT',
      body: { values: { BRAVE_API_KEY: '' } },
    })
  }
})

test('first run connects a model, asks where commands run, and only then makes the first Agent', async () => {
  // A new installation of its own.
  const own = await startInstance({ modelUrl: model.url })
  try {
    const session = await signIn(browser, own)
    sessions.push(session)
    const { page } = session
    await pw(page).toHaveURL(/\/welcome$/)
    const steps = page.getByRole('list', { name: 'Steps' })
    await pw(steps.getByRole('listitem')).toHaveCount(4)
    await pw(steps.locator('[aria-current=step]')).toContainText('Choose a provider')

    // A model server on this computer: the stand-in answers as LM Studio.
    await page.getByRole('button', { name: /On this computer/ }).click()
    await page.getByRole('button', { name: 'Use LM Studio' }).click()
    await page.getByRole('button', { name: 'Connect and test' }).click()

    // The model works, and the page asks its one question instead of going on.
    const question = page.getByRole('region', { name: 'Where commands run' })
    await pw(question).toBeVisible({ timeout: 30_000 })
    await pw(steps.locator('[aria-current=step]')).toContainText('Where commands run')
    await pw(question.getByRole('status')).toContainText('LM Studio is connected.')
    const here = question.getByRole('radio', { name: 'On this computer' })
    const docker = question.getByRole('radio', { name: 'In a Docker container' })
    // Nothing is chosen for the person, and nothing goes on without a choice.
    await pw(here).not.toBeChecked()
    await pw(docker).not.toBeChecked()
    await pw(question.getByRole('button', { name: 'Continue' })).toBeDisabled()
    await pw(question).toContainText('can read, change and delete what you can')
    await pw(question.getByRole('link', { name: /What Bazilion protects/ })).toHaveAttribute(
      'href',
      'https://bazilion.com/docs/security/',
    )
    expect(await accessibilityProblems(page, 'the first-run question')).toEqual([])

    // Until it is answered the rest stays closed: for the API, and for every other page.
    expect(
      await own.api('/api/agents', { body: { profileId: 'default' } }).then(
        () => 'made',
        (error: Error) => error.message,
      ),
    ).toContain('say where Agents run commands first')
    await session.go('/')
    await pw(page).toHaveURL(/\/welcome$/)
    // Setup stays open, About you included: it can be written before the first Agent is made.
    // Its pages ask the daemon for nothing it refuses before first run is settled: not the
    // Attention count, not the live feed.
    const setup = await signIn(browser, own)
    try {
      for (const path of [
        '/config',
        '/config?open=chat',
        '/config?open=images',
        '/config?open=commands',
        '/config/accounts',
        '/config/you',
        '/config/you?open=telegram',
        '/config/you?open=notifications',
        '/config/you?open=signed-in',
        '/config/system',
      ]) {
        await setup.go(path)
        // No card says it could not load what it shows.
        await pw(setup.page.getByText('That did not work.')).toHaveCount(0)
      }
      // The header's Jump to opens on the pages there are, and asks for no list.
      await setup.page.getByRole('button', { name: /Jump to or do anything/ }).click()
      await pw(setup.page.getByRole('option', { name: /Setup/ }).first()).toBeVisible()
      await setup.page.keyboard.press('Escape')
      await setup.go('/config/you?open=about-you')
      const about = setup.page.getByRole('region', { name: 'About you' })
      await about.getByLabel('About you').fill('I am Lena.')
      await about.getByRole('button', { name: 'Save' }).click()
      await pw(about).toContainText('Saved. Agents read it from their next turn.')
      await pw(setup.page.getByRole('region', { name: 'Teams' })).toHaveCount(0)
      expect(setup.problems).toEqual([])
    } finally {
      await setup.close()
    }
    // Opened again, the page is at the question: the provider is there already.
    await pw(question).toBeVisible()
    await pw(steps.locator('[aria-current=step]')).toContainText('Where commands run')

    // Docker says what it would meet on this computer, whatever that is here.
    await docker.check()
    await pw(question).toContainText(/Docker (is|could not)/)
    await here.check()
    await question.getByRole('button', { name: 'Continue' }).click()

    await pw(steps.locator('[aria-current=step]')).toContainText('Start chatting')
    await pw(page.getByText('Commands run on this computer.')).toBeVisible()
    // Working in the owner's Chrome is suggested, never asked: the extension's steps and folder,
    // and that no Chrome is connected yet, as on Browser in Setup.
    const extension = page.getByRole('region', { name: 'Bazilion’s extension for Chrome' })
    await pw(extension).toContainText('Not connected')
    await pw(extension).toContainText('chrome://extensions')
    await pw(extension).toContainText(join(own.home, 'chrome-extension'))
    await pw(extension.getByRole('button', { name: 'Copy the folder' })).toBeVisible()
    await pw(page.getByText(/^Optional:/)).toBeVisible()
    expect(await accessibilityProblems(page, 'first run, done')).toEqual([])
    // Making the first Agent fails once: the page says why, where it happened, and tries again.
    await page.route(
      '**/api/agents',
      (route) =>
        route.fulfill({
          status: 409,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'The Default template is gone.' }),
        }),
      { times: 1 },
    )
    await page.getByRole('button', { name: 'Start chatting' }).click()
    const refused = page.getByRole('alert').filter({ hasText: 'could not make your first Agent' })
    await pw(refused).toContainText('The Default template is gone.')
    await pw(page).toHaveURL(/\/welcome$/)
    await page.getByRole('button', { name: 'Try again' }).click()
    await pw(page).toHaveURL(/\/\?agent=/, { timeout: 30_000 })
    const tools = await own.api<{
      tools: { id: string; fields: { envVar: string; set: boolean; value?: string }[] }[]
    }>('/api/config/tools')
    expect(
      tools.tools
        .find((tool) => tool.id === 'commands')
        ?.fields.find((field) => field.envVar === 'BAZILION_BASH_SANDBOX'),
    ).toMatchObject({ set: true, value: 'off' })
    // The refused requests above were this test's own.
    expect(session.problems.filter((problem) => !/\b409\b/.test(problem))).toEqual([])
  } finally {
    await own.stop()
  }
})
