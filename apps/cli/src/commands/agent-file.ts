import {
  AGENT_HOME_FILES,
  type AgentCardResponse,
  type AgentHomeFile,
  type FileContentResponse,
  type PutAgentHomeFileRequest,
} from '@bazilion/api-types'
import { defineCommand } from 'citty'
import { createClient } from '../client.ts'
import {
  agentArg,
  apiPath,
  editInEditor,
  givenText,
  jsonFlag,
  printJson,
  printText,
  rawFlag,
  terminalSafe,
  textFlags,
} from '../command-helpers.ts'
import { UsageError } from '../errors.ts'

// An Agent's SOUL.md, ROLE.md and IDENTITY.md, which it reads on every turn and keeps up to date
// itself, as the web UI shows them under the Agent's Soul and identity.

const fileNameArg = {
  type: 'positional',
  required: false,
  default: 'SOUL.md',
  description: `${AGENT_HOME_FILES.join(', ')} (default SOUL.md)`,
} as const

function homeFile(name: string): AgentHomeFile {
  if (!(AGENT_HOME_FILES as readonly string[]).includes(name)) {
    throw new UsageError(
      `no such file of an Agent: ${name}. Its files: ${AGENT_HOME_FILES.join(', ')}`,
    )
  }
  return name as AgentHomeFile
}

const showCmd = defineCommand({
  meta: { name: 'show', description: "Print an Agent's SOUL.md, ROLE.md or IDENTITY.md" },
  args: { id: agentArg, name: fileNameArg, raw: rawFlag },
  async run({ args }) {
    const file = homeFile(args.name)
    const { content } = await createClient().get<FileContentResponse>(
      apiPath('agents', args.id, 'home', file),
    )
    printText(content, args.raw)
  },
})

const setCmd = defineCommand({
  meta: {
    name: 'set',
    description:
      "Replace an Agent's SOUL.md, ROLE.md or IDENTITY.md (from --file, --from-stdin, or inline text)",
  },
  args: {
    id: agentArg,
    name: { ...fileNameArg, required: true, default: undefined },
    ...textFlags,
  },
  async run({ args }) {
    const file = homeFile(args.name)
    const body: PutAgentHomeFileRequest = { content: await givenText(args) }
    await createClient().put(apiPath('agents', args.id, 'home', file), body)
    console.log(`saved ${file}; the Agent reads it from its next turn`)
  },
})

const editCmd = defineCommand({
  meta: { name: 'edit', description: "Open an Agent's SOUL.md, ROLE.md or IDENTITY.md in $EDITOR" },
  args: { id: agentArg, name: fileNameArg },
  async run({ args }) {
    const file = homeFile(args.name)
    const client = createClient()
    const path = apiPath('agents', args.id, 'home', file)
    const { content } = await client.get<FileContentResponse>(path)
    const updated = await editInEditor(content, file)
    if (updated === content) {
      console.log('(no changes)')
      return
    }
    // Refused when the Agent wrote to the file while the editor was open: nothing of it is lost.
    const body: PutAgentHomeFileRequest = { content: updated, expected: content }
    await client.put(path, body)
    console.log(`saved ${file}; the Agent reads it from its next turn`)
  },
})

export const agentFileCommand = defineCommand({
  meta: {
    name: 'file',
    description: "An Agent's own SOUL.md, ROLE.md and IDENTITY.md, which it reads on every turn",
  },
  subCommands: { show: showCmd, set: setCmd, edit: editCmd },
})

/** What other Agents read of an Agent before asking it for something (its `agent_card`). */
export const agentCardCommand = defineCommand({
  meta: {
    name: 'card',
    description:
      'What other Agents read of an Agent: its name and look, and its ROLE.md (the role alone for Agents of other Teams)',
  },
  args: { id: agentArg, json: jsonFlag },
  async run({ args }) {
    const card = await createClient().get<AgentCardResponse>(apiPath('agents', args.id, 'card'))
    if (args.json) {
      printJson(card)
      return
    }
    const { name, creature, vibe, emoji } = card.identity
    const lines = [`${card.name} (${card.agentId}), Team ${card.teamName}`]
    if (name && name !== card.name) lines.push(`Calls itself: ${name}`)
    if (creature) lines.push(`Creature: ${creature}`)
    if (vibe) lines.push(`Vibe: ${vibe}`)
    if (emoji) lines.push(`Emoji: ${emoji}`)
    lines.push('', 'Its teammates read:', '', card.role || '(ROLE.md is empty)')
    lines.push('', 'Agents of other Teams read:', '', card.roleForOtherTeams || '(nothing)')
    console.log(terminalSafe(lines.join('\n')))
  },
})
