// Bazilion system-prompt builder: the whole of what an Agent is told before a
// conversation, from its first word (persona, skills, workspace, memory guidance).
// Pi's own prompt, a coding assistant's, is not used; Pi adds only the project's
// instructions, the model's name, the folder and what codemode scripts can call.
// Pure filesystem read — no LLM, no DB.

import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import type { ResolvedAgent } from '@bazilion/api-types'
import { tildePath } from '../../core/home-path.ts'
import { filledIdentity } from '../../core/profile/identity.ts'
import { parseSkillContent } from '../../core/skills/parse.ts'
import { readRegularFileNoFollow, resolveRealDirectory } from '../safe-files.ts'
import type { BashSandboxMode } from '../shell/security.ts'
import type { AgentContact } from '../worker/ipc-protocol.ts'
import { browserGuideSection } from './browser-guide.ts'

const SANDBOX_SKILLS_DIR = '/skills'

export interface PromptSkill {
  name: string
  description: string
  body: string
  hostDir: string
  sandboxDir: string
}

export interface BuildSystemPromptOptions {
  skills?: readonly PromptSkill[]
  /** The turn has `skill_write`: the Agent is told when to write a skill of its own. */
  canWriteSkills?: boolean
  sandboxMode?: BashSandboxMode
  /**
   * Include the browser section. Supplied only
   * when the ordinary browser tools are actually admitted — the SAME host
   * presence that registers the `browser_*` tools, so guidance and
   * capability never drift apart.
   * `'attached'` when the tools drive the user's own browser (in this conversation).
   */
  browserGuide?: boolean | 'attached'
  /** The turn has `browser_use`: the browser conversations start with (BAZ-102). */
  browserDefault?: 'own' | 'yours'
  /** Web research guidance, when the turn has web_search. */
  searchGuide?: boolean
  /**
   * MCP connections whose tools wait to be found (BAZ-100): their group name (`mcp__github`), the
   * operator's name for them, and how many tools each has.
   */
  connections?: readonly { group: string; name: string; tools: number }[]
  /** Whom the Agent can message: its teammates, and Agents of other Teams it may reach. */
  contacts?: readonly AgentContact[]
  /** The turn offers `agent_create`. */
  canCreateAgents?: boolean
  /**
   * The operator started the turn (a chat, a follow-up, Telegram). Otherwise (a schedule, a
   * teammate's message) a first-run ritual waits: there is nobody to answer its questions.
   */
  withOperator?: boolean
  /** The turn's replies go to the Agent's Telegram topic too (it has one, and the bot runs). */
  telegram?: boolean
  /** The Agent's secrets, by name and the hosts web_fetch may send each to. */
  secrets?: readonly { name: string; hosts: readonly string[] }[]
}

/** Teammates listed by name in the prompt; past this, the rest are counted. */
const MAX_LISTED_TEAMMATES = 40
const MAX_LISTED_OUTSIDE = 20

/**
 * What the system prompt carries for one attached skill: its name, its description, where it runs
 * from and the body of its SKILL.md (not the frontmatter). The context report counts the same.
 */
export function skillBlock(skill: PromptSkill, sandboxMode: BashSandboxMode | undefined): string {
  const runtimeDir = sandboxMode === 'docker' ? skill.sandboxDir : tildePath(skill.hostDir)
  return [
    `## ${skill.name}`,
    '',
    skill.description,
    '',
    `Runtime directory: \`${runtimeDir}\`. Resolve any relative scripts or assets mentioned by this skill from that directory.`,
    '',
    skill.body,
  ]
    .filter((line, index, lines) => line !== '' || lines[index - 1] !== '')
    .join('\n')
    .trimEnd()
}

/** One block of the system prompt, kept apart so it can be measured. */
export interface PromptSection {
  id:
    | 'opening'
    | 'agent-instructions'
    | 'first-run'
    | 'agent-home'
    | 'telegram'
    | 'skills'
    | 'search-guide'
    | 'connections'
    | 'browser-guide'
    | 'tools'
    | 'team'
    | 'user'
    | 'secrets'
    | 'memory'
    | 'time'
  text: string
}

export interface HomeDocuments {
  'SOUL.md': string | null
  'ROLE.md': string | null
  'IDENTITY.md': string | null
  'BOOTSTRAP.md': string | null
}

/** What every turn is told first: what an Agent is, and that its own files say who it is. */
const OPENING =
  "You are an Agent in Bazilion, a program on the user's own computer where Agents work in Teams. You talk with the user and do what they ask with the tools you have; what you write down stays for later conversations. Who you are and how you work is said below: be that in everything you do."

/**
 * How to reply, and which of the tools every turn has is for what, where their descriptions do not
 * say it: what Pi's own prompt told every Agent, but for its style, which is SOUL.md's to set.
 */
const REPLIES_AND_TOOLS = [
  '# Replies and tools',
  '',
  '- Be concise, unless SOUL.md sets another style. Name a file by its path when you speak of it.',
  '- Read a file with `read`, not with `cat` or `sed`. Change it with `edit`, all the changes to one file in one call; `write` is for new files and complete rewrites.',
  '- Use a `codemode` script to make independent tool calls together (Promise.allSettled), to chain them or to filter a large output, instead of many separate calls.',
]

/** Where the folders an Agent is told from `~` (`core/home-path.ts`) have to be written whole. */
const TILDE_PATHS =
  "- `~` at the start of a path is the human's home folder. Your file tools and commands read it, but nothing does inside quotes, in a script's own code or in a tool of a connection: write the whole path there (`echo ~` gives it)."

/**
 * When an Agent writes a skill of its own (BAZ-104): whether a task will come back is seldom said,
 * so it is assumed unless the task is plainly a one-off; what was worked out includes the calls the
 * Agent made in its head, not only the commands it ran; and it is written before the final reply,
 * the moment the Agent decides.
 */
const WRITING_SKILLS =
  'A skill is a procedure you keep: with `skill_write` you write down how to do something, and from your next turn its text is here. Most work you do for the human comes back (a monthly invoice, a weekly report, the notes of a regular meeting, a deploy), so take it that a task will unless it is plainly a one-off. Write a skill without being asked, before your final reply, when you finish such a task and had to work something out to do it: where things are and how they are laid out, which commands work, what counts and what does not, the rules you were given and the calls you made. Write one too when the human asks you to remember how to do something, or asks for the same kind of task again. When the human corrects how you did a task you have a skill for, or a step turns out wrong or missing, rewrite the skill. Not for a one-off question or task, not for facts (`memory_write`) and not for rules about how you work (ROLE.md). The human sees the skills you write.'

const USER_MD_RULES =
  'Record STABLE facts (preferences, role, working hours, how they like to be addressed), and CORRECT stale ones when the human tells you something different from what is recorded. For project knowledge use `memory_write` instead; for personal notes about yourself use `home_write` on IDENTITY.md. **Do NOT send peer messages announcing these changes — every Agent sees the new text in its system prompt on its next turn automatically.**'

/**
 * What the Agent is told about the human: About you, which every Team reads (USER.md to the
 * Agent), and its Team's own notes; the notes alone in a Team that does not read About you.
 */
function aboutTheUser(agent: ResolvedAgent): string {
  const notes = agent.team.userMd.trim()
  if (agent.aboutYou === null) {
    const how =
      'call `user_md_get` (returns the text and an etag), merge your change into the full text, then call `user_md_write` with the merged text and the etag'
    return notes
      ? `# About the User\n\nThis Team's notes about the human you're working with. Both you and the human curate them. To update: ${how}. ${USER_MD_RULES}\n\n${notes}`
      : `# About the User\n\nThis Team's notes about the human are empty. As you learn about them, fill the notes in: ${how} (always get first — you need the etag). ${USER_MD_RULES}`
  }
  const shared = agent.aboutYou.trim()
  return [
    '# About the User',
    '',
    'What is written down about the human you work with is in two parts, both below. You and the human both curate them.',
    '',
    '- **USER.md** is shared: the Agents of every Team read it. It holds what is true of the human everywhere: who they are, how they like to be addressed, their time zone and working hours, preferences that hold in all their work.',
    "- **This Team's notes** hold what is true here only: their role in this Team, what the Team is for, preferences that apply to this work. Do not repeat there what USER.md already says.",
    '',
    `To update a part: call \`user_md_get\` with its \`part\` ("shared" or "team"; it returns the text and an etag), merge your change into the full text, then call \`user_md_write\` with the same \`part\`, the merged text and the etag. ${USER_MD_RULES}`,
    '',
    '## USER.md (shared by every Team)',
    '',
    shared || '(empty: fill it in as you learn about the human)',
    '',
    "## This Team's notes",
    '',
    notes || '(empty)',
  ].join('\n')
}

/** Load only direct, installed skill directories attached to this agent. */
export function loadPromptSkills(
  skillsDir: string,
  attachedNames: readonly string[],
): PromptSkill[] {
  if (!existsSync(skillsDir) || attachedNames.length === 0) return []
  const attached = new Set(attachedNames)
  const discovered = readdirSync(skillsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && attached.has(entry.name))
    .sort((a, b) => a.name.localeCompare(b.name))

  const loaded: PromptSkill[] = []
  for (const entry of discovered) {
    const hostDir = join(skillsDir, entry.name)
    try {
      const parsed = parseSkillContent(readRegularFileNoFollow(join(hostDir, 'SKILL.md')))
      const safeLabel = entry.name.replace(/[^A-Za-z0-9._-]/g, '_') || 'skill'
      loaded.push({
        name: entry.name,
        description: parsed.frontmatter.description,
        body: parsed.body.trim(),
        hostDir,
        sandboxDir: `${SANDBOX_SKILLS_DIR}/${loaded.length}-${safeLabel}`,
      })
    } catch {
      // The attachment surface already reports missing/parse-broken skills.
      // Keep turn creation resilient and name the unavailable attachment below.
    }
  }
  return loaded
}

// What the Agent does and the rules it works by (ROLE.md), who it is (SOUL.md), then its name and
// look (IDENTITY.md). The role comes first, where it was while SOUL.md held it.
//
// BOOTSTRAP.md is intentionally NOT in this generic-context list — it gets
// its own dedicated "First-Run Ritual" section below with explicit
// anti-checklist framing, so models treat it as multi-turn Q&A guidance
// rather than a one-shot script to execute. The system prompt regenerates
// per turn, so the section auto-vanishes when `bootstrap_done` removes the
// file (vs. wrapping the user message, which would persist in pi's session
// JSONL forever and replay on every future turn).
const CONTEXT_FILE_ORDER = ['ROLE.md', 'SOUL.md', 'IDENTITY.md'] as const

/**
 * The Agent's home files as the prompt gives them, without following fixed-name links; null for
 * one it leaves out. IDENTITY.md is given whole while the first-run ritual is there, since the
 * Agent fills it in from what it says; after that, without what nobody filled in.
 */
export function loadHomeDocuments(agentDir: string): HomeDocuments {
  const root = resolveRealDirectory(agentDir)
  const read = (file: keyof HomeDocuments): string | null => {
    try {
      return readRegularFileNoFollow(join(root, file))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw new Error(`private Agent home is unsafe at ${file}`)
    }
  }
  const said = (file: keyof HomeDocuments) => read(file)?.trimEnd() || null
  const bootstrap = said('BOOTSTRAP.md')
  const identity = said('IDENTITY.md')
  return {
    'SOUL.md': said('SOUL.md'),
    'ROLE.md': said('ROLE.md'),
    'IDENTITY.md': bootstrap || !identity ? identity : filledIdentity(identity),
    'BOOTSTRAP.md': bootstrap,
  }
}

export function buildSystemPrompt(
  agent: ResolvedAgent,
  options: BuildSystemPromptOptions = {},
): string {
  return buildSystemPromptSections(agent, options)
    .map((section) => section.text)
    .join('\n\n---\n\n')
}

export function buildSystemPromptSections(
  agent: ResolvedAgent,
  options: BuildSystemPromptOptions = {},
): PromptSection[] {
  const parts: PromptSection[] = [{ id: 'opening', text: OPENING }]
  const homeDocuments = loadHomeDocuments(agent.agent.dir)

  const contextBlocks: string[] = []
  for (const file of CONTEXT_FILE_ORDER) {
    const content = homeDocuments[file]
    if (!content) continue
    contextBlocks.push(`## ${file}\n\n${content}`)
  }
  if (contextBlocks.length > 0) {
    parts.push({
      id: 'agent-instructions',
      text: `# Agent instructions\n\n${contextBlocks.join('\n\n')}`,
    })
  }

  // First-Run Ritual block — only emitted while BOOTSTRAP.md exists on disk.
  // The wording deliberately frames it as "multi-turn Q&A" not "checklist"
  // and lists hard rules at the top so tool-eager models still notice them
  // even if they skim the body.
  const bootstrap = homeDocuments['BOOTSTRAP.md']
  if (bootstrap && options.withOperator === false) {
    parts.push({
      id: 'first-run',
      text: [
        '# First-Run Ritual',
        '',
        'You have not had your first conversation with the human yet; it waits until they talk to you. This turn was not started by them (a teammate wrote to you, or a schedule fired), so nobody is here to answer its questions: do not greet the human or ask who you are. Do the work this turn asks for, with what you know.',
      ].join('\n'),
    })
  } else if (bootstrap) {
    parts.push({
      id: 'first-run',
      text: [
        '# First-Run Ritual',
        '',
        'This is your first session. The document below is **conversational guidance**, not a checklist to execute in one shot. It describes a multi-turn Q&A you should have with the human, one question per turn.',
        '',
        '## Hard rules',
        '- Your first reply is ONLY a greeting + ONE question. No tool calls. Wait for the human to answer.',
        '- Each subsequent turn: at most one new question. Wait between turns.',
        '- Only after the ritual is complete (you have enough to write IDENTITY.md): call `home_write` once, then `bootstrap_done`.',
        ...(agent.team.userMd.trim() || agent.aboutYou?.trim()
          ? [
              '- What is written under About the User already says some things about the human: do not ask what it answers.',
            ]
          : []),
        '',
        '## BOOTSTRAP.md',
        '',
        bootstrap,
      ].join('\n'),
    })
  }

  parts.push({
    id: 'agent-home',
    text: [
      '# Agent Home',
      '',
      `Your private home holds who you are: SOUL.md (your personality, voice and boundaries), ROLE.md (what you do and the rules you keep about how you work${homeDocuments['ROLE.md'] ? '' : '; empty so far'}) and IDENTITY.md (your name and look, a line each: Name, Creature, Vibe, Emoji, and Avatar as an http(s) or data: address${homeDocuments['IDENTITY.md'] ? '' : '; nothing is filled in yet'})${bootstrap ? ', plus BOOTSTRAP.md when you are still in your first-run ritual' : ''}. Other Agents cannot change it. The Agents you can message read your ROLE.md and IDENTITY.md as your card, to know what to ask you; nobody else reads SOUL.md.`,
      '',
      '- To change who you are (name, vibe, personality) or what you do: use `home_write`.',
      '- When the human gives you a rule about how you work that should hold from now on ("always…", "never…", "from now on…"), add it to ROLE.md under `## How you work` with `home_edit` (start that section if it is missing). Change or remove it when they take it back. A preference every Agent should follow belongs under About the User instead (`user_md_write`).',
      '- To inspect exact wording of your own files: use `home_read` or `home_list`.',
      '- To remember facts the user told you or things you learned: use `memory_write` — NOT `home_write`.',
      ...(options.canWriteSkills
        ? [
            '- To keep the steps of a task that can come back, so that next time you follow them instead of working them out again: use `skill_write` (see Skills below).',
          ]
        : []),
      '- To produce work output (code, docs, artefacts): use the workspace tools currently exposed to you — those operate on your team workspace, not your private home.',
    ].join('\n'),
  })

  parts.push({ id: 'time', text: timeSection() })

  if (options.telegram) {
    parts.push({
      id: 'telegram',
      text: [
        '# Telegram',
        '',
        "Your replies also go to your topic in the human's Telegram group, often read on a phone. Keep them short and match the length of what you were asked. Say a thing in one message rather than several in a row. Markdown is converted for Telegram: headings become bold lines and tables fixed-width blocks, so short paragraphs and lists read best.",
      ].join('\n'),
    })
  }

  if (agent.skills.length > 0) {
    const loaded = options.skills ?? []
    const loadedNames = new Set(loaded.map((skill) => skill.name))
    const unavailable = agent.skills.filter((name) => !loadedNames.has(name))
    const skillBlocks = loaded.map((skill) => skillBlock(skill, options.sandboxMode))
    const unavailableNote =
      unavailable.length > 0
        ? `Attached but unavailable or invalid: ${unavailable.join(', ')}.`
        : ''
    parts.push({
      id: 'skills',
      text: [
        '# Available Skills',
        '',
        'Use these attached skill instructions when they are relevant to the task.',
        ...(options.canWriteSkills ? ['', WRITING_SKILLS] : []),
        '',
        ...skillBlocks,
        ...(unavailableNote ? ['', unavailableNote] : []),
      ].join('\n'),
    })
  } else if (options.canWriteSkills) {
    parts.push({ id: 'skills', text: `# Skills\n\nYou have no skills yet. ${WRITING_SKILLS}` })
  }

  if (options.searchGuide) {
    parts.push({
      id: 'search-guide',
      text: '# Web research\n\nUse web_search to find sources and web_fetch to read them. Cite the URLs you actually read.',
    })
  }

  if (options.connections && options.connections.length > 0) {
    parts.push({ id: 'connections', text: connectionsSection(options.connections) })
  }

  // The browser's rules — only when the browser tools are admitted (T10).
  if (options.browserGuide) {
    parts.push({
      id: 'browser-guide',
      text: browserGuideSection(
        options.browserGuide === 'attached',
        options.browserDefault ? { byDefault: options.browserDefault } : undefined,
      ),
    })
  }

  parts.push({
    id: 'tools',
    text: [...REPLIES_AND_TOOLS, ...(options.sandboxMode === 'docker' ? [] : [TILDE_PATHS])].join(
      '\n',
    ),
  })

  const teamLines = [
    '# Team',
    '',
    `- ${agent.team.id} (${agent.team.name}): ${options.sandboxMode === 'docker' ? '/workspace' : tildePath(agent.team.path)}`,
    '',
    'Your team is where work product lives — code, docs, artefacts, shared scratch. It may be shared with other agents in the same team. Use the workspace tools currently exposed to work there. Never use workspace tools to edit your identity/soul/behaviour files — those live in your private home and are reached via `home_write` / `home_read`.',
    '',
    'An `AGENTS.md` file in the workspace holds repository instructions that govern its own directory and everything below it. The ones from the workspace root down to your working directory are already in your project instructions; read any other `AGENTS.md` on the path to files you edit.',
  ]
  teamLines.push('', ...teammateLines(agent, options))
  parts.push({ id: 'team', text: teamLines.join('\n') })

  parts.push({ id: 'user', text: aboutTheUser(agent) })

  const secrets = options.secrets ?? []
  if (secrets.length > 0) {
    parts.push({
      id: 'secrets',
      text: [
        '# Secrets',
        '',
        'The user gave you these secrets. You never see their values: your commands have each as an environment variable of its name, and web_fetch fills in a header written {{secret:NAME}} for the hosts listed. Never print one or send it anywhere else.',
        '',
        ...secrets.map(
          (secret) =>
            `- ${secret.name}${secret.hosts.length > 0 ? `: web_fetch for ${secret.hosts.join(', ')}` : ': commands only'}`,
        ),
      ].join('\n'),
    })
  }

  parts.push({
    id: 'memory',
    text: '# Memory\n\nYou share a persistent memory backend with every other agent in this team. Use `memory_write` to remember things across sessions, and `memory_search` / `memory_read` / `memory_list` to recall them. This memory is for project knowledge — codebase notes, decisions, things the user told you about the work. For personal notes about yourself (preferences, persona quirks), use `home_write` on IDENTITY.md instead. Always check memory at the start of a session: another agent in the team may have already learned something useful. **Do NOT send peer messages announcing memory writes — every agent has access to the same store via `memory_search` and will find your note when they need it.**\n\nWhen a conversation grows long, its older messages are replaced by a summary. They stay saved, and so does what was said in your other conversations: when you need a detail that is no longer before you, find it instead of guessing or asking again. `memory_search` lists the messages that answer a question, from every conversation of yours (only you are shown them, not the rest of the team), and `recall` searches them by their words and reads them in full.',
  })

  return parts
}

/**
 * How the Agent knows the date and time: from the note each message starts with
 * (runtime/pi/message-notes.ts). The prompt names the zone, never the time: a provider caches the
 * start of a request, and the prompt is part of it (issue #178).
 */
function timeSection(): string {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
  return [
    '# Time',
    '',
    `Each message you get starts with when it was sent, on this computer's clock (${zone}): [Sent weekday YYYY-MM-DD HH:MM]. The latest one tells you the date and about the time now; count "today", "tomorrow" or "in two hours" from it. A note after a message's text says what waited for you when it came, such as messages in your inbox. Do not start your replies with a time.`,
  ].join('\n')
}

/** What an Agent is told about the Agents Team Policy lets it only answer. */
const ANSWERS_ONLY =
  "A message to one of them is delivered only as the reply to a message it sent you that asked for one (`reply_to` with that message's id), and once for each such message: do not write to them first, and do not spend the reply on an acknowledgement when a result was asked for. What you need from one, ask in your answer; what cannot wait for its next message, tell the human:"

/** What an Agent is told about the Agents that can only answer it, marked in its lists. */
const ONLY_ANSWERS_YOU =
  'One marked "can only answer you" writes to you only in reply, one message for each message you send it: say in your message all you want back, and write to it again to hear more.'

/** Who the Agent can message, by name and id, so it never needs the operator to look them up. */
function teammateLines(agent: ResolvedAgent, options: BuildSystemPromptOptions): string[] {
  const contacts = options.contacts ?? []
  // Names are shown on one line whatever they hold: one made before names were checked cannot
  // start a line of these instructions.
  const line = (text: string) => text.replace(/[\p{Cc}\p{Cf}\u2028\u2029\s]+/gu, ' ').trim()
  const entry = (contact: AgentContact, team: boolean) =>
    `- ${line(contact.name)}${contact.calledName ? ` (calls itself ${line(contact.calledName)})` : ''}: id ${contact.id}${team ? '' : `, Team ${line(contact.teamName)}`} (template ${line(contact.template)})${contact.onlyAnswers ? ' (can only answer you)' : ''}`
  const listed = (list: readonly AgentContact[], max: number, team: boolean) => [
    ...list.slice(0, max).map((contact) => entry(contact, team)),
    ...(list.length > max ? [`- and ${list.length - max} more`] : []),
  ]
  const teammates = contacts.filter((contact) => contact.teamId === agent.team.id)
  const reachable = teammates.filter((contact) => contact.canMessage && !contact.answersOnly)
  const answered = teammates.filter((contact) => contact.canMessage && contact.answersOnly)
  const unreachable = teammates.filter((contact) => !contact.canMessage)
  const others = contacts.filter((contact) => contact.teamId !== agent.team.id)
  const outside = others.filter((contact) => !contact.answersOnly)
  const answeredOutside = others.filter((contact) => contact.answersOnly)
  const create = options.canCreateAgents
    ? ' When the human asks you to add teammates, create them with `agent_create`.'
    : ''
  const lines = ['## Your teammates', '']
  if (teammates.length === 0) {
    lines.push(`You are the only Agent in this Team so far.${create}`)
  } else {
    lines.push(
      `Message an Agent with \`send_message\`: put its id (or its exact name) in \`to\`. \`agent_card\` tells you what one does before you ask it for something. These are current; do not ask the human for ids.${create}`,
    )
    if (reachable.length > 0) lines.push('', ...listed(reachable, MAX_LISTED_TEAMMATES, true))
    if (reachable.some((contact) => contact.onlyAnswers)) lines.push('', ONLY_ANSWERS_YOU)
    if (answered.length > 0) {
      lines.push(
        '',
        `These teammates you can only answer. ${ANSWERS_ONLY}`,
        ...listed(answered, MAX_LISTED_TEAMMATES, true),
      )
    }
    if (unreachable.length > 0) {
      lines.push(
        '',
        "In this restricted Team you have no connection to these teammates, so you cannot message them; the human can connect you in the Team's Connections view:",
        ...listed(unreachable, MAX_LISTED_TEAMMATES, true),
      )
    }
  }
  if (outside.length > 0) {
    lines.push(
      '',
      `Team Policy also lets you message these Agents of other Teams${teammates.length === 0 ? ' (`agent_card` tells you what one does)' : ''}:`,
      ...listed(outside, MAX_LISTED_OUTSIDE, false),
    )
    // Said once: under the teammates when one of them is marked, else here.
    if (
      outside.some((contact) => contact.onlyAnswers) &&
      !reachable.some((contact) => contact.onlyAnswers)
    ) {
      lines.push('', ONLY_ANSWERS_YOU)
    }
  }
  if (answeredOutside.length > 0) {
    lines.push(
      '',
      `These Agents of other Teams you can only answer. ${ANSWERS_ONLY}`,
      ...listed(answeredOutside, MAX_LISTED_OUTSIDE, false),
    )
  }
  return lines
}

/** The MCP connections whose tools are found with `tool_search` or called from a script. */
function connectionsSection(
  connections: readonly { group: string; name: string; tools: number }[],
): string {
  return [
    '# Connections',
    '',
    "These connections' tools are not loaded yet. Load the ones a task needs with `tool_search` (they stay loaded for this conversation), or call them from a `codemode` script, where they are `tools.<name>` and `searchTools()` finds them.",
    '',
    ...connections.map(
      (connection) =>
        `- ${connection.name} (\`${connection.group}\`): ${connection.tools} tool${connection.tools === 1 ? '' : 's'}`,
    ),
  ].join('\n')
}
