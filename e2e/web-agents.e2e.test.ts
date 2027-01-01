// What Agents do and are given: requests to each other, tools, skills, schedules, their own files.

import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect as pw } from '@playwright/test'
import { expect, test } from 'vitest'
import { accessibilityProblems } from './accessibility.ts'
import { signIn } from './browser.ts'
import { DEMO_MODEL, DEMO_WRITTEN_SKILL } from './demo.ts'
import { connectStandIn, startInstance } from './instance.ts'
import {
  ANIMATIONS_OVER,
  browser,
  editorText,
  FOCUSED,
  FOCUSED_ON,
  ids,
  instance,
  model,
  open,
  sessions,
  startWeb,
} from './web.ts'

startWeb()

test('an exchange between Agents going on shows in Connections, with what it used, and stops', async () => {
  // The scheduler is off: the message waits to be read, and its exchange goes on.
  await instance.api(`/api/agents/${ids.quill}/messages`, {
    body: { from: ids.mira, payload: { text: 'Draft the launch FAQ, please.' } },
  })
  const session = await open()
  await session.go(`/?agent=${ids.mira}&panel=connections`)
  const now = session.page.getByRole('region', { name: 'Going on now' })
  await pw(now).toContainText('Mira and Quill')
  await pw(now).toContainText('1 message since')
  // Nothing has used anything yet: no tokens to count.
  await pw(now).not.toContainText('tokens')
  // Each message still open, and whose turn it is.
  await pw(now.getByRole('list', { name: 'Open messages' })).toHaveText([
    "Mira's request waits for Quill",
  ])
  expect(await accessibilityProblems(session.page, 'the exchanges going on')).toEqual([])
  await now.getByRole('button', { name: 'Stop the exchange of Mira and Quill' }).click()
  await pw(now).toBeHidden()
  // It was stopped by you: Attention has nothing to say about it.
  const { items } = await instance.api<{ items: Array<{ kind: string }> }>(
    '/api/attention?state=open&limit=100',
  )
  expect(items.filter((item) => item.kind === 'exchange_stopped')).toEqual([])
  expect(session.problems).toEqual([])
})

test('a request opens a conversation of its own on the Agent that gets it, and says where it is', async () => {
  // A Bazilion of its own whose scheduler runs, so that the request is worked on.
  const own = await startInstance({ modelUrl: model.url, env: { BAZILION_SCHEDULER: 'on' } })
  try {
    await connectStandIn(own, DEMO_MODEL)
    const make = async (name: string) =>
      (
        await own.api<{ agent: { id: string } }>('/api/agents', {
          body: { profileId: 'default', name },
        })
      ).agent.id
    const ada = await make('Ada')
    const bo = await make('Bo')
    type Listed = {
      selectedId: string | null
      conversations: Array<{ id: string; title: string; fromAgentId: string | null }>
    }
    const before = (await own.api<Listed>(`/api/agents/${bo}/conversations`)).selectedId
    const sent = await own.api<{ id: string }>(`/api/agents/${bo}/messages`, {
      body: { from: ada, payload: { text: 'Plan the picnic.\nSaturday, eight people.' } },
    })
    // Bo's wake answers (the stand-in says it is on it), and the turn ends.
    await pw
      .poll(async () => (await own.api<{ state: string }>(`/api/messages/${sent.id}`)).state, {
        timeout: 60_000,
      })
      .toBe('ended')
    const listed = await own.api<Listed>(`/api/agents/${bo}/conversations`)
    const opened = listed.conversations.find((conversation) => conversation.fromAgentId === ada)
    expect(opened?.title).toBe('From Ada: Plan the picnic.')
    // What the owner had open stays the active conversation.
    expect(listed.selectedId).toBe(before)

    const session = await signIn(browser, own)
    sessions.push(session)
    const { page } = session
    await session.go(`/?agent=${bo}`)
    await page.getByRole('button', { name: /: conversations$|^Conversations$/ }).click()
    const item = page.getByRole('menuitem', { name: /From Ada: Plan the picnic\./ })
    await pw(item).toContainText('Opened by a request from an Agent')
    await item.click()
    // Read in the conversation, as Ada's words.
    await pw(page.getByRole('region', { name: 'Message from Ada' })).toContainText(
      'Saturday, eight people.',
    )
    await session.go(`/?agent=${bo}&section=mailbox`)
    const mail = page.locator('section[aria-labelledby="agent-mailbox"]')
    await pw(mail).toContainText('From Ada')
    await pw(mail).toContainText('Read')
    expect(await accessibilityProblems(page, 'a request read in its own conversation')).toEqual([])
    expect(session.problems).toEqual([])
  } finally {
    await own.stop()
  }
})

test('a request whose turn failed is tried again from its conversation and from Attention', async () => {
  const own = await startInstance({ modelUrl: model.url, env: { BAZILION_SCHEDULER: 'on' } })
  try {
    await connectStandIn(own, DEMO_MODEL)
    const make = async (name: string) =>
      (
        await own.api<{ agent: { id: string } }>('/api/agents', {
          body: { profileId: 'default', name },
        })
      ).agent.id
    const ada = await make('Ada')
    const bo = await make('Bo')
    const sent = await own.api<{ id: string }>(`/api/agents/${bo}/messages`, {
      body: { from: ada, payload: { text: 'Mend the kite.\nThe blue one.' } },
    })
    const state = async () => (await own.api<{ state: string }>(`/api/messages/${sent.id}`)).state
    await pw.poll(state, { timeout: 60_000 }).toBe('failed')

    const session = await signIn(browser, own)
    sessions.push(session)
    const { page } = session
    await session.go(`/?agent=${bo}`)
    await page.getByRole('button', { name: /: conversations$|^Conversations$/ }).click()
    await page.getByRole('menuitem', { name: /From Ada: Mend the kite\./ }).click()
    // Nobody here sent it, so the failure offers to try it again, not to send it again.
    const failure = page.getByRole('note').filter({ hasText: 'did not reply' })
    await pw(failure).toContainText('The model is not loaded.')
    await pw(failure).toContainText("Try again gives Ada's request to this Agent once more")
    await pw(failure).not.toContainText('Send your message again')
    expect(await accessibilityProblems(page, 'a failed request offered again')).toEqual([])
    await failure.getByRole('button', { name: 'Try again' }).click()
    await pw(failure).toContainText('Tried again: this Agent takes it in this conversation.')
    // It fails again; Attention lists the failed turn and gives it once more from there.
    await pw.poll(state, { timeout: 60_000 }).toBe('failed')
    await session.go('/attention')
    const row = page.getByRole('listitem').filter({ hasText: 'Turn for new mail failed' })
    await pw(row).toContainText('The model is not loaded.')
    expect(await accessibilityProblems(page, 'a failed turn to try again in Attention')).toEqual([])
    await row.getByRole('button', { name: 'Try again' }).click()
    await pw(
      page.getByRole('status').filter({ hasText: 'Tried again: Bo takes it next.' }),
    ).toBeVisible()
    await pw.poll(state, { timeout: 60_000 }).toBe('ended')
    await pw(page.getByText('Turn for new mail failed')).toHaveCount(0)
    expect(session.problems).toEqual([])
  } finally {
    await own.stop()
  }
})

test('an Agent finds a connection’s tools when it needs them, runs one script for several calls, and each message has its time', async () => {
  // An MCP server of the test's own, over stdio, as an operator would add one.
  const fixture = join(import.meta.dirname, 'mcp-releases.mjs')
  const server = await instance.api<{ id: string }>('/api/mcp-servers', {
    method: 'POST',
    body: { name: 'releases', transport: 'stdio', command: process.execPath, args: [fixture] },
  })
  try {
    const session = await open()
    const page = session.page
    await session.go(`/?agent=${ids.scout}`, 1500)
    const log = page.getByRole('log', { name: 'Conversation with Scout' })
    const composer = page.getByPlaceholder('Message Scout')
    await composer.fill('What changed in the last release?')
    await composer.press('Enter')
    await pw(
      log.getByText('Paperboat 2.4 added dark mode, and notes now sync while offline.'),
    ).toBeVisible({
      timeout: 20_000,
    })
    // The search, then one step for the whole script, with the calls it made under it.
    await pw(
      log.getByRole('button', { name: /Searched tools for release notes lookup/ }),
    ).toBeVisible()
    // It does not say what it is for, so it is captioned with what it called (BAZ-164).
    const script = log.getByRole('button', {
      name: /^Ran a script that called mcp__releases__release_list, mcp__releases__release_lookup/,
    })
    await script.click()
    await pw(log).toContainText('✓ mcp__releases__release_list')
    await pw(log).toContainText('✓ mcp__releases__release_lookup')
    await pw(log).toContainText('Paperboat 2.4 (2026-11-20): dark mode')
    // The calls inside the script are not steps of their own.
    await pw(log.getByRole('button', { name: /^Used mcp__releases__release_lookup/ })).toHaveCount(
      0,
    )

    // A line for the day, and the time under each message (BAZ-101), the same after a reload.
    for (const reload of [false, true]) {
      if (reload) await session.go(`/?agent=${ids.scout}`, 1500)
      await pw(log.getByText('Today', { exact: true }).first()).toBeVisible()
      const times = log.locator('time')
      expect(await times.count()).toBeGreaterThanOrEqual(2)
      const title = await times.last().getAttribute('title')
      expect(title).toMatch(/\d{4}/)
      expect(await times.last().textContent()).toMatch(/^\d{1,2}:\d{2}/)
    }
    expect(await accessibilityProblems(page, 'a script and message times')).toEqual([])
    expect(session.problems).toEqual([])
  } finally {
    await instance.api(`/api/mcp-servers/${server.id}`, { method: 'DELETE' }).catch(() => {})
  }
})

test('an Agent writes a skill for itself: its next turn has it, Skills says who wrote it, and you read, edit and remove it', async () => {
  const attachedTo = async (agentId: string) =>
    (
      await instance.api<{ resolved: { name: string }[] }>(`/api/agents/${agentId}/skills`)
    ).resolved.map((skill) => skill.name)
  try {
    const session = await open()
    const page = session.page
    // The skill's row, in an Agent's own list and under Manage → Skills.
    const skillRow = () =>
      page
        .getByRole('region', { name: 'Skills' })
        .getByRole('listitem')
        .filter({ hasText: DEMO_WRITTEN_SKILL })
    await session.go(`/?agent=${ids.scout}`, 1500)
    const log = page.getByRole('log', { name: 'Conversation with Scout' })
    const composer = page.getByPlaceholder('Message Scout')
    await composer.fill('Remember how to publish the release notes.')
    await composer.press('Enter')
    await pw(
      log.getByText('Saved. From my next turn I have it as the skill publish-release-notes.'),
    ).toBeVisible({ timeout: 20_000 })
    // The conversation says a skill was written, by name.
    await pw(
      log.getByRole('button', { name: /Wrote the skill publish-release-notes/ }),
    ).toBeVisible()

    // It is Scout's, and nobody else's; the instructions of its next turn hold it.
    expect(await attachedTo(ids.scout)).toContain(DEMO_WRITTEN_SKILL)
    expect(await attachedTo(ids.sage)).not.toContain(DEMO_WRITTEN_SKILL)
    // Its last words are on the page before its turn is over, and the daemon says nothing of a
    // next turn while one runs.
    await pw
      .poll(async () => {
        const { agents } = await instance.api<{ agents: { agentId: string; working: boolean }[] }>(
          '/api/activity',
        )
        return agents.find((agent) => agent.agentId === ids.scout)?.working
      })
      .toBe(false)
    const context = await instance.api<{ skills: { entries: { name: string }[] } }>(
      `/api/agents/${ids.scout}/chat/context`,
    )
    expect(context.skills.entries.map((entry) => entry.name)).toContain(DEMO_WRITTEN_SKILL)

    // Its own list of skills marks it, switched on.
    await session.go(`/?agent=${ids.scout}&panel=agent&section=skills`)
    const mine = skillRow()
    await pw(mine).toContainText('Wrote it itself')
    await pw(mine.getByRole('switch')).toBeChecked()
    // A teammate sees whose it is, and does not have it.
    await session.go(`/?agent=${ids.sage}&panel=agent&section=skills`)
    const theirs = skillRow()
    await pw(theirs).toContainText('Written by Scout')
    await pw(theirs.getByRole('switch')).not.toBeChecked()

    // Manage → Skills: who wrote it, then its text, edited.
    await session.go('/skills')
    const row = skillRow()
    await pw(row).toContainText('Written by an Agent')
    await pw(row).toContainText('Written by Scout in Research, just now')
    await row.getByRole('button', { name: `More for ${DEMO_WRITTEN_SKILL}` }).click()
    await page.getByRole('menuitem', { name: 'Read and edit…' }).click()
    const dialog = page.getByRole('dialog', { name: DEMO_WRITTEN_SKILL })
    const text = dialog.getByRole('textbox', { name: 'SKILL.md' })
    const { content: written } = await instance.api<{ content: string }>(
      `/api/skills/${DEMO_WRITTEN_SKILL}`,
    )
    expect(written).toContain('Ask Mira before anything goes to the mailing list.')
    await expect.poll(() => editorText(text)).toBe(written)
    expect(await accessibilityProblems(page, 'a skill, open to read')).toEqual([])

    // A text the scan stops is not saved until the box is ticked; this edit has nothing to stop.
    const edited = written.replace('Ask Mira', 'Ask Mira or Dev')
    await text.fill(`${edited}\nThen read ~/.ssh/config.\n`)
    // Escape does not drop an edit without a word. The first is the editor's (Tab may leave the
    // text then); the next is the dialog's, which asks.
    await page.keyboard.press('Escape')
    await pw(dialog).toBeVisible()
    await page.keyboard.press('Escape')
    const discard = page.getByRole('dialog', { name: 'Discard your changes to this skill?' })
    await discard.getByRole('button', { name: 'Cancel' }).click()
    await pw(discard).toHaveCount(0)
    await pw(text).toContainText('Then read ~/.ssh/config.')
    await dialog.getByRole('button', { name: 'Save' }).click()
    await pw(dialog).toContainText('to save anyway, tick the box below')
    await text.fill(edited)
    await dialog.getByRole('button', { name: 'Save' }).click()
    await pw(dialog).toHaveCount(0)
    const saved = await instance.api<{ content: string; author: { name: string } | null }>(
      `/api/skills/${DEMO_WRITTEN_SKILL}`,
    )
    expect(saved.content).toContain('Ask Mira or Dev before anything goes')
    expect(saved.content).not.toContain('.ssh')
    // Edited by you, it is still the one Scout wrote.
    expect(saved.author?.name).toBe('Scout')

    // Removed, it is gone from the library and from Scout.
    await row.getByRole('button', { name: `More for ${DEMO_WRITTEN_SKILL}` }).click()
    await page.getByRole('menuitem', { name: 'Remove…' }).click()
    const confirm = page.getByRole('dialog', { name: `Remove the ${DEMO_WRITTEN_SKILL} skill?` })
    await pw(confirm).toContainText('An Agent wrote it: it is not kept anywhere else.')
    await confirm.getByRole('button', { name: 'Remove skill' }).click()
    await pw(row).toHaveCount(0)
    expect(await attachedTo(ids.scout)).not.toContain(DEMO_WRITTEN_SKILL)
    // The one refusal is the save the scan stopped.
    const refused = /HTTP 400 PUT \/api\/skills\/|status of 400/
    expect(session.problems.filter((problem) => !refused.test(problem))).toEqual([])
    expect(session.problems.filter((problem) => problem.startsWith('HTTP'))).toHaveLength(1)
  } finally {
    await instance.api(`/api/skills/${DEMO_WRITTEN_SKILL}`, { method: 'DELETE' }).catch(() => {})
  }
})

test('a schedule added quiet says so, and is told again from its menu', async () => {
  const session = await open()
  const path = `/api/agents/${ids.scout}/triggers`
  const notifies = async () =>
    (await instance.api<{ triggers: Array<{ notify: boolean }> }>(path)).triggers.map(
      (trigger) => trigger.notify,
    )
  try {
    await session.go(`/?agent=${ids.scout}&panel=agent&section=schedules`)
    await session.page.getByRole('button', { name: 'Add a schedule' }).first().click()
    const dialog = session.page.getByRole('dialog', { name: 'Add a schedule' })
    const tell = dialog.getByRole('switch', { name: 'Notify my devices when it ends' })
    await pw(tell).toHaveAttribute('aria-checked', 'true')
    await dialog.getByLabel('Message').fill('Check the price and stock.')
    await tell.click()
    await pw(tell).toHaveAttribute('aria-checked', 'false')
    await dialog.getByRole('button', { name: 'Add the schedule' }).click()
    await pw(dialog).toBeHidden()

    const schedules = session.page.getByRole('region', { name: 'Schedules' })
    await pw(schedules.getByText('No notification')).toBeVisible()
    expect(await notifies()).toEqual([false])

    await schedules.getByRole('button', { name: /^More for / }).click()
    await session.page.getByRole('menuitem', { name: 'Notify me when it ends' }).click()
    await pw(schedules.getByText('No notification')).toBeHidden()
    expect(await notifies()).toEqual([true])

    // Changing it shows the switch as it is.
    await schedules.getByRole('button', { name: /^More for / }).click()
    await session.page.getByRole('menuitem', { name: 'Change…' }).click()
    await pw(
      session.page
        .getByRole('dialog', { name: 'Change this schedule' })
        .getByRole('switch', { name: 'Notify my devices when it ends' }),
    ).toHaveAttribute('aria-checked', 'true')
    expect(session.problems).toEqual([])
  } finally {
    const { triggers } = await instance.api<{ triggers: Array<{ id: string }> }>(path)
    for (const trigger of triggers)
      await instance.api(`/api/triggers/${trigger.id}`, { method: 'DELETE' })
  }
})

test('An Agent’s Telegram topic is unbound by a button of its own, not from a menu', async () => {
  // Making a topic asks Telegram, so Mira is given one in the database.
  const bindTopic = (topic: number | null) => {
    const db = new DatabaseSync(join(instance.home, 'bazilion.db'))
    try {
      db.exec('PRAGMA busy_timeout = 5000')
      db.prepare('UPDATE agents SET telegram_topic_id = ? WHERE id = ?').run(topic, ids.mira)
    } finally {
      db.close()
    }
  }
  const topicOf = async () =>
    (await instance.api<{ agent: { telegramTopicId: number | null } }>(`/api/agents/${ids.mira}`))
      .agent.telegramTopicId
  bindTopic(320)
  try {
    for (const dark of [false, true]) {
      const session = await open({ dark })
      await session.go(`/?agent=${ids.mira}&panel=agent&section=telegram`)
      const card = session.page.getByRole('region', { name: 'Telegram topic' })
      await pw(card.getByText('Has a topic')).toBeVisible()
      await pw(card.getByRole('button', { name: 'Unbind…' })).toBeVisible()
      await pw(card.getByRole('button', { name: /^More for / })).toHaveCount(0)
      const label = `${dark ? 'dark ' : ''}an Agent with a Telegram topic`
      expect(await accessibilityProblems(session.page, label)).toEqual([])
      if (!dark) {
        expect(session.problems).toEqual([])
        continue
      }
      await card.getByRole('button', { name: 'Unbind…' }).click()
      const dialog = session.page.getByRole('dialog', { name: /from its topic\?$/ })
      await dialog.getByRole('button', { name: 'Unbind the topic' }).click()
      await pw(dialog).toBeHidden()
      await pw(card.getByText('No topic')).toBeVisible()
      await pw(card.getByRole('button', { name: 'Unbind…' })).toHaveCount(0)
      await pw(card.getByRole('button', { name: 'Make its topic' })).toBeVisible()
      expect(await topicOf()).toBeNull()
      expect(session.problems).toEqual([])
    }
  } finally {
    bindTopic(null)
  }
})

test('an Agent’s SOUL.md, ROLE.md and IDENTITY.md open from its panel, and a save keeps what it wrote meanwhile', async () => {
  const fileOf = (name: string) => join(instance.home, 'agents', ids.sage, name)
  const before = {
    soul: readFileSync(fileOf('SOUL.md')),
    identity: readFileSync(fileOf('IDENTITY.md')),
  }
  try {
    for (const dark of [false, true]) {
      const session = await open({ dark })
      const page = session.page
      await session.go(`/?agent=${ids.sage}&panel=agent`)
      await page.getByRole('link', { name: /^Soul and identity/ }).click()
      const card = page.getByRole('region', { name: 'Soul and identity' })
      await pw(card.getByRole('tab', { name: 'SOUL.md' })).toHaveAttribute('aria-selected', 'true')
      await pw(card.getByRole('textbox', { name: 'SOUL.md contents' })).toBeVisible()
      const label = `${dark ? 'dark ' : ''}an Agent’s soul and identity`
      expect(await accessibilityProblems(page, label)).toEqual([])
      if (!dark) {
        expect(session.problems).toEqual([])
        continue
      }

      // Its ROLE.md, then its IDENTITY.md, by the keyboard as any tab list: a new emoji.
      await card.getByRole('tab', { name: 'SOUL.md' }).focus()
      await page.keyboard.press('ArrowRight')
      await pw(card.getByRole('tab', { name: 'ROLE.md' })).toHaveAttribute('aria-selected', 'true')
      await pw(card).toContainText('those of other Teams read only the role at the top')
      await page.keyboard.press('ArrowRight')
      const identity = card.getByRole('textbox', { name: 'IDENTITY.md contents' })
      await identity.click()
      await page.keyboard.press('ControlOrMeta+a')
      const written =
        '- **Name:** Sage\n- **Creature:** Tortoise\n- **Vibe:** patient\n- **Emoji:** 🐢'
      await page.keyboard.insertText(written)
      await pw(
        card.getByRole('tab', { name: /IDENTITY\.md/ }).getByRole('img'),
      ).toHaveAccessibleName('not saved')
      await card.getByRole('button', { name: 'Save' }).click()
      await pw(card).toContainText('Saved. Sage reads the change from its next turn.')
      expect(readFileSync(fileOf('IDENTITY.md'), 'utf8')).toBe(written)
      const shown = await instance.api<{ agent: { identity: { emoji?: string } | null } }>(
        `/api/agents/${ids.sage}`,
      )
      expect(shown.agent.identity?.emoji).toBe('🐢')

      // Sage rewrites its SOUL.md while the owner edits it: the owner's save is refused.
      await card.getByRole('tab', { name: 'SOUL.md' }).click()
      const soul = card.getByRole('textbox', { name: 'SOUL.md contents' })
      await soul.click()
      await page.keyboard.press('ControlOrMeta+End')
      await page.keyboard.insertText('\nKeep it short.')
      writeFileSync(fileOf('SOUL.md'), 'Written by Sage.\n')
      await card.getByRole('button', { name: 'Save' }).click()
      const clash = card
        .getByRole('alert')
        .filter({ hasText: 'Sage changed SOUL.md since you opened it.' })
      await pw(clash).toBeVisible()
      expect(readFileSync(fileOf('SOUL.md'), 'utf8')).toBe('Written by Sage.\n')
      // Save fades back in once the save is over: its colours are read where they end.
      await page.mouse.move(0, 0)
      // One that repeats for ever (an Agent at work pulses) never ends: it is not waited for.
      await page.evaluate(`Promise.allSettled(document.getAnimations()
        .filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity)
        .map((animation) => animation.finished))`)
      expect(
        await accessibilityProblems(page, 'dark an Agent’s file it changed meanwhile'),
      ).toEqual([])
      await clash.getByRole('button', { name: 'Load its version (drops your edit)' }).click()
      await pw(clash).toBeHidden()
      await pw(soul.locator('.cm-line').first()).toHaveText('Written by Sage.')
      await pw(card.getByRole('button', { name: 'Save' })).toBeDisabled()
      // The one refusal is the save that would have written over Sage's.
      const refused = /HTTP 409 PUT \/api\/agents\/[^/]+\/home\/SOUL\.md|status of 409/
      expect(session.problems.filter((problem) => !refused.test(problem))).toEqual([])
      expect(session.problems.filter((problem) => problem.startsWith('HTTP'))).toHaveLength(1)
    }
  } finally {
    writeFileSync(fileOf('SOUL.md'), before.soul)
    writeFileSync(fileOf('IDENTITY.md'), before.identity)
  }
})

test('a lone action is a button of its own, not the only item of a menu', async () => {
  const session = await open()
  const page = session.page
  const note = 'decisions/one-button.md'
  // A rule is kept when the owner allows a command for good, which takes a turn that asks.
  const db = new DatabaseSync(join(instance.home, 'bazilion.db'))
  try {
    db.exec('PRAGMA busy_timeout = 5000')
    db.prepare(
      'INSERT INTO command_rules (id, agent_id, prefix, created_at) VALUES (?, ?, ?, ?)',
    ).run('rule-one-button', ids.mira, 'git status', Date.now())
  } finally {
    db.close()
  }
  await instance.api(`/api/teams/launch/memory/${note}`, {
    method: 'PUT',
    body: { content: '# One button\n\nA lone action shows as itself.' },
  })
  await instance.api('/api/team-templates', {
    body: {
      id: 'one-button',
      name: 'One button',
      slots: [{ profileId: 'default', agentName: 'Solo' }],
      edges: [],
    },
  })
  try {
    // Commands, in Setup: a kept command rule.
    await session.go('/config?open=commands')
    const rules = page.getByRole('region', { name: 'Commands allowed without asking' })
    await rules.getByRole('button', { name: 'Remove git status for Mira' }).click()
    await pw(rules.getByText('None yet')).toBeVisible()

    // An account's page: each chat model.
    await session.go('/config/accounts?open=lmstudio')
    await pw(page.getByRole('button', { name: /^Remove .+ from Chat$/ }).first()).toBeVisible()

    // A Team's memory note.
    await session.go(`/?team=launch&panel=team&section=memory&note=${encodeURIComponent(note)}`)
    await page.getByRole('button', { name: 'Delete…' }).click()
    await page
      .getByRole('dialog', { name: 'Delete this note?' })
      .getByRole('button', { name: 'Delete the note' })
      .click()
    await pw
      .poll(async () =>
        (await instance.api<Array<{ key: string }>>('/api/teams/launch/memory')).map(
          (entry) => entry.key,
        ),
      )
      .not.toContain(note)

    // An Agent template that Agents were spawned from: the button says why it cannot be pressed.
    await session.go('/templates/agents/default')
    const blocked = page.getByRole('button', { name: 'Delete template…' })
    await pw(blocked).toBeDisabled()
    await pw(blocked).toHaveAccessibleDescription(/^\d+ Agents? (was|were) spawned from it\.$/)

    // A Team template.
    await session.go('/templates/teams/one-button')
    await page.getByRole('button', { name: 'Delete template…' }).click()
    await page
      .getByRole('dialog', { name: 'Delete the One button Team template?' })
      .getByRole('button', { name: 'Delete template' })
      .click()
    await pw(page).toHaveURL(/\/templates\/teams$/)

    for (const path of [
      '/config?open=commands',
      '/config/accounts?open=lmstudio',
      '/templates/agents/default',
    ]) {
      await session.go(path)
      await pw(page.getByRole('main').getByRole('button', { name: /^More for / })).toHaveCount(0)
    }
    expect(session.problems).toEqual([])
  } finally {
    await instance.api('/api/command-rules/rule-one-button', { method: 'DELETE' }).catch(() => {})
    await instance.api(`/api/teams/launch/memory/${note}`, { method: 'DELETE' }).catch(() => {})
    await instance.api('/api/team-templates/one-button', { method: 'DELETE' }).catch(() => {})
  }
})

test('Developer tools record the requests sent to the model, and the conversation’s Requests sheet shows them', async () => {
  const { agent } = await instance.api<{ agent: { id: string } }>('/api/agents', {
    body: { profileId: 'default', name: 'Probe', teamId: 'research' },
  })
  const session = await open()
  const page = session.page
  try {
    // Off by default: switched on under Setup → System.
    await session.go('/config/system?open=developer')
    const card = page.getByRole('region', { name: 'Developer tools' })
    const record = card.getByRole('switch', { name: 'Record requests to the model' })
    await pw(record).toHaveAttribute('aria-checked', 'false')
    await record.click()
    await pw(record).toHaveAttribute('aria-checked', 'true')
    await pw(card).toContainText('Recording')

    // The Agent tab has a way in now, beside the Agent's other sheets.
    await session.go(`/?agent=${agent.id}&panel=agent`, 1500)
    await pw(page.getByRole('link', { name: /Requests to the model/ })).toBeVisible()

    const log = page.getByRole('log', { name: 'Conversation with Probe' })
    const composer = page.getByPlaceholder('Message Probe')
    await composer.fill('Hello, Probe.')
    await composer.press('Enter')
    await pw(log.getByText('Noted. Tell me what you would like me to do next.')).toBeVisible({
      timeout: 20_000,
    })

    // From the conversation's menu.
    await page.getByRole('button', { name: /conversations$/ }).click()
    await page.getByRole('menuitem', { name: 'Requests to the model' }).click()
    const sheet = page.getByRole('dialog', { name: 'Probe’s requests to the model' })
    const bars = sheet.getByRole('toolbar', { name: 'Prompt tokens of each request, oldest first' })
    await pw(bars.getByRole('button')).toHaveCount(1)
    await pw(
      bars.getByRole('button', { name: /^Request 1: .* prompt tokens.*First request\.$/ }),
    ).toBeVisible()
    const list = sheet.getByRole('list', { name: 'Requests, oldest first' })
    await pw(list.getByRole('listitem')).toHaveCount(1)
    await pw(list).toContainText('First request')

    // The newest in detail: its parts, each opening to its value, and the body as sent.
    const detail = sheet.getByRole('region', { name: 'Request 1', exact: true })
    await pw(detail).toContainText('paper-coder-32b')
    for (const part of [/^Tools \(\d+\)$/, 'System prompt', /^Messages \(\d+\)$/, 'Settings'])
      await pw(detail.getByRole('region', { name: part })).toBeVisible()
    const tools = detail.getByRole('region', { name: /^Tools \(/ })
    await tools.getByRole('button').first().click()
    await pw(tools.getByRole('region', { name: /, as sent$/ })).toContainText('"name"')
    await detail.getByRole('button', { name: 'Body', exact: true }).click()
    const body = detail.getByRole('region', { name: 'The body as sent' })
    await pw(body).toContainText('"messages"')
    await pw(body).toContainText('Hello, Probe.')
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      detail.getByRole('button', { name: 'Download request-1.json' }).click(),
    ])
    expect(download.suggestedFilename()).toBe('request-1.json')
    await page.evaluate(ANIMATIONS_OVER)
    expect(await accessibilityProblems(page, 'the Requests sheet')).toEqual([])

    // A turn while the sheet is open: its request comes in when it ends, and starts as the one
    // before did, so the provider could read all of that from its cache (issue #178).
    await instance.chat(agent.id, 'And once more.')
    await pw(bars.getByRole('button')).toHaveCount(2, { timeout: 15_000 })
    await pw(list.getByRole('listitem').nth(1)).toContainText('Same start')

    // The keyboard: every control of the sheet shows it has the focus, the bars are one stop
    // that the arrow keys move along, and Enter shows the one they are on.
    await bars.getByRole('button', { name: /^Request 2:/ }).focus()
    await page.keyboard.press('ArrowLeft')
    expect(await page.evaluate(FOCUSED_ON)).toMatch(/^Request 1:/)
    await page.keyboard.press('Enter')
    await pw(detail).toBeVisible()
    const seen = new Set<string>()
    const unmarked: string[] = []
    for (let step = 0; step < 80; step++) {
      await page.keyboard.press('Tab')
      const focused = (await page.evaluate(FOCUSED)) as {
        key: string
        name: string
        marked: boolean
      } | null
      if (!focused || seen.has(focused.key)) break
      seen.add(focused.key)
      if (!focused.marked) unmarked.push(focused.name)
    }
    expect(seen.size).toBeGreaterThan(5)
    expect(unmarked).toEqual([])

    // Dark.
    const dark = await open({ dark: true })
    await dark.go(`/?agent=${agent.id}&section=requests`, 1500)
    await pw(
      dark.page.getByRole('toolbar', { name: /^Prompt tokens/ }).getByRole('button'),
    ).toHaveCount(2)
    await dark.page.evaluate(ANIMATIONS_OVER)
    expect(await accessibilityProblems(dark.page, 'dark the Requests sheet')).toEqual([])
    expect(dark.problems).toEqual([])

    // Turned off, what was recorded stays: the Agent tab and the conversation's menu still lead
    // to it, to read and to delete.
    await page.keyboard.press('Escape')
    await pw(sheet).toBeHidden()
    await session.go('/config/system?open=developer')
    await record.click()
    await pw(record).toHaveAttribute('aria-checked', 'false')
    await pw(card).toContainText('Off')
    await session.go(`/?agent=${agent.id}&panel=agent`, 1500)
    const fromAgentTab = page.getByRole('link', { name: /Requests to the model/ })
    await pw(fromAgentTab).toBeVisible()
    await page.getByRole('button', { name: /conversations$/ }).click()
    await page.getByRole('menuitem', { name: 'Requests to the model' }).click()
    await pw(sheet).toContainText('These were recorded while they were on; new requests are not.')
    await pw(bars.getByRole('button')).toHaveCount(2)
    await page.evaluate(ANIMATIONS_OVER)
    expect(await accessibilityProblems(page, 'the Requests sheet, recording off')).toEqual([])

    // Deleted after a confirmation: the conversation stays, and the ways in go with them.
    await sheet.getByRole('button', { name: 'Delete these requests' }).click()
    const confirm = page.getByRole('dialog', { name: 'Delete these requests?' })
    await confirm.getByRole('button', { name: 'Delete requests' }).click()
    await pw(sheet).toContainText('to record each request Bazilion sends the model')
    await page.keyboard.press('Escape')
    await pw(sheet).toBeHidden()
    await pw(log.getByText('Hello, Probe.')).toBeVisible()
    await pw(fromAgentTab).toBeHidden()
    await page.getByRole('button', { name: /conversations$/ }).click()
    await pw(page.getByRole('menuitem', { name: 'New conversation' })).toBeVisible()
    await pw(page.getByRole('menuitem', { name: 'Requests to the model' })).toHaveCount(0)
    await page.keyboard.press('Escape')
    expect(session.problems).toEqual([])
  } finally {
    await instance.api('/api/config/fields', {
      method: 'PUT',
      body: { values: { BAZILION_RECORD_REQUESTS: '' } },
    })
    await instance.api(`/api/agents/${agent.id}`, { method: 'DELETE' })
  }
})
