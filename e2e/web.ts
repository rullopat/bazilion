// What the files of the browser tests of the web UI (web-*.e2e.test.ts) share: Bazilion on the built
// package with the demo, a browser signed in to it, and what several of them read in a page.
// Each file starts its own, so that any of them runs alone and beside the others.

import type { Browser, Locator } from 'playwright'
import { afterAll, afterEach, beforeAll } from 'vitest'
import { closeBrowser, launchBrowser, type Session, signIn } from './browser.ts'
import {
  createLaunchSite,
  DEMO_MODEL,
  type DemoIds,
  demoScripts,
  seedDemoBase,
  seedDemoHistory,
} from './demo.ts'
import { type Instance, startInstance } from './instance.ts'
import { type ModelServer, startModelServer } from './model-server.ts'

export let model: ModelServer

export let instance: Instance

export let browser: Browser

export let ids: DemoIds

// How often the stand-in has been asked to mend the kite: it refuses the first two times.
let kiteTries = 0

export const sessions: Session[] = []

/** A reply of several views, with what makes a text tall at once: code, a table, a list. */
const LINE = 'Each track of the launch has an owner, a date and a check before it ships. '

const WRITTEN_OUT = [
  '## The plan',
  LINE.repeat(4),
  `\`\`\`js\n${'console.log("a line of the script that sets the theme")\n'.repeat(14)}\`\`\``,
  `| Track | Owner | Due |\n| --- | --- | --- |\n${Array.from({ length: 12 }, (_, i) => `| Track ${i} | Dev | Wed |`).join('\n')}`,
  LINE.repeat(5),
  Array.from({ length: 14 }, (_, i) => `- Point ${i}: ${LINE}`).join('\n'),
  `### And then\n${LINE.repeat(6)}`,
  'That is the whole plan.',
].join('\n\n')

/** How many minutes the stand-in reads out, a line each, before it says that was the last. */
export const MINUTES = 200

/** Bazilion with the Paperboat demo and a browser, for the tests of the file that calls this. */
export function startWeb(): void {
  beforeAll(async () => {
    let known: Partial<DemoIds> = {}
    model = await startModelServer(
      [
        // The summary Pi asks for when it compacts a conversation. First of all: the request
        // holds the conversation it is of, with words the scripts below answer to. One
        // conversation's takes a while, so that its page is seen while it is made (BAZ-163).
        {
          match:
            /take stock of the first half[\s\S]*The messages above are a conversation to summarize/i,
          steps: () => [
            {
              text: '## Goal\nCount the year, a half at a time.\n\n## Progress\n### Done\n- The first half is counted.',
              delay: 4000,
            },
          ],
        },
        {
          match: /The messages above are a conversation to summarize/,
          steps: () => [
            {
              text: '## Goal\nCount the year, a half at a time.\n\n## Progress\n### Done\n- The first half is counted.',
            },
          ],
        },
        // Replies that say how full the model's window is by then, of the stand-in's 32,768
        // tokens: after the second, a turn as long again would get to where a conversation is
        // compacted, so its summary is made ahead of time (BAZ-163).
        {
          match: /take stock of the first half/i,
          steps: () => [{ text: 'The first half is counted.', tokens: 11_000 }],
        },
        {
          match: /take stock of the second half/i,
          steps: () => [{ text: 'The second half is counted.', tokens: 22_000 }],
        },
        {
          match: /and what does the year come to/i,
          steps: () => [{ text: 'The year comes to twelve good months.', tokens: 9_000 }],
        },
        // Written a few lines at a time, as a model's words reach a page: it draws them as they
        // come, and each piece makes the conversation taller by more than counts as its end.
        {
          match: /write the plan out at length/i,
          steps: () => [{ text: WRITTEN_OUT, every: 40, words: 40 }],
        },
        // Longer, and a few words in every frame: time for a reader to do something while it is
        // written, with the page drawn again all the while.
        {
          match: /write the plan out three times/i,
          steps: () => [
            { text: [WRITTEN_OUT, WRITTEN_OUT, WRITTEN_OUT].join('\n\n'), every: 15, words: 8 },
          ],
        },
        // Written for most of a minute, a few lines a second: time for a reader to do several
        // things while it is written, on a slow machine too. The tests that ask for it do not
        // wait for its end.
        {
          match: /write the plan out for a while/i,
          steps: () => [
            {
              text: Array.from({ length: 8 }, () => WRITTEN_OUT).join('\n\n'),
              every: 60,
              words: 8,
            },
          ],
        },
        // A provider that refuses, as one whose usage limit was reached does. Not a passing
        // failure, so the Agent does not ask again.
        {
          match: /ask a provider that refuses/i,
          steps: () => [
            {
              refuse: { status: 402, message: 'You have reached your usage limit for this week.' },
            },
          ],
        },
        // Another Agent's request whose first two turns the provider refuses, and whose third, once
        // it is tried again, goes through.
        {
          match: /\) ---\nMend the kite\./,
          wakes: true,
          steps: () =>
            kiteTries++ < 2
              ? [{ refuse: { status: 400, message: 'The model is not loaded.' } }]
              : [{ text: 'The kite is mended.' }],
        },
        // The same refusal, answered by the fallback model (BAZ-128), which Bazilion tells to
        // answer in the refused model's place.
        {
          match: /ask a refusing provider with a fallback/i,
          steps: () => [
            {
              refuse: { status: 402, message: 'You have reached your usage limit for this week.' },
            },
          ],
        },
        {
          match: /answer in its place/i,
          steps: () => [{ text: 'The fallback wrote this reply.' }],
        },
        // A step with thirty lines to show when it is opened.
        {
          match: /count to thirty/i,
          steps: () => [
            { tools: [{ name: 'bash', args: { command: 'seq 1 30' } }] },
            { text: 'Counted to thirty.' },
          ],
        },
        // More steps than a group shows open once it is done, each a while after the one before:
        // between two of them none runs, as while a model decides the next.
        {
          // The Agent gives itself another emoji, in its own IDENTITY.md, as Agents do.
          match: /take another emoji/i,
          steps: () => [
            {
              tools: [
                {
                  name: 'home_write',
                  args: {
                    file: 'IDENTITY.md',
                    content: '# IDENTITY.md\n\n- **Name:** Chameleon\n- **Emoji:** 🐙\n',
                  },
                },
              ],
            },
            { text: 'I am an octopus from now on.' },
          ],
        },
        {
          match: /go through the notes one by one/i,
          steps: () => [
            ...Array.from({ length: 8 }, (_, index) => ({
              tools: [{ name: 'bash', args: { command: `echo note ${index + 1}` } }],
              delay: 400,
            })),
            { text: 'All the notes are done.', delay: 400 },
          ],
        },
        // A reply written for a good while, a numbered line at a time: a page that joins it can
        // be seen to hold it as far as it is written (BAZ-160).
        {
          match: /read the minutes aloud/i,
          steps: () => [
            {
              text: [
                ...Array.from(
                  { length: MINUTES },
                  (_, index) => `Minute ${index + 1}: nothing to report here.`,
                ),
                'That was the last minute.',
              ].join('\n\n'),
              every: 50,
              // A line to a piece: its six words, and the two line ends after them.
              words: 7,
            },
          ],
        },
        // Steps that take a while, so that the Agent is told something between two of them
        // (BAZ-159), and what it answers to what it was told.
        {
          match: /file the receipts one by one/i,
          steps: () => [
            ...Array.from({ length: 12 }, (_, index) => ({
              tools: [{ name: 'bash', args: { command: `echo receipt ${index + 1}` } }],
              delay: 500,
            })),
            { text: 'All twelve receipts are filed.', delay: 500 },
          ],
        },
        {
          match: /leave the rest for monday/i,
          steps: () => [{ text: 'Stopped there: the rest waits until Monday.' }],
        },
        // A turn that takes a while, so the next message is queued as a follow-up.
        {
          match: /think the week over first/i,
          steps: () => [{ text: 'Thought it over: the week looks calm.', delay: 4_000 }],
        },
        // A command the classifier flags (an environment dump): it waits to be allowed.
        {
          match: /count the shell's variables/i,
          steps: () => [
            { tools: [{ name: 'bash', args: { command: 'env | wc -l' } }] },
            { text: 'Counted the variables.' },
          ],
        },
        // Told that Bazilion started again and that the command was allowed meanwhile (BAZ-162),
        // it does what it is told: the same command again.
        {
          match: /Bazilion started again[\s\S]*env \| wc -l\nThey allowed it\./,
          steps: () => [
            { tools: [{ name: 'bash', args: { command: 'env | wc -l' } }] },
            { text: 'Counted the variables.' },
          ],
        },
        // What an Agent is at (BAZ-164): a model that takes a while to answer, says a few words
        // and takes a while to write a script, which says what it is for and makes a call that
        // takes a while.
        {
          match: /compare the offers with a script/i,
          steps: () => [
            {
              delay: 3_000,
              text: 'I will compare them in one script.',
              writes: { pieces: 12, every: 300 },
              tools: [
                {
                  name: 'codemode',
                  args: {
                    code: [
                      '// Compare the three offers',
                      'await tools.bash({ command: "sleep 3 && echo spring" })',
                      'return "spring is the best of the three"',
                    ].join('\n'),
                  },
                },
              ],
            },
            { text: 'The spring offer is the best of the three.', delay: 300 },
          ],
        },
        // A script that does not say what it is for.
        {
          match: /add the two lists with a script/i,
          steps: () => [
            {
              tools: [
                {
                  name: 'codemode',
                  args: {
                    code: [
                      'await tools.bash({ command: "echo one" })',
                      'await tools.bash({ command: "echo two" })',
                      'return "added"',
                    ].join('\n'),
                  },
                },
              ],
            },
            { text: 'Both lists are added.' },
          ],
        },
        // A request its server reads for a while, saying how far it is: a llama.cpp server
        // does, to a request that asks.
        {
          match: /read the long brief/i,
          steps: () => [
            {
              text: 'The brief is read.',
              reads: { total: 9_000, cache: 1_000, pieces: 24, every: 250 },
            },
          ],
        },
        // What only models of a server of one's own do (BAZ-167), a call a step: a text said in
        // the voice of a recording and in one described, a picture as SVG, a question and a check.
        {
          match: /use the models of my own server/i,
          steps: () => [
            {
              tools: [
                {
                  name: 'speak',
                  args: {
                    text: 'Good morning, everyone.',
                    like: 'voice.wav',
                    like_text: 'Testing, one, two, three.',
                  },
                },
              ],
            },
            {
              tools: [
                {
                  name: 'speak',
                  args: { text: 'Good evening.', describe: 'An old man with a low, warm voice.' },
                },
              ],
            },
            { tools: [{ name: 'picture_to_svg', args: { path: 'logo.png' } }] },
            {
              tools: [
                {
                  name: 'decide',
                  args: {
                    about: 'The parcel arrived two days after the date on the order.',
                    questions: [{ id: 'late', type: 'noul', question: 'Was the parcel late?' }],
                  },
                },
              ],
            },
            { tools: [{ name: 'moderate', args: { text: 'See you at the harbour at six.' } }] },
            { text: 'All five are done.' },
          ],
        },
        ...demoScripts(() => known),
      ],
      { model: DEMO_MODEL },
    )
    instance = await startInstance({ modelUrl: model.url })
    browser = await launchBrowser()
    ids = await seedDemoBase(instance, await createLaunchSite())
    known = ids
    await seedDemoHistory(instance, ids)
  })

  afterEach(async () => {
    // No question or turn outlives its test.
    for (const id of Object.values(ids ?? {}))
      await instance.api(`/api/agents/${id}/cancel`, { method: 'POST' }).catch(() => {})
    await Promise.all(sessions.splice(0).map((session) => session.close()))
  })

  afterAll(async () => {
    // The servers first: a browser that hangs on closing must not leave them running.
    await instance?.stop()
    await model?.close()
    await closeBrowser(browser)
  })
}

export async function open(options: Parameters<typeof signIn>[2] = {}): Promise<Session> {
  const session = await signIn(browser, instance, options)
  sessions.push(session)
  return session
}

// The focused element, and whether something shows it: an outline, a ring (a box shadow) or a
// change of border or background against the same element without the focus. Run in the page.
export const FOCUSED = `(() => {
  const el = document.activeElement
  if (!el || el === document.body) return null
  // A field may show the focus on the box around it (focus-within), so two levels up count too.
  const boxes = [el, el.parentElement, el.parentElement?.parentElement].filter(Boolean)
  // A ring that fades in is read where it ends: a slow computer reads it before it shows.
  const settle = () => {
    for (const animation of document.getAnimations())
      if (animation instanceof CSSTransition) animation.finish()
  }
  const look = () =>
    (settle(),
    boxes.map((box) => {
      const style = getComputedStyle(box)
      return [
        style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0,
        style.boxShadow,
        style.borderColor,
        style.backgroundColor,
      ].join('|')
    }))
  const focused = look()
  el.blur()
  const unfocused = look()
  el.focus()
  const ownOutline = focused[0].startsWith('true')
  const marked = ownOutline || focused.some((value, index) => value !== unfocused[index])
  const path = []
  for (let node = el; node && node !== document.body; node = node.parentElement)
    path.unshift(node.tagName + ':' + Array.prototype.indexOf.call(node.parentElement?.children ?? [], node))
  const name = (el.getAttribute('aria-label') || el.textContent || el.tagName).replace(/\\s+/g, ' ').trim().slice(0, 60)
  // A Markdown editor's text keeps Tab for itself until Escape (BAZ-130).
  const editor = Boolean(el.closest('.cm-content'))
  return { key: path.join('/'), name: el.tagName.toLowerCase() + ' "' + name + '"', marked, editor }
})()`

/** What a Markdown editor holds, line by line: a short text is drawn whole (BAZ-130). */
export const editorText = async (editor: Locator) =>
  (await editor.locator('.cm-line').allTextContents()).join('\n')

// What has the page's focus, by name. (toBeFocused also wants the window to have the computer's,
// which a Mac in use takes away; if the element does not have it, this says what does.)
export const FOCUSED_ON = `(() => {
  const el = document.activeElement
  return el?.getAttribute('aria-label') || el?.getAttribute('name') || el?.tagName || 'nothing'
})()`

export function pages(): string[] {
  return [
    '/',
    `/?agent=${ids.mira}`,
    `/?agent=${ids.dev}&panel=changes`,
    `/?agent=${ids.mira}&panel=connections`,
    `/?agent=${ids.quill}&panel=files`,
    `/?agent=${ids.mira}&panel=agent&section=schedules`,
    `/?agent=${ids.mira}&panel=agent&section=jobs`,
    // With Developer tools off and nothing recorded: where to turn them on.
    `/?agent=${ids.mira}&section=requests`,
    `/?agent=${ids.dev}&view=changes`,
    `/?agent=${ids.mira}&view=connections`,
    '/?team=launch',
    '/attention',
    '/agents',
    '/teams',
    '/skills',
    '/templates/agents',
    '/templates/agents/default',
    `/templates/agents/from/${ids.mira}`,
    '/templates/teams',
    '/templates/teams/from/launch',
    ...SETUP_PAGES,
    '/usage',
    `/usage?days=7&agent=${ids.mira}`,
  ]
}

/** Setup: its four pages, and what opens on each. */
export const SETUP_PAGES = [
  '/config',
  ...[
    'chat',
    'web-search',
    'web-pages',
    'browser',
    'commands',
    'memory-search',
    'images',
    'video',
    'audio',
    'transcription',
    'speech',
    // One that only a model server of one's own does, as it is without one (BAZ-167).
    'voice-cloning',
  ].map((open) => `/config?open=${open}`),
  '/config/accounts',
  '/config/accounts?open=lmstudio',
  '/config/accounts?add=new',
  '/config/accounts?add=app',
  '/config/accounts?add=microsoft365',
  '/config/accounts?add=brave',
  '/config/accounts?pick=true',
  '/config/you',
  ...['about-you', 'telegram', 'notifications', 'other-devices', 'signed-in'].map(
    (open) => `/config/you?open=${open}`,
  ),
  '/config/system',
  ...['version', 'health', 'backup', 'conversations', 'developer'].map(
    (open) => `/config/system?open=${open}`,
  ),
]

/**
 * An Agent of the Launch Team that has said nothing yet, its conversation open (in a tall window
 * unless said), for `run`. It is gone afterwards, whatever `run` did: a turn still running is
 * stopped first, since an Agent at work is not removed.
 */
export async function withWriter(
  name: string,
  run: (writer: {
    session: Session
    page: Session['page']
    log: ReturnType<Session['page']['getByRole']>
    way: ReturnType<Session['page']['getByRole']>
    say: (words: string) => Promise<void>
  }) => Promise<void>,
  window = { width: 1440, height: 900 },
) {
  const { agent } = await instance.api<{ agent: { id: string } }>('/api/agents', {
    body: { profileId: 'default', name, teamId: 'launch' },
  })
  try {
    const session = await open(window)
    await session.go(`/?agent=${agent.id}`)
    const page = session.page
    await run({
      session,
      page,
      log: page.getByRole('log', { name: `Conversation with ${name}` }),
      way: page.getByRole('button', { name: 'Go to the latest message' }),
      say: async (words: string) => {
        await page.getByPlaceholder(`Message ${name}`).fill(words)
        await page.keyboard.press('Enter')
      },
    })
  } finally {
    await instance.api(`/api/agents/${agent.id}/cancel`, { method: 'POST' }).catch(() => {})
    await removeAgent(agent.id)
  }
}

/** The timeline's rail as it stands in the window: its handle, its marks, and the conversation. */
export interface Rail {
  /** The middle of the rail, across. */
  x: number
  top: number
  bottom: number
  handle: { top: number; bottom: number }
  marks: { top: number; bottom: number }[]
  scrollTop: number
  total: number
  view: number
}

export const RAIL = `(() => {
  const handle = document.querySelector('[data-timeline-handle]')
  const rail = handle.parentElement
  const log = document.querySelector('[role="log"]')
  const box = rail.getBoundingClientRect()
  const at = handle.getBoundingClientRect()
  return {
    x: box.left + box.width / 2,
    top: box.top,
    bottom: box.bottom,
    handle: { top: at.top, bottom: at.bottom },
    marks: Array.from(rail.querySelectorAll('button')).map((mark) => {
      const around = mark.getBoundingClientRect()
      return { top: around.top, bottom: around.bottom }
    }),
    scrollTop: log.scrollTop,
    total: log.scrollHeight,
    view: log.clientHeight,
  }
})()`

/**
 * A height of the rail between two others that is on no mark, with room around it: the middle
 * of the widest stretch the marks leave free there.
 */
export function besideTheMarks(rail: Rail, from: number, to: number): number {
  let best = { from: 0, to: 0 }
  let start: number | null = null
  for (let y = Math.ceil(from); y <= Math.floor(to) + 1; y++) {
    const free =
      y <= Math.floor(to) && !rail.marks.some((mark) => y >= mark.top - 2 && y <= mark.bottom + 2)
    if (free && start === null) start = y
    if (!free && start !== null) {
      if (y - 1 - start > best.to - best.from) best = { from: start, to: y - 1 }
      start = null
    }
  }
  if (best.to - best.from < 2) throw new Error('the marks leave no place free on the rail there')
  return Math.round((best.from + best.to) / 2)
}

// Run in the page: a dialog fades in, and is only as it will stay once that has ended.
export const ANIMATIONS_OVER = `Promise.allSettled(document.getAnimations()
  .filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity)
  .map((animation) => animation.finished))`

export const removeAgent = (id: string) =>
  instance.api(`/api/agents/${id}`, { method: 'DELETE' }).catch(() => {})
