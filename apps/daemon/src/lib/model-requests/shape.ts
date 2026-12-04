// A request body taken apart (BAZ-120): its tools, system prompt, messages and settings, for every
// API Pi speaks. Each provider's client takes another shape (pi-ai's `dist/api/*.js`):
//
// - `anthropic-messages`: `tools`, `system` (a string or text blocks), `messages`.
// - `openai-completions`, `mistral-conversations`: `tools`, and `messages` that start with the
//   system prompt (role `system` or `developer`).
// - `openai-responses`, `azure-openai-responses`, `openai-codex-responses`: `tools`,
//   `instructions`, and `input` that starts with the system prompt (role `developer` or `system`).
// - `google-generative-ai`, `google-vertex`: `contents`, and in `config` the `systemInstruction`
//   and the `tools`, whose `functionDeclarations` are the tools themselves.
// - `bedrock-converse-stream`: `system` blocks, `messages`, and `toolConfig.tools`.
// - `pi-messages`: Pi's own context: `context.messages`, the first a system message whose
//   `toolsAdded` are the tools.
//
// Any other API is read by the names these use. What is none of the three is a setting.

import type { RequestPart } from '@bazilion/api-types'

export interface RequestItemAt {
  part: RequestPart
  label: string
  /** Where its value is in the body. */
  path: string[]
  value: unknown
  /** What makes it the same item in another request: a tool by its name, a message by its place. */
  key: string
  /** A cache marker on its own (Bedrock's `cachePoint` block): sent, but not part of the prompt. */
  marker: boolean
}

type Body = Record<string, unknown>

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined
}

/** A value that only marks where a provider's cache ends. */
function isCacheMarker(value: unknown): boolean {
  return isRecord(value) && Object.keys(value).length > 0 && Object.keys(value).every(isMarkerKey)
}

function isMarkerKey(key: string): boolean {
  return key === 'cachePoint'
}

/** Items in the order they are told: one part's items are numbered from 1 when there are several. */
class Items {
  readonly all: RequestItemAt[] = []
  readonly claimed = new Set<string>()

  add(part: RequestPart, path: string[], value: unknown, label: string, key: string): void {
    this.all.push({ part, label, path, value, key, marker: isCacheMarker(value) })
    this.claimed.add(path.join('/'))
  }

  /** Tools, each by its name. */
  tools(entries: Array<{ path: string[]; value: unknown }>): void {
    for (const [index, { path, value }] of entries.entries()) {
      const name = toolName(value)
      this.add(
        'tools',
        path,
        value,
        name ?? markerLabel(value) ?? `tool ${index + 1}`,
        `tool:${name ?? index}`,
      )
    }
  }

  /** System blocks: "System prompt", or numbered when there are several. */
  system(entries: Array<{ path: string[]; value: unknown }>, label = 'System prompt'): void {
    entries.forEach((entry, index) => {
      const numbered = entries.length > 1 ? `${label} · ${index + 1}` : label
      this.add(
        'system',
        entry.path,
        entry.value,
        markerLabel(entry.value) ?? numbered,
        `system:${label}:${index}`,
      )
    })
  }

  messages(entries: Array<{ path: string[]; value: unknown }>): void {
    entries.forEach((entry, index) => {
      const role = isRecord(entry.value)
        ? (text(entry.value.role) ?? text(entry.value.type) ?? 'item')
        : 'item'
      this.add('messages', entry.path, entry.value, `${index + 1} · ${role}`, `message:${index}`)
    })
  }

  /** What no part claimed, as settings: the body's keys, and those of the objects named. */
  settings(body: Body, containers: readonly string[] = []): void {
    for (const [key, value] of Object.entries(body)) {
      if (this.claimed.has(key)) continue
      if (containers.includes(key) && isRecord(value)) {
        for (const [inner, entry] of Object.entries(value)) {
          if (this.claimed.has(`${key}/${inner}`)) continue
          this.add('settings', [key, inner], entry, inner, `setting:${key}/${inner}`)
        }
        continue
      }
      this.add('settings', [key], value, key, `setting:${key}`)
    }
  }
}

function markerLabel(value: unknown): string | undefined {
  return isCacheMarker(value) ? 'cache point' : undefined
}

/** A tool's name in any API's form. */
function toolName(tool: unknown): string | undefined {
  if (!isRecord(tool)) return undefined
  for (const inner of ['function', 'custom', 'toolSpec']) {
    const nested = tool[inner]
    if (isRecord(nested) && text(nested.name)) return text(nested.name)
  }
  return text(tool.name)
}

function entries(path: string[], value: unknown) {
  return list(value).map((entry, index) => ({ path: [...path, String(index)], value: entry }))
}

/** How many entries of a list are the system prompt: those first with a system or developer role. */
function leadingSystem(value: unknown): number {
  const all = list(value)
  let count = 0
  while (count < all.length) {
    const entry = all[count]
    const role = isRecord(entry) ? entry.role : undefined
    if (role !== 'system' && role !== 'developer') break
    // Responses' `additional_tools` item carries the developer role, but it is tools.
    if (isRecord(entry) && entry.type !== undefined && entry.type !== 'message') break
    count++
  }
  return count
}

/** Tools, then the system prompt, then the messages, then the settings. */
export function splitRequest(api: string, body: unknown): RequestItemAt[] {
  const items = new Items()
  if (!isRecord(body)) {
    items.add('settings', [], body, 'body', 'setting:')
    return items.all
  }
  switch (api) {
    case 'google-generative-ai':
    case 'google-vertex':
      google(items, body)
      break
    case 'bedrock-converse-stream':
      bedrock(items, body)
      break
    case 'pi-messages':
      piMessages(items, body)
      break
    default:
      byName(items, body)
  }
  return items.all
}

/** Anthropic, OpenAI's chat completions and Responses, Mistral, and any API named like them. */
function byName(items: Items, body: Body): void {
  items.tools(entries(['tools'], body.tools))
  const system: Array<{ path: string[]; value: unknown }> = []
  if (body.instructions !== undefined) {
    items.system([{ path: ['instructions'], value: body.instructions }], 'Instructions')
  }
  for (const key of ['system', 'systemPrompt']) {
    if (body[key] === undefined) continue
    if (Array.isArray(body[key])) system.push(...entries([key], body[key]))
    else system.push({ path: [key], value: body[key] })
  }
  const listKey = ['messages', 'input', 'contents'].find((key) => Array.isArray(body[key]))
  const all = listKey ? entries([listKey], body[listKey]) : []
  const leading = listKey ? leadingSystem(body[listKey]) : 0
  system.push(...all.slice(0, leading))
  items.system(system)
  items.messages(all.slice(leading))
  for (const entry of all) items.claimed.add(entry.path.join('/'))
  if (listKey) items.claimed.add(listKey)
  items.claimed.add('tools')
  items.claimed.add('system')
  items.claimed.add('systemPrompt')
  items.settings(body)
}

function google(items: Items, body: Body): void {
  const config = isRecord(body.config) ? body.config : {}
  for (const [index, tool] of list(config.tools).entries()) {
    const declarations = isRecord(tool) ? tool.functionDeclarations : undefined
    if (Array.isArray(declarations)) {
      items.tools(entries(['config', 'tools', String(index), 'functionDeclarations'], declarations))
    } else {
      // A built-in tool (Google Search, code execution): named by its kind.
      const kind = isRecord(tool) ? Object.keys(tool)[0] : undefined
      items.add(
        'tools',
        ['config', 'tools', String(index)],
        tool,
        kind ?? `tool ${index + 1}`,
        `tool:${kind ?? index}`,
      )
    }
  }
  items.claimed.add('config/tools')
  if (config.systemInstruction !== undefined) {
    items.system([{ path: ['config', 'systemInstruction'], value: config.systemInstruction }])
  }
  items.messages(entries(['contents'], body.contents))
  items.claimed.add('contents')
  items.settings(body, ['config'])
}

function bedrock(items: Items, body: Body): void {
  const toolConfig = isRecord(body.toolConfig) ? body.toolConfig : {}
  items.tools(entries(['toolConfig', 'tools'], toolConfig.tools))
  items.claimed.add('toolConfig/tools')
  const system = entries(['system'], body.system)
  items.system(system.filter((block) => !isCacheMarker(block.value)))
  for (const marker of system.filter((block) => isCacheMarker(block.value)))
    items.add(
      'system',
      marker.path,
      marker.value,
      'cache point',
      `system:marker:${marker.path.join('/')}`,
    )
  items.messages(entries(['messages'], body.messages))
  items.claimed.add('system')
  items.claimed.add('messages')
  items.settings(body, ['toolConfig'])
}

function piMessages(items: Items, body: Body): void {
  const context = isRecord(body.context) ? body.context : {}
  const messages = list(context.messages)
  const first = messages[0]
  const leading = isRecord(first) && first.role === 'system' ? first : undefined
  items.tools(entries(['context', 'tools'], context.tools))
  if (leading) items.tools(entries(['context', 'messages', '0', 'toolsAdded'], leading.toolsAdded))
  const system: Array<{ path: string[]; value: unknown }> = []
  if (context.systemPrompt !== undefined)
    system.push({ path: ['context', 'systemPrompt'], value: context.systemPrompt })
  if (leading)
    system.push({ path: ['context', 'messages', '0', 'content'], value: leading.content })
  items.system(system)
  if (leading && isRecord(leading.sections)) {
    for (const [name, section] of Object.entries(leading.sections))
      items.add(
        'system',
        ['context', 'messages', '0', 'sections', name],
        section,
        name,
        `system:section:${name}`,
      )
  }
  items.messages(entries(['context', 'messages'], messages).slice(leading ? 1 : 0))
  for (const key of ['messages', 'tools', 'systemPrompt']) items.claimed.add(`context/${key}`)
  items.settings(body, ['context'])
}

/** The JSON Pointer (RFC 6901) of a path. */
export function pointerOf(path: readonly string[]): string {
  return path.map((segment) => `/${segment.replaceAll('~', '~0').replaceAll('/', '~1')}`).join('')
}
