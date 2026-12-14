import {
  AGENT_HOME_FILES,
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
  printText,
  rawFlag,
  textFlags,
} from '../command-helpers.ts'
import { UsageError } from '../errors.ts'

// An Agent's SOUL.md and IDENTITY.md, which it reads on every turn and keeps up to date itself, as
// the web UI shows them under the Agent's Soul and identity.

const fileNameArg = {
  type: 'positional',
  required: false,
  default: 'SOUL.md',
  description: `${AGENT_HOME_FILES.join(' or ')} (default SOUL.md)`,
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
  meta: { name: 'show', description: "Print an Agent's SOUL.md or IDENTITY.md" },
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
      "Replace an Agent's SOUL.md or IDENTITY.md (from --file, --from-stdin, or inline text)",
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
  meta: { name: 'edit', description: "Open an Agent's SOUL.md or IDENTITY.md in $EDITOR" },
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
    description: "An Agent's own SOUL.md and IDENTITY.md, which it reads on every turn",
  },
  subCommands: { show: showCmd, set: setCmd, edit: editCmd },
})
