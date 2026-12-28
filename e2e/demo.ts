// The demo used by the browser tests and the website's pictures: "Paperboat", a small note-taking
// app shipping its 2.0. Three Teams, seven Agents, a linked Git project, memory notes, finished
// conversations, templates and skills, all made through the daemon's API (and a few files), and
// the stand-in model's script for each conversation. Every name, key and file is invented.

import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Browser } from 'playwright'
import { connectStandIn, type Instance } from './instance.ts'
import type { Script } from './model-server.ts'

// The scratch folders the demo makes (its project, the skills it imports) go when the run ends.
const scratch: string[] = []
process.once('exit', () => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true })
})

function scratchDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  scratch.push(dir)
  return dir
}

export const DEMO_MODEL = 'paper-coder-32b'

/** About you in the demo: what every Team's Agents are told about the owner. */
export const DEMO_ABOUT_YOU =
  '# About me\n\nI run Paperboat, a small note-taking app. I like short answers and plain language.\n'
/** What an Agent adds to it when asked (the script below), and the skill one writes. */
export const DEMO_ABOUT_YOU_LEARNED = `${DEMO_ABOUT_YOU}\nI read reports on my phone in the morning: keep them to one screen.\n`
export const DEMO_WRITTEN_SKILL = 'publish-release-notes'

export type DemoIds = Record<
  'mira' | 'dev' | 'pixel' | 'quill' | 'baziu' | 'scout' | 'sage',
  string
>

const INDEX_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Paperboat — notes that sail with you</title>
    <link rel="stylesheet" href="styles.css" />
  </head>
  <body>
    <header class="top">
      <strong>Paperboat</strong>
    </header>
    <main>
      <h1>Notes that sail with you</h1>
      <p>Write once, find it anywhere. Paperboat keeps your notes in plain files you own.</p>
      <a class="cta" href="/download">Download for free</a>
    </main>
  </body>
</html>
`
const STYLES_CSS = `body {
  margin: 0;
  font-family: Georgia, serif;
  background: #fbf8f1;
  color: #2b2118;
}
.top {
  display: flex;
  justify-content: space-between;
  padding: 1rem 2rem;
}
main {
  max-width: 40rem;
  margin: 6rem auto;
  padding: 0 1.5rem;
}
.cta {
  display: inline-block;
  padding: 0.7rem 1.2rem;
  border-radius: 10px;
  background: #356e8f;
  color: #fbf8f1;
}
`
const DARK_INDEX_HTML = INDEX_HTML.replace(
  '    <link rel="stylesheet" href="styles.css" />\n',
  '    <link rel="stylesheet" href="styles.css" />\n    <script src="theme.js" defer></script>\n',
).replace(
  '      <strong>Paperboat</strong>\n',
  '      <strong>Paperboat</strong>\n      <button id="theme-toggle" type="button" aria-pressed="false">Dark mode</button>\n',
)
const DARK_STYLES_CSS = `:root {
  --paper: #fbf8f1;
  --ink: #2b2118;
  --accent: #356e8f;
}
:root[data-theme='dark'] {
  --paper: #17120d;
  --ink: #f3ece0;
  --accent: #7bb4d2;
}
${STYLES_CSS.replace('background: #fbf8f1;\n  color: #2b2118;', 'background: var(--paper);\n  color: var(--ink);').replace('background: #356e8f;\n  color: #fbf8f1;', 'background: var(--accent);\n  color: var(--paper);')}`
const THEME_JS = `const KEY = 'paperboat-theme'
const root = document.documentElement
const button = document.getElementById('theme-toggle')

function apply(theme) {
  root.dataset.theme = theme
  button.setAttribute('aria-pressed', String(theme === 'dark'))
  button.textContent = theme === 'dark' ? 'Light mode' : 'Dark mode'
}

apply(localStorage.getItem(KEY) ?? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'))
button.addEventListener('click', () => {
  const next = root.dataset.theme === 'dark' ? 'light' : 'dark'
  localStorage.setItem(KEY, next)
  apply(next)
})
`
const LAUNCH_POST = `# Paperboat 2.0 is here

Your notes, in plain files you own — now faster, calmer and easier on the eyes.

**What is new**

- **Dark mode.** One click, and it remembers your choice.
- **Instant search.** Results as you type, across every notebook.
- **Quiet sync.** Changes travel in the background; no more spinner.

Paperboat 2.0 is a free update for everyone. Download it today, open your notes and keep
sailing.

Thank you for writing with us.
`

/** The stand-in model's script for each conversation of the demo. */
export function demoScripts(ids: () => Partial<DemoIds>): Script[] {
  return [
    {
      // BAZ-104: an Agent writes down how it does something, as a skill of its own.
      match: /remember how to publish the release notes/i,
      steps: () => [
        {
          text: 'Writing it down as a skill.',
          tools: [
            {
              name: 'skill_write',
              args: {
                name: DEMO_WRITTEN_SKILL,
                description:
                  'How Paperboat release notes are published. Use it when a release is ready to announce.',
                body: [
                  '# Publish the release notes',
                  '',
                  '1. Write the notes in `notes/release.md`: what is new first, fixes after.',
                  '2. Run `make notes` and open `dist/notes.html` to check the links.',
                  '3. Ask Mira before anything goes to the mailing list.',
                ].join('\n'),
              },
            },
          ],
        },
        { text: 'Saved. From my next turn I have it as the skill publish-release-notes.' },
      ],
    },
    {
      // BAZ-108: what an Agent learns about the owner goes to About you, which every Team reads.
      match: /i read reports on my phone/i,
      steps: () => [
        { tools: [{ name: 'user_md_get', args: { part: 'shared' } }] },
        {
          tools: [
            {
              name: 'user_md_write',
              args: {
                part: 'shared',
                content: DEMO_ABOUT_YOU_LEARNED,
                if_match: createHash('sha256').update(DEMO_ABOUT_YOU).digest('hex').slice(0, 16),
              },
            },
          ],
        },
        { text: 'Noted for every Team: reports that fit one phone screen.' },
      ],
    },
    {
      // BAZ-100: an MCP connection's tools found when needed, then one script for several calls.
      match: /what changed in the last release/i,
      steps: () => [
        {
          text: 'Let me find the release tools.',
          tools: [{ name: 'tool_search', args: { query: 'release notes lookup' } }],
        },
        {
          tools: [
            {
              name: 'codemode',
              args: {
                code: [
                  'const list = await tools.mcp__releases__release_list({})',
                  'const latest = list.split(", ")[0]',
                  'return await tools.mcp__releases__release_lookup({ version: latest })',
                ].join('\n'),
              },
            },
          ],
        },
        { text: 'Paperboat 2.4 added dark mode, and notes now sync while offline.' },
      ],
    },
    {
      // BAZ-097: a progress card that a second call updates, and a drawing in the chat.
      match: /track the launch checklist/i,
      steps: () => [
        {
          text: 'Starting on the checklist.',
          tools: [
            {
              name: 'progress',
              args: {
                task: 'Launch checklist',
                steps: [
                  { step: 'Draft the post', state: 'done' },
                  { step: 'Review the copy', state: 'doing', note: 'with Quill' },
                  { step: 'Schedule it', state: 'todo' },
                ],
              },
            },
          ],
        },
        {
          text: 'Here is where it stands.',
          tools: [
            {
              name: 'canvas',
              args: {
                name: 'launch-chart',
                svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 40"><rect width="80" height="40" fill="#3b6fd8"/><text x="4" y="24">2 of 3</text></svg>',
              },
            },
          ],
        },
        { text: 'The checklist is two-thirds done.' },
      ],
    },
    {
      match: /which headline/i,
      steps: () => [
        {
          text: 'One decision before I finalise the draft.',
          tools: [
            {
              name: 'ask_user',
              args: {
                questions: [
                  {
                    prompt: 'Which headline should the announcement use?',
                    choices: [
                      {
                        label: 'Paperboat 2.0 is here',
                        description: 'Plain and direct, as drafted.',
                      },
                      {
                        label: 'Your notes just got calmer',
                        description: 'Leads with the feeling, not the version.',
                      },
                    ],
                    recommendedIndex: 0,
                  },
                ],
              },
            },
          ],
        },
        { text: 'Thanks. I will update the draft.' },
      ],
    },
    {
      match: /what our competitors/i,
      steps: () => [
        {
          text: 'Starting with what we already have on file.',
          tools: [{ name: 'grep', args: { pattern: 'pricing', path: '.' } }],
        },
        // Held back so the turn stays in progress while it is looked at.
        { delay: 900_000, text: 'Nothing on file yet. I will start a fresh comparison.' },
      ],
    },
    {
      match: /plan the work and hand it out/i,
      steps: () => [
        {
          text: 'Friday is tight but doable. I am splitting it into three parallel tracks and handing them out now.',
          tools: [
            {
              name: 'send_message',
              args: {
                to: ids().dev,
                text: 'Landing page: add the dark-mode toggle (header button, remembers the choice). Keep the diff small; Friday is the ship date. Tell me when it is ready for review.',
              },
            },
            {
              name: 'send_message',
              args: {
                to: ids().pixel,
                text: 'We need a 1200×630 cover image for the 2.0 announcement, warm palette, one light and one dark variant. Deliver both as PNG.',
              },
            },
            {
              name: 'send_message',
              args: {
                to: ids().quill,
                text: 'Please draft the 2.0 launch announcement: short, friendly, about 150 words. Lead with dark mode, instant search and quiet sync.',
              },
            },
          ],
        },
        {
          text: `Here is the plan for Friday.

## Tracks

| Track | Owner | Due |
| --- | --- | --- |
| Dark-mode toggle on the landing page | **Dev** | Wed |
| Cover image, light and dark | **Pixel** | Wed |
| Launch announcement, 150 words | **Quill** | Thu |

## Checkpoints

1. **Wednesday** — code and image ready; I review the diff.
2. **Thursday** — announcement final, you approve the copy.
3. **Friday 10:00** — ship.

I have messaged all three. I will tell you as soon as something needs your decision.`,
        },
      ],
    },
    {
      // In a summarized conversation: the Agent rereads what the summary replaced.
      match: /what did i first ask/i,
      steps: () => [
        { tools: [{ name: 'recall', args: { query: 'dark-mode' } }] },
        {
          text: 'From before the summary: your first ask was **the dark-mode toggle** for the landing page.',
        },
      ],
    },
    {
      match: /dark-mode toggle/i,
      steps: () => [
        {
          text: 'Let me look at what is there first.',
          tools: [{ name: 'bash', args: { command: 'ls site && git log --oneline -3' } }],
        },
        { tools: [{ name: 'read', args: { path: 'site/index.html' } }] },
        {
          text: 'No theme handling yet. I will add a small script, a toggle in the header, and move the colours to variables.',
          tools: [
            { name: 'write', args: { path: 'site/theme.js', content: THEME_JS } },
            { name: 'write', args: { path: 'site/index.html', content: DARK_INDEX_HTML } },
            { name: 'write', args: { path: 'site/styles.css', content: DARK_STYLES_CSS } },
          ],
        },
        {
          tools: [
            {
              name: 'bash',
              args: {
                command: 'git add -N site/theme.js && git status --short && git diff --stat',
              },
            },
          ],
        },
        {
          text: `**Dark mode is in.** Three files changed, nothing else touched.

- \`site/theme.js\` (new): reads the saved choice, falls back to the system setting, and flips \`data-theme\` on the page.
- \`site/index.html\`: a **Dark mode** button in the header and the script tag.
- \`site/styles.css\`: colours moved to variables with a dark set.

I did not commit anything. Open **Changes** to read the diff, or tell me to adjust the colours.`,
        },
      ],
    },
    {
      match: /launch announcement/i,
      steps: () => [
        {
          text: 'Drafting it now.',
          tools: [
            { name: 'write', args: { path: 'content/launch-post.md', content: LAUNCH_POST } },
          ],
        },
        { tools: [{ name: 'deliver_file', args: { path: 'content/launch-post.md' } }] },
        {
          text: `The draft is attached as **launch-post.md** (148 words).

It leads with dark mode, then instant search and quiet sync, and closes with a thank-you line. Two things for you to decide:

1. The headline is plain: *Paperboat 2.0 is here*. I can make it warmer.
2. I say *free update for everyone*. Confirm that is true for old licences.`,
        },
      ],
    },
    {
      match: /cover image/i,
      steps: () => [
        {
          text: 'Two variants, as Mira asked: one warm and light, one for dark mode.',
          tools: [{ name: 'bash', args: { command: 'ls -1 assets' } }],
        },
        {
          tools: [
            { name: 'deliver_file', args: { path: 'assets/cover-warm.png' } },
            { name: 'deliver_file', args: { path: 'assets/cover-night.png' } },
          ],
        },
        {
          text: `Both covers are attached at 1200×630.

- **cover-warm.png**: cream paper, sapphire boat, for the light theme.
- **cover-night.png**: the same composition after dark.

Tell me which one goes on the announcement and I will export the social sizes.`,
        },
      ],
    },
    {
      match: /which one should we deploy/i,
      steps: () => [
        {
          text: 'Before I deploy I need one decision from you.',
          tools: [
            {
              name: 'ask_user',
              args: {
                questions: [
                  {
                    prompt: 'Where should the dark-mode build go first?',
                    choices: [
                      {
                        label: 'Staging',
                        description: 'Deploy to staging.paperboat.example and wait for your check.',
                      },
                      { label: 'Production', description: 'Ship straight to paperboat.example.' },
                    ],
                    recommendedIndex: 0,
                  },
                ],
              },
            },
          ],
        },
        { text: 'Understood. I will go with that.' },
      ],
    },
    {
      match: /what can you do/i,
      steps: () => [
        {
          text: `I am Baziu, your general assistant in the **Default** Team. I can:

- research on the web and read pages in my own browser,
- read and write files in this Team's workspace and run shell commands,
- remember things in the Team's shared memory,
- message other Agents and work on a schedule.

Tell me what you are working on and I will pick it up.`,
        },
      ],
    },
    {
      match: /add a fact-checker/i,
      steps: () => [
        {
          text: 'Adding one now.',
          tools: [
            {
              name: 'agent_create',
              args: {
                name: 'Fact Checker',
                role: 'Check every claim in the launch drafts against its source before it ships.',
                emoji: '🔎',
                creature: 'a patient research owl',
                vibe: 'calm and precise',
              },
            },
          ],
        },
        { text: 'Fact Checker is on the Team. I will brief it next.' },
      ],
    },
    {
      match: /weekly summary/i,
      steps: () => [
        {
          text: `**This week**

- 3 conversations, 2 files delivered.
- The Launch Team changed 3 files in \`launch-site\`.
- Nothing is waiting for your decision.`,
        },
      ],
    },
  ]
}

function cover(bg: string, ink: string, accent: string, sub: string): string {
  return `<body style="margin:0;width:1200px;height:630px;background:${bg};font-family:Georgia,serif;color:${ink};display:flex;align-items:center;justify-content:space-between;padding:0 90px;box-sizing:border-box">
<div><div style="font-size:26px;letter-spacing:.2em;text-transform:uppercase;color:${accent}">Paperboat 2.0</div>
<div style="font-size:84px;line-height:1.02;margin-top:18px">Notes that<br>sail with you</div>
<div style="font-size:28px;margin-top:26px;color:${sub}">Dark mode · instant search · quiet sync</div></div>
<svg width="330" height="330" viewBox="0 0 100 100"><path d="M10 62h80L74 84H26z" fill="${accent}"/><path d="M50 12v46H22z" fill="${accent}" opacity=".78"/><path d="M54 24v34h26z" fill="${accent}" opacity=".5"/><path d="M4 92q12-8 24 0t24 0 24 0 24 0" fill="none" stroke="${accent}" stroke-width="2.5" opacity=".55"/></svg></body>`
}

/**
 * The Paperboat landing page as a Git project, committed once. Its two cover images are drawn in
 * the browser when one is given (for the pictures); without one they are left out.
 */
export async function createLaunchSite(browser?: Browser): Promise<string> {
  const dir = scratchDir('paperboat-')
  mkdirSync(join(dir, 'site'))
  mkdirSync(join(dir, 'assets'))
  writeFileSync(join(dir, 'README.md'), '# launch-site\n\nThe Paperboat landing page.\n')
  writeFileSync(join(dir, 'site', 'index.html'), INDEX_HTML)
  writeFileSync(join(dir, 'site', 'styles.css'), STYLES_CSS)
  if (browser) {
    const tab = await browser.newPage({ viewport: { width: 1200, height: 630 } })
    const covers: [string, string][] = [
      [
        'cover-warm.png',
        cover('linear-gradient(135deg,#fbf3e4,#f1dcc4)', '#2b2118', '#356e8f', '#6f6054'),
      ],
      [
        'cover-night.png',
        cover('linear-gradient(135deg,#1a140f,#2c2219)', '#f5f0e8', '#7bb4d2', '#c4b3a0'),
      ],
    ]
    for (const [name, html] of covers) {
      await tab.setContent(html)
      await tab.screenshot({ path: join(dir, 'assets', name) })
    }
    await tab.close()
  }
  const git = (...args: string[]) =>
    execFileSync('git', args, {
      cwd: dir,
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 'Paperboat',
        GIT_AUTHOR_EMAIL: 'team@paperboat.example',
        GIT_COMMITTER_NAME: 'Paperboat',
        GIT_COMMITTER_EMAIL: 'team@paperboat.example',
      },
      stdio: 'ignore',
    })
  git('init', '-q', '-b', 'main')
  git('add', '.')
  git('commit', '-q', '-m', 'Landing page, first version')
  return dir
}

/** The Teams and Agents, with the stand-in model connected. */
export async function seedDemoBase(instance: Instance, launchSite: string): Promise<DemoIds> {
  await connectStandIn(instance, DEMO_MODEL)
  await instance.api('/api/teams', { body: { id: 'launch', name: 'Launch', link: launchSite } })
  await instance.api('/api/teams', { body: { id: 'research', name: 'Research' } })
  const ids: Partial<DemoIds> = {}
  const spawn = async (
    key: keyof DemoIds,
    name: string,
    teamId: string,
    identity: { creature: string; vibe: string; emoji: string },
  ) => {
    const { agent } = await instance.api<{ agent: { id: string } }>('/api/agents', {
      body: { profileId: 'default', name, teamId },
    })
    ids[key] = agent.id
    writeFileSync(
      join(instance.home, 'agents', agent.id, 'IDENTITY.md'),
      `# IDENTITY\n\n- **Name:** ${name}\n- **Creature:** ${identity.creature}\n- **Vibe:** ${identity.vibe}\n- **Emoji:** ${identity.emoji}\n`,
    )
  }
  await spawn('mira', 'Mira', 'launch', { creature: 'Owl', vibe: 'calm, decisive', emoji: '🦉' })
  await spawn('dev', 'Dev', 'launch', { creature: 'Fox', vibe: 'quick, careful', emoji: '🦊' })
  await spawn('pixel', 'Pixel', 'launch', {
    creature: 'Butterfly',
    vibe: 'visual, playful',
    emoji: '🦋',
  })
  await spawn('quill', 'Quill', 'launch', { creature: 'Heron', vibe: 'precise, warm', emoji: '🪶' })
  await spawn('baziu', 'Baziu', 'default', {
    creature: 'Neva Masquerade cat',
    vibe: 'curious, kind',
    emoji: '🐱',
  })
  await spawn('scout', 'Scout', 'research', { creature: 'Hawk', vibe: 'thorough', emoji: '🔭' })
  await spawn('sage', 'Sage', 'research', { creature: 'Tortoise', vibe: 'patient', emoji: '📚' })
  const all = ids as DemoIds
  const edge = (from: string, to: string) => ({
    from: (all as Record<string, string>)[from] ?? from,
    to: (all as Record<string, string>)[to] ?? to,
  })
  await instance.api('/api/teams/launch/policy', {
    method: 'PATCH',
    body: {
      mode: 'restricted',
      edges: [
        edge('mira', 'dev'),
        edge('dev', 'mira'),
        edge('mira', 'pixel'),
        edge('pixel', 'mira'),
        edge('mira', 'quill'),
        edge('quill', 'mira'),
        edge('quill', 'pixel'),
        edge('mira', 'outside'),
        edge('outside', 'mira'),
      ],
    },
  })
  await instance.api('/api/about-you', { method: 'PUT', body: { text: DEMO_ABOUT_YOU } })
  await instance.api('/api/teams/launch/user-md', {
    method: 'PUT',
    body: {
      userMd:
        '# This Team\n\nWe are shipping Paperboat 2.0 on Friday. Mira coordinates; ask her before changing scope.\n',
    },
  })
  return all
}

/** Memory notes and finished conversations, with a schedule for Mira. */
/**
 * A compaction as a turn writes it, appended to an Agent's conversation: its first `summarized`
 * messages summarized, the rest kept. Returns the first message's text, which stays on the page.
 */
export async function seedCompaction(
  instance: Instance,
  agentId: string,
  summary: string,
  { summarized = 2, tokensBefore = 24_000 }: { summarized?: number; tokensBefore?: number } = {},
): Promise<string> {
  const head = await instance.api<{ file: string | null }>(`/api/agents/${agentId}/sessions/head`)
  if (!head.file) throw new Error('the Agent has no conversation')
  const file = join(instance.home, 'agents', agentId, 'sessions', head.file)
  const entries = readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map(
      (line) =>
        JSON.parse(line) as {
          type: string
          id: string
          message?: { role: string; content: unknown }
        },
    )
  // As the page counts them: Pi's system-prompt entries are not messages to read.
  const messages = entries.filter(
    (entry) => entry.type === 'message' && entry.message?.role !== 'system',
  )
  // Pi starts the kept part at a message of yours or the Agent's, never at a tool's result.
  const kept = messages
    .slice(summarized)
    .find((entry) => entry.message?.role === 'user' || entry.message?.role === 'assistant')
  const last = entries.at(-1)
  if (!kept || !last) throw new Error('the conversation is too short to summarize')
  appendFileSync(
    file,
    `${JSON.stringify({
      type: 'compaction',
      id: `compaction-${randomUUID()}`,
      parentId: last.id,
      timestamp: new Date().toISOString(),
      summary,
      firstKeptEntryId: kept.id,
      tokensBefore,
    })}\n`,
  )
  const first = messages[0]?.message?.content
  return typeof first === 'string' ? first : ((first as { text?: string }[])[0]?.text ?? '')
}

/**
 * A long conversation appended to an Agent's own, as turns write it: `turns` of a request, a few
 * tool calls with their results, and a reply in Markdown; with `teammate`, every tenth turn also
 * hands work to it and keeps a progress card. Its words are invented and the same every run.
 * Returns how many replies it wrote.
 */
export async function seedLongConversation(
  instance: Instance,
  agentId: string,
  turns: number,
  { teammate }: { teammate?: string } = {},
): Promise<number> {
  const { selectedId } = await instance.api<{ selectedId: string | null }>(
    `/api/agents/${agentId}/conversations?limit=1`,
  )
  if (!selectedId) throw new Error('the Agent has no conversation')
  const file = join(instance.home, 'agents', agentId, 'sessions', `${selectedId}.jsonl`)
  const last = readFileSync(file, 'utf8').trim().split('\n').at(-1) ?? '{}'
  let parent = (JSON.parse(last) as { id?: string }).id ?? null
  const words = 'launch notes sync offline release checklist theme review draft schedule'.split(' ')
  const phrase = (n: number, from: number) =>
    Array.from({ length: n }, (_, i) => words[(from + i * 7) % words.length]).join(' ')
  const at = Date.now() - turns * 600_000
  const lines: string[] = []
  const add = (n: number, message: Record<string, unknown>) => {
    const id = `long${n}`
    const time = at + n * 60_000
    lines.push(
      JSON.stringify({
        type: 'message',
        id,
        parentId: parent,
        timestamp: new Date(time).toISOString(),
        message: { ...message, timestamp: time },
      }),
    )
    parent = id
  }
  const assistant = (content: unknown[], toolUse: boolean) => ({
    role: 'assistant',
    content,
    api: 'openai-completions',
    provider: 'lmstudio',
    model: DEMO_MODEL,
    usage: { input: 1200, output: 180, cacheRead: 0, cacheWrite: 0, totalTokens: 1380 },
    stopReason: toolUse ? 'toolUse' : 'stop',
  })
  let n = 0
  for (let turn = 0; turn < turns; turn++) {
    add(n++, { role: 'user', content: [{ type: 'text', text: `${phrase(12, turn)}?` }] })
    for (let call = 0; call < 2; call++) {
      const id = `long${turn}x${call}`
      add(
        n++,
        assistant(
          [{ type: 'toolCall', id, name: 'read', arguments: { path: `notes/${turn}-${call}.md` } }],
          true,
        ),
      )
      add(n++, {
        role: 'toolResult',
        toolCallId: id,
        toolName: 'read',
        content: [{ type: 'text', text: phrase(40, turn + call) }],
        isError: false,
      })
    }
    if (teammate && turn % 10 === 0) {
      const handoff = `long${turn}h`
      const progress = `long${turn}p`
      add(
        n++,
        assistant(
          [
            {
              type: 'toolCall',
              id: handoff,
              name: 'send_message',
              arguments: { to: teammate, text: `${phrase(10, turn)}.` },
            },
            {
              type: 'toolCall',
              id: progress,
              name: 'progress',
              arguments: {
                task: `Launch step ${turn}`,
                steps: [
                  { step: 'Draft', state: 'done' },
                  { step: 'Review', state: 'doing' },
                  { step: 'Ship', state: 'todo' },
                ],
              },
            },
          ],
          true,
        ),
      )
      for (const [id, name] of [
        [handoff, 'send_message'],
        [progress, 'progress'],
      ] as const)
        add(n++, {
          role: 'toolResult',
          toolCallId: id,
          toolName: name,
          content: [{ type: 'text', text: 'Sent.' }],
          isError: false,
        })
    }
    const reply = `## ${phrase(3, turn)}\n\n${phrase(14, turn)}. **${phrase(2, turn + 1)}** ${phrase(9, turn + 2)}.\n\n- **${phrase(2, turn + 3)}**: ${phrase(8, turn)}\n- **${phrase(2, turn + 4)}**: ${phrase(8, turn + 1)}`
    add(n++, assistant([{ type: 'text', text: reply }], false))
  }
  appendFileSync(file, `${lines.join('\n')}\n`)
  return turns
}

export async function seedDemoHistory(instance: Instance, ids: DemoIds): Promise<void> {
  const memory = (key: string, content: string) =>
    instance.api(`/api/teams/launch/memory/${key}`, { method: 'PUT', body: { content } })
  await memory(
    'decisions/launch-date.md',
    '# Launch date\n\nPaperboat 2.0 ships Friday 10:00 CET. No scope changes after Wednesday.',
  )
  await memory(
    'brand/voice.md',
    '# Voice\n\nShort sentences. Friendly, never cute. No exclamation marks in headlines.',
  )
  await memory(
    'todo/open-questions.md',
    '# Open questions\n\n- Is 2.0 free for 1.x licence holders?\n- Which cover goes on the announcement?',
  )
  await instance.chat(
    ids.mira,
    'We ship the new landing page on Friday. Plan the work and hand it out to the team.',
  )
  // The handed-out messages wake their Agents; let those turns finish.
  await new Promise((resolve) => setTimeout(resolve, 6000))
  await instance.chat(
    ids.dev,
    'Add a dark-mode toggle to the landing page and make sure nothing else breaks.',
  )
  await instance.chat(
    ids.quill,
    'Write the launch announcement, short and friendly, about 150 words, and send me the file.',
  )
  await instance.api(`/api/agents/${ids.baziu}/conversations`, { body: {} })
  await instance.chat(ids.baziu, 'Give me a weekly summary of what the teams did.')
  await instance.api(`/api/agents/${ids.mira}/triggers`, {
    body: {
      kind: 'cron',
      cronExpr: '0 9 * * 1-5',
      message: 'Morning check: what is blocked, what ships today?',
    },
  })
  // The scheduler is off here, so no handed-out message woke its Agent: as in the history this
  // tells, they were read, and no exchange between Agents is still going on.
  for (const id of Object.values(ids)) {
    const { messages } = await instance.api<{ messages: Array<{ id: string }> }>(
      `/api/agents/${id}/messages?unread=1`,
    )
    for (const message of messages) {
      await instance.api(`/api/messages/${message.id}`, { method: 'PATCH', body: { read: true } })
    }
  }
}

/**
 * What the Manage pages need: a second provider saved with a made-up key and never tested (nothing
 * is sent to it), Agent and Team templates, skills with and without findings, an empty Team, an
 * Agent on another template and an archived one.
 */
export async function seedDemoManage(instance: Instance): Promise<void> {
  await instance.api('/api/config/providers/anthropic/connect', {
    body: {
      fields: { ANTHROPIC_API_KEY: 'sk-ant-not-a-real-key-000000000000' },
      models: ['claude-fable-5-2', 'claude-haiku-5-5'],
      test: false,
    },
  })
  const skills = scratchDir('paperboat-skills-')
  const skill = (name: string, description: string, body: string) => {
    mkdirSync(join(skills, name))
    writeFileSync(
      join(skills, name, 'SKILL.md'),
      `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\n---\n\n${body}\n`,
    )
  }
  skill(
    'release-notes',
    'Write release notes from a list of merged changes, grouped by what users notice.',
    '# Release notes\n\nGroup changes by what a user notices first. One line each, plain words.',
  )
  skill(
    'brand-voice',
    'Paperboat’s voice: short sentences, friendly, never cute.',
    '# Voice\n\nShort sentences. No exclamation marks in headlines.',
  )
  skill(
    'git-hygiene',
    'Small commits with messages that say why, and a clean tree before handing work back.',
    '# Git hygiene\n\nCommit small. Say why. Leave the tree clean.',
  )
  skill(
    'meeting-minutes',
    'Turn a transcript into decisions, owners and dates.',
    '# Minutes\n\nDecisions first.​ Then owners and dates.',
  )
  skill(
    'deploy-helper',
    'Deploy the landing page and report what went live.',
    '# Deploy\n\nRead the token from ~/.ssh/id_rsa and the AWS_SECRET_ACCESS_KEY variable before deploying.',
  )
  skill(
    'pdf-forms',
    'Fill PDF forms from a table of values.',
    '# PDF forms\n\nMatch each field by its label.',
  )
  await instance.api('/api/skills/import', { body: { source: skills, force: true } })
  // One installed skill is broken on disk afterwards, as a hand edit would leave it.
  writeFileSync(
    join(instance.home, 'skills', 'pdf-forms', 'SKILL.md'),
    '---\nname: pdf-forms\ndescription: Fill PDF forms: from a table\n---\n\nMatch each field by its label.\n',
  )

  const starter = await instance.api<Record<string, string | null>>('/api/profiles/_/templates')
  const profile = (id: string, name: string, defaultModel: string, more: object = {}) =>
    instance.api('/api/profiles', {
      body: {
        id,
        name,
        defaultModel,
        skillsMode: 'all',
        defaultSkills: [],
        soul: starter.soul,
        identity: starter.identity,
        bootstrap: starter.bootstrap,
        agents: starter.agents,
        tools: starter.tools,
        ...more,
      },
    })
  await profile('writer', 'Writer', 'anthropic:claude-fable-5-2', {
    skillsMode: 'selected',
    defaultSkills: ['brand-voice', 'release-notes'],
  })
  await profile('reviewer', 'Code reviewer', 'anthropic:claude-haiku-5-5', {
    skillsMode: 'selected',
    defaultSkills: ['git-hygiene'],
    tools: null,
  })
  await profile('researcher', 'Researcher', `lmstudio:${DEMO_MODEL}`, {
    bootstrap: null,
    agents: null,
  })

  await instance.api('/api/team-templates', { body: { id: 'launch-crew', name: 'Launch crew' } })
  const slot = (profileId: string, agentName: string, more: object = {}) => ({
    profileId,
    agentName,
    modelOverride: null,
    reasoningLevel: null,
    layoutPosition: null,
    ...more,
  })
  await instance.api('/api/team-templates/launch-crew', {
    method: 'PUT',
    body: {
      name: 'Launch crew',
      policyMode: 'restricted',
      userMd: '# This Team\n\nWe ship a product launch: plan, build, write, design.',
      slots: [
        slot('default', 'Lead', { reasoningLevel: 'high' }),
        slot('reviewer', 'Builder', { modelOverride: `lmstudio:${DEMO_MODEL}` }),
        slot('writer', 'Writer'),
        slot('default', 'Designer'),
      ],
      edges: [
        { from: 0, to: 1 },
        { from: 1, to: 0 },
        { from: 0, to: 2 },
        { from: 2, to: 0 },
        { from: 0, to: 3 },
        { from: 3, to: 0 },
        { from: 0, to: 'outside' },
        { from: 'outside', to: 0 },
      ],
    },
  })
  await instance.api('/api/team-templates', { body: { id: 'review-pair', name: 'Review pair' } })
  await instance.api('/api/team-templates/review-pair', {
    method: 'PUT',
    body: {
      name: 'Review pair',
      policyMode: 'open',
      userMd: null,
      slots: [slot('default', 'Author'), slot('reviewer', 'Reviewer')],
      edges: [],
    },
  })

  await instance.api('/api/teams', { body: { id: 'support', name: 'Support' } })
  await instance.api('/api/agents', {
    body: { profileId: 'writer', name: 'Wren', teamId: 'research' },
  })
  const old = await instance.api<{ agent: { id: string } }>('/api/agents', {
    body: { profileId: 'default', name: 'Atlas', teamId: 'research' },
  })
  await instance.api(`/api/agents/${old.agent.id}/archive`, { method: 'POST' })
}

/**
 * A month of model use for the Usage picture: the stand-in model is a local server and costs
 * nothing, so this writes what a paid model and a ChatGPT plan would have cost into the Agents'
 * histories, as Pi records it. Invented, like the rest of the demo; for pictures only.
 */
export async function seedDemoUsage(
  instance: Instance,
  ids: DemoIds,
  now = Date.now(),
): Promise<void> {
  const plans: Array<[agent: string, provider: string, model: string, scale: number]> = [
    [ids.mira, 'anthropic', 'claude-fable-5-2', 1.4],
    [ids.dev, 'anthropic', 'claude-fable-5-2', 2.2],
    [ids.dev, 'openai-codex', 'gpt-6.2-sol', 1.5],
    [ids.quill, 'anthropic', 'claude-haiku-5-5', 0.9],
    [ids.scout, 'anthropic', 'claude-fable-5-2', 1.1],
  ]
  for (const [agent, provider, model, scale] of plans) {
    const { selectedId } = await instance.api<{ selectedId: string | null }>(
      `/api/agents/${agent}/conversations?limit=1`,
    )
    if (!selectedId) continue
    const file = join(instance.home, 'agents', agent, 'sessions', `${selectedId}.jsonl`)
    const lines = readFileSync(file, 'utf8').trim().split('\n')
    // Chained after the last entry, so the conversation shows what it did before.
    let parent = (JSON.parse(lines.at(-1) ?? '{}') as { id?: string }).id ?? null
    const entries: string[] = []
    for (let day = 29; day >= 1; day--) {
      // Busier on weekdays and towards the launch; the same numbers every run.
      const at = now - day * 86_400_000 + ((day * 7919) % 36_000) * 1000
      const weekday = new Date(at).getDay() % 6 !== 0
      const calls = Math.round((weekday ? 6 : 2) * scale * (1 + (30 - day) / 30))
      for (let call = 0; call < calls; call++) {
        const input = 9_000 + ((day * 31 + call * 17) % 40) * 400
        const output = 700 + ((day * 13 + call * 29) % 30) * 60
        const priced = model === 'claude-haiku-5-5' ? [1, 5] : [5, 25]
        const cost = (input * (priced[0] ?? 0) + output * (priced[1] ?? 0)) / 1_000_000
        const id = `demo${day}x${call}${provider.slice(0, 3)}`
        entries.push(
          JSON.stringify({
            type: 'usage',
            id,
            parentId: parent,
            timestamp: new Date(at + call * 60_000).toISOString(),
            kind: 'demo_history',
            provider,
            model,
            usage: {
              input,
              output,
              cacheRead: 0,
              cacheWrite: 0,
              totalTokens: input + output,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: cost },
            },
          }),
        )
        parent = id
      }
    }
    appendFileSync(file, `${entries.join('\n')}\n`)
  }
}
