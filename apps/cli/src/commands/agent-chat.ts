import { basename } from 'node:path'
import { stdin, stdout } from 'node:process'
import { createInterface, type Interface } from 'node:readline/promises'
import {
  type Attachment,
  type BashApprovalMode,
  type ChatFrame,
  type ChatRequest,
  type CommandApproval,
  type CommandApprovalDecisionRequest,
  fallbackLine,
  type ModelStep,
  picturesUnreadLine,
  type ResolvedAgent,
  type SessionEvent,
  type TellRequest,
} from '@bazilion/api-types'
import { defineCommand } from 'citty'
import { approvalLines } from '../approval-lines.ts'
import { type BazilionClient, createClient } from '../client.ts'
import { agentArg, apiPath, loadAttachments, printJson, terminalSafe } from '../command-helpers.ts'
import { exitCodeForError, printError } from '../errors.ts'
import { promptForQuestion, type QuestionPrompt } from '../question-prompt.ts'
import { saveNewFile } from '../save-file.ts'
import { modelLine } from './activity.ts'

export interface PrintState {
  inDeltaStream: boolean
  /** Per running tool call: the complete lines of its live output already printed. */
  progress: Map<string, string>
  /**
   * What the model is at is on the terminal's last line (BAZ-164): the next thing printed is
   * written over it.
   */
  status?: boolean
}

/**
 * The complete lines of a cumulative live-output tail that were not printed yet. The tail may have
 * slid forward since the last update (the daemon starts a cut tail on a line boundary), so what was
 * printed is matched against its start at each line boundary.
 */
export function unprintedProgress(
  printed: string,
  output: string,
): { complete: string; fresh: string } {
  const complete = output.slice(0, output.lastIndexOf('\n') + 1)
  for (let start = 0; start < printed.length; ) {
    const rest = printed.slice(start)
    if (complete.startsWith(rest)) return { complete, fresh: complete.slice(rest.length) }
    start = printed.indexOf('\n', start) + 1
    if (start === 0) break
  }
  return { complete, fresh: complete }
}

/** `always`: allow, and keep a rule for the beginning the approval suggests. */
type CommandApprovalDecision = CommandApprovalDecisionRequest['decision'] | 'always'

export interface CommandApprovalPrompt {
  question(prompt: string): Promise<string>
  write(line: string): void
}

/** Only a real terminal can answer while the chat response stream remains open. */
export function bashApprovalModeForTty(
  inputIsTty: boolean | undefined,
  outputIsTty: boolean | undefined,
): BashApprovalMode {
  return inputIsTty && outputIsTty ? 'interactive' : 'auto_deny'
}

/** Every CLI chat request states whether the caller can answer shell approvals. */
export function buildChatRequest(
  message: string,
  attachments: Attachment[] | undefined,
  bashApprovalMode: BashApprovalMode,
): ChatRequest {
  return {
    message,
    bashApprovalMode,
    ...(attachments && attachments.length > 0 ? { attachments } : {}),
  }
}

/** Render one pending command; every answer except y/yes denies it. */
export async function promptForCommandApproval(
  approval: CommandApproval,
  prompt: CommandApprovalPrompt,
): Promise<CommandApprovalDecision> {
  // An MCP tool that sends or changes something outside asks the same way as a risky command.
  const tool = approval.tool
  prompt.write(tool ? '  [tool approval required]' : '  [shell command approval required]')
  for (const line of approvalLines(approval)) prompt.write(`  ${line}`)
  // A single simple command can be allowed for good, for the beginning it suggests; an MCP tool,
  // so that it asks no more.
  const always = approval.mcpTool
    ? approval.mcpTool.name
    : tool
      ? undefined
      : approval.suggestedRule
  if (approval.mcpTool)
    prompt.write(
      `  a: always allow ${terminalSafe(approval.mcpTool.name)}: it stops asking first, for every Agent`,
    )
  else if (always)
    prompt.write(`  a: always allow this Agent commands that start with: ${terminalSafe(always)}`)
  try {
    const answer = (
      await prompt.question(
        // Moving to the operator's Chrome lasts for the conversation (BAZ-102).
        approval.risks.some((risk) => risk.code === 'your-browser')
          ? '  Allow it for this conversation? [y/N] '
          : tool
            ? always
              ? '  Allow this call once? [y/N/a] '
              : '  Allow this call once? [y/N] '
            : always
              ? '  Allow this command once? [y/N/a] '
              : '  Allow this command once? [y/N] ',
      )
    )
      .trim()
      .toLowerCase()
    if (always && (answer === 'a' || answer === 'always')) return 'always'
    return answer === 'y' || answer === 'yes' ? 'allow' : 'deny'
  } catch {
    prompt.write('  [approval input unavailable; denying]')
    return 'deny'
  }
}

/** Post one decision for a pending approval; without a prompt it is denied at once. */
export async function respondToCommandApproval(
  client: { post(path: string, body?: unknown): Promise<unknown> },
  approval: CommandApproval,
  prompt?: CommandApprovalPrompt,
): Promise<CommandApprovalDecision> {
  const decision = prompt ? await promptForCommandApproval(approval, prompt) : 'deny'
  try {
    await client.post(
      apiPath('shell-approvals', approval.id),
      decision === 'always'
        ? {
            decision: 'allow',
            remember: approval.mcpTool ? { tool: true } : { prefix: approval.suggestedRule ?? '' },
          }
        : { decision },
    )
  } catch (error) {
    // Decided meanwhile in the web UI or Telegram, or timed out: the turn goes on, and its next
    // frame says how the command was decided.
    if ((error as { status?: number }).status !== 404) throw error
    console.log(`  [this ${approval.tool ? 'call' : 'command'} was already decided elsewhere]`)
  }
  return decision
}

const APPROVAL_OUTCOMES: Partial<Record<CommandApproval['status'], string>> = {
  allowed: 'allowed',
  denied: 'denied',
  auto_denied: 'auto-denied: non-interactive turn',
  expired: 'approval expired',
  cancelled: 'approval cancelled',
}

/** How a decided approval is printed: `shell command denied`, `tool call allowed`. */
function approvalOutcome(approval: CommandApproval): string | undefined {
  const outcome = APPROVAL_OUTCOMES[approval.status]
  return outcome && `${approval.tool ? 'tool call' : 'shell command'} ${outcome}`
}

/** Take the line that says what the model is at off the terminal. */
function clearStatus(state: PrintState): void {
  if (!state.status) return
  process.stdout.write('\r\x1b[2K')
  state.status = false
}

function closeDeltaLine(state: PrintState): void {
  clearStatus(state)
  if (!state.inDeltaStream) return
  process.stdout.write('\n')
  state.inDeltaStream = false
}

/**
 * Say what the model is at on a line the next output is written over: on a terminal only, since
 * what is piped or kept in a file is what the turn did, not what it was at meanwhile. The words
 * of a reply say for themselves that it is being written.
 */
function printStatus(step: ModelStep, state: PrintState): void {
  if (!process.stdout.isTTY || step.at === 'writing') return
  closeDeltaLine(state)
  // One line, whatever the terminal's width: a line that wraps is not written over whole.
  const room = Math.max(1, (process.stdout.columns ?? 80) - 5)
  const line = terminalSafe(modelLine(step), true)
  process.stdout.write(`  … ${line.length > room ? `${line.slice(0, room - 1)}…` : line}`)
  state.status = true
}

/** Print one chat event. Tool output is shown terminal-safe: it may carry escape sequences. */
export function printEvent(e: SessionEvent, state: PrintState): void {
  switch (e.type) {
    case 'model':
      printStatus(e.step, state)
      break
    case 'assistant_delta':
      clearStatus(state)
      process.stdout.write(e.delta)
      state.inDeltaStream = true
      break
    case 'assistant_message':
      // Streamed deltas already printed the text.
      if (state.inDeltaStream) closeDeltaLine(state)
      else {
        clearStatus(state)
        console.log(e.text)
      }
      break
    case 'tool_call':
      closeDeltaLine(state)
      console.log(`  [tool: ${e.name} ${e.arguments}]`)
      break
    case 'tool_progress': {
      closeDeltaLine(state)
      const { complete, fresh } = unprintedProgress(state.progress.get(e.id) ?? '', e.output)
      state.progress.set(e.id, complete)
      for (const line of fresh.split('\n').slice(0, -1)) {
        console.log(`  | ${terminalSafe(line, true)}`)
      }
      break
    }
    case 'tool_result':
      clearStatus(state)
      state.progress.delete(e.id)
      console.log(`  [result: ${terminalSafe(e.result.split('\n')[0]?.slice(0, 100) ?? '', true)}]`)
      break
    case 'tool_error':
      clearStatus(state)
      state.progress.delete(e.id)
      console.log(`  [tool error: ${e.name} — ${terminalSafe(e.error, true)}]`)
      break
    case 'error':
      closeDeltaLine(state)
      console.log(`  [error: ${e.error}]`)
      break
    case 'fallback':
      closeDeltaLine(state)
      console.log(`  [fallback: ${terminalSafe(fallbackLine(e.failure, e.to), true)}]`)
      break
    case 'pictures_unread':
      closeDeltaLine(state)
      console.log(`  [${terminalSafe(picturesUnreadLine(e.model), true)}]`)
      break
    case 'compaction':
      closeDeltaLine(state)
      console.log(
        e.state === 'running'
          ? '  [summarizing older messages to make room…]'
          : e.state === 'done'
            ? '  [older messages summarized]'
            : `  [could not summarize older messages: ${terminalSafe(e.error ?? '', true)}]`,
      )
      break
  }
}

/** Save a file the Agent delivered into the current directory, never over an existing file. */
async function saveDeliveredFile(
  client: BazilionClient,
  file: { name: string; mimeType: string; result: { resultId: string } },
): Promise<void> {
  const out = basename(file.name).replace(/[^\w.-]/g, '_') || 'file'
  try {
    const body = await client.file(apiPath('results', file.result.resultId, 'download'))
    await saveNewFile(out, body)
    console.log(`  [file received: saved to ./${out} (${file.mimeType})]`)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    console.log(
      `  [file not written: ./${out} already exists; saved as result ${file.result.resultId} (bazilion result download)]`,
    )
  }
}

interface TurnPrompts {
  approval?: CommandApprovalPrompt
  question?: QuestionPrompt
}

function terminalPrompts(rl: Interface): TurnPrompts {
  const write = (line: string) => console.log(line)
  return {
    approval: { question: (text) => rl.question(text), write },
    question: { question: (text, signal) => rl.question(text, { signal }), write },
  }
}

/** Run one turn and print it as it streams, answering approvals and questions on the way. */
async function streamTurn(
  client: BazilionClient,
  agentId: string,
  request: ChatRequest,
  prompts: TurnPrompts = {},
): Promise<void> {
  const state: PrintState = { inDeltaStream: false, progress: new Map() }
  const answeredApprovals = new Set<string>()
  const askedQuestions = new Set<string>()
  // Only a turn started with a question prompt is offered ask_user.
  const body: ChatRequest = prompts.question ? { ...request, questionMode: 'tty' } : request
  for await (const frame of client.stream<ChatFrame>(
    'POST',
    apiPath('agents', agentId, 'chat'),
    body,
  )) {
    if (frame.kind === 'fatal') {
      closeDeltaLine(state)
      throw new Error(frame.error)
    }
    if (frame.kind !== 'event') continue
    const event = frame.event
    if (event.type === 'command_approval') {
      closeDeltaLine(state)
      const approval = event.approval
      if (approval.status !== 'pending') {
        const outcome = approvalOutcome(approval)
        if (outcome) console.log(`  [${outcome}]`)
      } else if (!answeredApprovals.has(approval.id)) {
        answeredApprovals.add(approval.id)
        await respondToCommandApproval(client, approval, prompts.approval)
      }
    } else if (event.type === 'agent_question') {
      closeDeltaLine(state)
      const item = event.question
      if (!prompts.question || item.agentId !== agentId || askedQuestions.has(item.id)) continue
      askedQuestions.add(item.id)
      const answer = await promptForQuestion(item, prompts.question, async () =>
        (await client.questions(agentId).list()).questions.some((open) => open.id === item.id),
      )
      if (!answer) continue
      await client
        .questions(agentId)
        .answer(item.id, answer)
        .catch((error: unknown) => {
          console.error(
            `Answer not accepted: ${error instanceof Error ? error.message : String(error)}`,
          )
        })
    } else if (event.type === 'file') {
      closeDeltaLine(state)
      await saveDeliveredFile(client, event)
    } else if (event.type === 'user_message') {
      // The turn's own message is the one just typed; one told to it meanwhile came from elsewhere.
      if (event.told) printTold(event, state)
    } else if (event.type !== 'told') {
      printEvent(event, state)
      // A turn that failed or was cancelled exits non-zero, so a script can tell it apart.
      if (event.type === 'error') process.exitCode = 1
    }
  }
}

/** A message the working Agent was told, once it has it. */
function printTold(
  event: Extract<SessionEvent, { type: 'user_message' }>,
  state: PrintState,
): void {
  closeDeltaLine(state)
  const text = event.message?.content ?? event.text
  console.log(`  [told: ${terminalSafe(text, true)}]`)
}

export const tellCommand = defineCommand({
  meta: {
    name: 'tell',
    description:
      'Tell a working Agent something now: it reads it after its current step. Without a running turn the message waits as a follow-up',
  },
  args: {
    id: agentArg,
    message: { type: 'string', description: 'What to tell it' },
    image: { type: 'string', description: 'Attach an image (repeatable)' },
    file: { type: 'string', description: 'Attach a file (repeatable)' },
    conversation: {
      type: 'string',
      description: 'The conversation whose turn is told; the selected one without it',
    },
    json: { type: 'boolean', description: 'Print the answer as JSON' },
  },
  async run({ args, rawArgs }) {
    const body: TellRequest = {
      message: args.message ?? '',
      attachments: loadAttachments(rawArgs),
      ...(args.conversation ? { conversationId: args.conversation } : {}),
    }
    const answer = await createClient().tell(args.id, body)
    if (args.json) return printJson(answer)
    console.log(
      answer.told
        ? 'told: the Agent reads it after its current step'
        : `no turn took it: queued as follow-up ${answer.queued.id}`,
    )
  },
})

export const watchCommand = defineCommand({
  meta: {
    name: 'watch',
    description: "Follow the Agent's running turn as it goes on, to its end",
  },
  args: {
    id: agentArg,
    conversation: {
      type: 'string',
      description: 'The conversation whose turn to follow; the selected one without it',
    },
  },
  async run({ args }) {
    const client = createClient()
    const resolved = await client.get<ResolvedAgent>(apiPath('agents', args.id))
    const frames = await client.turn(
      resolved.agent.id,
      args.conversation ? { conversationId: args.conversation } : {},
    )
    if (!frames) {
      console.log(`${resolved.agent.name} is not working in this conversation`)
      return
    }
    const state: PrintState = { inDeltaStream: false, progress: new Map() }
    /** What a reader that only watches is shown of an event. */
    const print = (event: SessionEvent): void => {
      if (event.type === 'user_message') {
        if (event.told) printTold(event, state)
        else {
          closeDeltaLine(state)
          console.log(`> ${terminalSafe(event.message?.content ?? event.text, true)}`)
        }
      } else if (event.type === 'told') {
        closeDeltaLine(state)
        console.log(
          `  [told, waiting for the current step: ${terminalSafe(event.message.content, true)}]`,
        )
      } else if (event.type === 'command_approval') {
        closeDeltaLine(state)
        const approval = event.approval
        if (approval.status === 'pending') {
          for (const line of approvalLines(approval)) console.log(`  ${line}`)
          console.log(`  [waiting for you: bazilion approval allow|deny ${approval.id}]`)
        } else {
          const outcome = approvalOutcome(approval)
          if (outcome) console.log(`  [${outcome}]`)
        }
      } else if (event.type === 'agent_question') {
        closeDeltaLine(state)
        console.log(`  [asks you: bazilion question list ${resolved.agent.id}]`)
      } else if (event.type === 'file') {
        closeDeltaLine(state)
        console.log(
          `  [file delivered: ${terminalSafe(event.name, true)} (bazilion result download ${event.result.resultId})]`,
        )
      } else printEvent(event, state)
    }
    for await (const frame of frames) {
      if (frame.kind === 'joined') {
        console.log(
          `${resolved.agent.name} has been working since ${new Date(frame.turn.startedAt).toLocaleTimeString()}`,
        )
        for (const event of frame.live) print(event)
      } else if (frame.kind === 'fatal') {
        closeDeltaLine(state)
        throw new Error(frame.error)
      } else if (frame.kind === 'event') print(frame.event)
    }
    closeDeltaLine(state)
  },
})

export const chatCommand = defineCommand({
  meta: {
    name: 'chat',
    description: 'Send one message to an agent, or one per line of piped input',
  },
  args: {
    id: agentArg,
    message: { type: 'string', description: 'Send a single message and exit (one-shot mode)' },
    image: {
      type: 'string',
      description:
        'Attach an image file (png/jpg/gif/webp; repeat the flag for more). One-shot mode.',
    },
    file: {
      type: 'string',
      description:
        'Attach any file — the agent gets a path reference (repeat the flag for more). One-shot mode.',
    },
  },
  async run({ args, rawArgs }) {
    const client = createClient()
    const resolved = await client.get<ResolvedAgent>(apiPath('agents', args.id))
    const mode = bashApprovalModeForTty(stdin.isTTY, stdout.isTTY)
    const attachments = loadAttachments(rawArgs)

    if (args.message || attachments.length > 0) {
      // A terminal answers shell approvals and questions while the turn streams.
      const rl = mode === 'interactive' ? createInterface({ input: stdin, output: stdout }) : null
      try {
        await streamTurn(
          client,
          resolved.agent.id,
          buildChatRequest(args.message ?? '', attachments, mode),
          rl ? terminalPrompts(rl) : {},
        )
      } finally {
        rl?.close()
      }
      return
    }

    // Without --message, each line of piped input is one turn; nobody can answer an approval.
    if (mode === 'interactive') {
      throw new Error(
        'pass --message "..." to send one message; for a conversation, use the web UI',
      )
    }
    console.log(`chatting with ${resolved.agent.name} (${resolved.model})`)
    console.log('(type /exit to quit; input is piped, commands run with auto_deny)')
    const rl = createInterface({ input: stdin, output: stdout })
    let inputEnded = false
    rl.once('close', () => {
      inputEnded = true
    })
    try {
      rl.setPrompt('> ')
      rl.prompt()
      for await (const line of rl) {
        const message = line.trim()
        if (message === '/exit' || message === '/quit') break
        if (message) {
          try {
            await streamTurn(client, resolved.agent.id, buildChatRequest(message, undefined, mode))
          } catch (err) {
            printError(err)
            // The other lines are still sent; the exit status says that one failed.
            process.exitCode = exitCodeForError(err)
          }
        }
        // Piped input usually ends during the first turn; its remaining lines are still read.
        if (!inputEnded) rl.prompt()
      }
    } finally {
      rl.close()
    }
  },
})
