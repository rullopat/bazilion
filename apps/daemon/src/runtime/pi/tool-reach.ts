// Tool search and Code Mode in a turn (BAZ-100): Pi's own `tool_search` and `codemode` tools,
// added as inline extensions (code of Pi's package, nothing discovered from disk).
//
// - Tools marked `deferred` are registered but not declared, and codemode scripts can call them at
//   any time. MCP tools wait for `tool_search`, which loads the ones the Agent looks for; most
//   browser tools wait for the conversation's first browser call, which brings them all (BAZ-144).
// - Pi's `tools` list is an allowlist that also picks the declared tools. Deferred MCP tools stay
//   out of it: an `mcp__` name in it would make Pi filter every other MCP tool away. Any other
//   deferred tool has to be let in by a pattern: by its own name it would be declared.
// - A tool loaded either way stays loaded for the rest of the conversation: each turn is a new
//   session, so the loads its branch records are applied again.
// - Calls a script makes go through Pi's tool pipeline; the files and pictures they save are
//   added to the script's own result, so the conversation shows them like any other step's.

import { closeSync, constants, openSync, rmSync, writeSync } from 'node:fs'
import { join } from 'node:path'
import type { ResultReference } from '@bazilion/api-types'
import type { AgentMessage } from '@earendil-works/pi-agent-core'
import {
  type AgentSession,
  createCodemodeExtension,
  createToolSearchExtension,
  type ExtensionFactory,
  getDocsPath,
  type SessionEntry,
  type ToolDefinition,
} from '@earendil-works/pi-coding-agent'
import { tildePath } from '../../core/home-path.ts'
import { noFollowFlag, readRegularFileNoFollow } from '../safe-files.ts'
import { BROWSER_TOOL_PREFIX, isBrowserTool } from '../tools/browser.ts'
import { redactDeep, redactExactValues } from '../worker/runtime.ts'

export const CODEMODE = 'codemode'
export const TOOL_SEARCH = 'tool_search'

/**
 * Pi's `tool_search`, looking among the connections' tools alone. The browser's wait too, but come
 * with the first browser call (`browserToolsOnUse`): found by a search, they would take the places
 * of the tools it is for, since "page", "text" and "file" are in most of their descriptions.
 */
function connectionSearch(): ExtensionFactory {
  return (pi) =>
    createToolSearchExtension()(
      Object.create(pi, {
        getAllTools: { value: () => pi.getAllTools().filter((tool) => !isBrowserTool(tool.name)) },
      }),
    )
}

/** Pi's reference for scripts, in its package: the last line of `codemode`'s description. */
const SCRIPT_REFERENCE = join(getDocsPath(), 'codemode.md')

/**
 * Pi's `codemode`, with the path of its reference told as the Agent's other folders are
 * (`home-path.ts`), and without that line in Docker, where none of the Agent's tools reach it.
 * Scripts get no `models` (Pi's classifiers and image models): Bazilion has its own image tools,
 * and its credentials are only the turn's chat model.
 */
function scripts(docker: boolean): ExtensionFactory {
  const told = (description: string) =>
    docker
      ? description
          .split('\n')
          .filter((line) => !line.includes(SCRIPT_REFERENCE))
          .join('\n')
      : description.replaceAll(SCRIPT_REFERENCE, tildePath(SCRIPT_REFERENCE))
  return (pi) =>
    createCodemodeExtension({ mode: 'on', models: false })(
      Object.create(pi, {
        registerTool: {
          value: (tool: ToolDefinition) =>
            pi.registerTool({ ...tool, description: told(tool.description) }),
        },
      }),
    )
}

/** The two extensions, for a turn whose commands run in Docker or on this computer. */
export function toolReachExtensions(docker: boolean): ExtensionFactory[] {
  return [scripts(docker), connectionSearch()]
}

/**
 * Credentials taken out of what a script's calls return, and of the record of those calls that
 * Pi keeps with the script's result (`nestedCalls`: their arguments and errors). Pi runs a
 * script's calls with its own hooks, not the agent's `afterToolCall` that `redactToolResults`
 * wraps, so this is an extension: its hooks run for them too, and before a message is saved.
 * `values` is read at each call, so a token refreshed mid-turn counts.
 */
export function redactNestedCalls(values: readonly string[]): ExtensionFactory {
  return (pi) => {
    pi.on('tool_result', (event) => {
      if (!(event as { parentToolCallId?: string }).parentToolCallId || values.length === 0)
        return undefined
      // Content replaced without its structured form drops it, and the script would get text
      // where the tool's declaration promised an object (bash's `exit_code`, an MCP tool's fields).
      const structured = event.structuredContent
      return {
        content: event.content.map((part) =>
          part.type === 'text' ? { ...part, text: redactExactValues(part.text, values) } : part,
        ),
        details: redactDeep(event.details, values),
        ...(structured === undefined ? {} : { structuredContent: redactDeep(structured, values) }),
      }
    })
    pi.on('message_end', (event) => {
      const message = event.message as { role?: string; nestedCalls?: unknown }
      if (message.role !== 'toolResult' || !message.nestedCalls || values.length === 0)
        return undefined
      return {
        message: {
          ...event.message,
          nestedCalls: redactDeep(message.nestedCalls, values),
        } as AgentMessage,
      }
    })
  }
}

/**
 * Pi writes the whole text of a script's long output to a file in the system's temporary folder
 * (`details.fullOutputPath`) before any hook sees the result: the turn's credentials are taken
 * out of it here, once the script has returned. The text is a script's output, which Pi held in
 * memory, so reading it back costs little. A file that cannot be rewritten is removed. (A
 * command's output never needs this: bash's output is redacted as it arrives, `tooling.ts`.)
 */
export function redactScriptOutputFile(details: unknown, values: readonly string[]): void {
  const path = (details as { fullOutputPath?: unknown } | undefined)?.fullOutputPath
  if (typeof path !== 'string' || values.length === 0) return
  try {
    const text = readRegularFileNoFollow(path)
    const redacted = redactExactValues(text, values)
    if (redacted === text) return
    const fd = openSync(path, constants.O_WRONLY | constants.O_TRUNC | noFollowFlag())
    try {
      writeSync(fd, redacted)
    } finally {
      closeSync(fd)
    }
  } catch {
    rmSync(path, { force: true })
  }
}

type ReachedTool = Pick<ToolDefinition, 'name' | 'exposure'>

const isDeferred = (tool: ReachedTool) => tool.exposure === 'deferred'

/** Whether a turn with these tools has some to search for: the browser's come without a search. */
export function hasToolsToFind(tools: readonly ReachedTool[]): boolean {
  return tools.some((tool) => isDeferred(tool) && !isBrowserTool(tool.name))
}

/**
 * The entries for Pi's `tools` list: every tool declared from the start by its name, the waiting
 * browser tools by a pattern, which registers them and declares none, and the two tools.
 */
export function reachToolNames(
  hostToolNames: readonly string[],
  tools: readonly ReachedTool[],
): string[] {
  const declared = tools.filter((tool) => !isDeferred(tool)).map((tool) => tool.name)
  const waiting = tools.some((tool) => isDeferred(tool) && isBrowserTool(tool.name))
    ? [`${BROWSER_TOOL_PREFIX}*`]
    : []
  const search = hasToolsToFind(tools) ? [TOOL_SEARCH] : []
  return [...hostToolNames, ...declared, ...waiting, CODEMODE, ...search]
}

interface ToolResultLike {
  role?: string
  toolName?: string
  isError?: boolean
  details?: { loaded?: unknown }
  nestedCalls?: unknown
}

/** Whether a message answers a browser call, or a script that made one, however it went. */
function answersBrowserCall(message: ToolResultLike): boolean {
  if (message.role !== 'toolResult') return false
  if (isBrowserTool(message.toolName ?? '')) return true
  const calls = (message.nestedCalls as { calls?: unknown } | undefined)?.calls
  return (
    Array.isArray(calls) &&
    calls.some((call: { name?: unknown } | null) => isBrowserTool(String(call?.name ?? '')))
  )
}

/**
 * The first browser call of a conversation, a script's included, declares the browser tools that
 * waited, from the model's next request on. Also when the call failed (a page that did not finish
 * loading is read, waited for or left with them) or was refused because its tool still waited.
 * They are added after the tools declared so far, which a provider that keeps the start of a
 * request needs to find unchanged.
 */
export function browserToolsOnUse(): ExtensionFactory {
  return (pi) => {
    pi.on('message_end', (event) => {
      if (!answersBrowserCall(event.message as ToolResultLike)) return undefined
      const active = pi.getActiveTools()
      const waiting = pi
        .getAllTools()
        .map((tool) => tool.name)
        .filter((name) => isBrowserTool(name) && !active.includes(name))
      if (waiting.length > 0) pi.setActiveTools([...active, ...waiting])
      return undefined
    })
  }
}

/**
 * The tools of `tools` this branch has loaded, in the order it did: what `tool_search` found, and
 * every browser tool that waited once the browser was used.
 */
export function loadedOnBranch(
  branch: readonly SessionEntry[],
  tools: readonly ReachedTool[],
): string[] {
  const known = new Set(tools.map((tool) => tool.name))
  const waiting = tools
    .filter((tool) => isDeferred(tool) && isBrowserTool(tool.name))
    .map((tool) => tool.name)
  const loaded = new Set<string>()
  for (const entry of branch) {
    if (entry.type !== 'message') continue
    const message = entry.message as ToolResultLike
    if (message.role !== 'toolResult') continue
    if (answersBrowserCall(message)) for (const name of waiting) loaded.add(name)
    if (message.toolName !== TOOL_SEARCH || message.isError) continue
    const names = message.details?.loaded
    if (!Array.isArray(names)) continue
    for (const name of names) if (typeof name === 'string' && known.has(name)) loaded.add(name)
  }
  return [...loaded]
}

/** Declare again what earlier turns loaded; names no longer offered are skipped. */
export function restoreLoadedTools(session: AgentSession): void {
  const loaded = loadedOnBranch(session.sessionManager.getBranch(), session.getAllTools())
  const active = session.getActiveToolNames()
  const missing = loaded.filter((name) => !active.includes(name))
  if (missing.length > 0) session.setActiveToolsByName([...active, ...missing])
}

function resultReferences(details: unknown): ResultReference[] {
  const refs = (details as { results?: unknown } | null | undefined)?.results
  if (!Array.isArray(refs)) return []
  return refs.filter(
    (ref): ref is ResultReference =>
      typeof (ref as { resultId?: unknown } | null)?.resultId === 'string',
  )
}

/**
 * Files and pictures saved by the calls a script made, added to the script's result details, so
 * the conversation shows them (and they stay in the transcript) as for any other step. Call after
 * any other `afterToolCall` wrapper is installed.
 */
export function surfaceNestedResults(session: AgentSession): () => void {
  const byParent = new Map<string, ResultReference[]>()
  const unsubscribe = session.subscribe((event) => {
    if (event.type !== 'tool_execution_end') return
    const parent = (event as { parentToolCallId?: string }).parentToolCallId
    if (!parent || event.isError) return
    const refs = resultReferences((event.result as { details?: unknown } | undefined)?.details)
    if (refs.length > 0) byParent.set(parent, [...(byParent.get(parent) ?? []), ...refs])
  })
  const before = session.agent.afterToolCall
  session.agent.afterToolCall = async (context, signal) => {
    const after = before ? await before(context, signal) : undefined
    const id = context.toolCall.id
    const nested = byParent.get(id)
    if (!nested) return after
    byParent.delete(id)
    const details = (after && 'details' in after ? after.details : context.result.details) ?? {}
    const own = resultReferences(details)
    const seen = new Set(own.map((ref) => ref.resultId))
    const added = nested.filter((ref) => !seen.has(ref.resultId) && seen.add(ref.resultId))
    return {
      ...(after ?? {}),
      details: { ...(details as object), results: [...own, ...added] },
    }
  }
  return unsubscribe
}

/**
 * What the model is told about `codemode` and `tool_search` before a turn adds the tools it can
 * call, for the context report: the extensions' own definitions, read without a session. The
 * tools a script can call are listed in a prompt section that `codemode` writes as a turn starts
 * (`before_agent_start`); with no turn, its handler is not kept.
 */
export function reachToolDescriptions(
  withSearch: boolean,
  docker: boolean,
): Pick<ToolDefinition, 'name' | 'description' | 'parameters'>[] {
  const registered: Pick<ToolDefinition, 'name' | 'description' | 'parameters'>[] = []
  const pi = {
    registerTool: (tool: ToolDefinition) => registered.push(tool),
    getSettings: () => ({}),
    getAllTools: () => [],
    appendEntry: () => {},
    on: () => {},
  }
  for (const factory of toolReachExtensions(docker)) (factory as (api: unknown) => void)(pi)
  return registered.filter(
    (tool) => tool.name === CODEMODE || (withSearch && tool.name === TOOL_SEARCH),
  )
}
