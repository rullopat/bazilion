// Worker-side `browser_*` tools. Each one forwards its arguments over IPC to the
// agent's persistent browser in the daemon (`lib/browser/pool.ts`), which answers
// with text (snapshots, tab lists, logs) or, for screenshots, an image.

import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { basename, join } from 'node:path'
import { ContainedFileError } from '../safe-files.ts'
import type { BrowserChoice, BrowserHost } from '../worker/ipc-protocol.ts'
import type { ToolHandler } from './types.ts'

export const BROWSER_USE = 'browser_use'

/** How the names of these tools, and of no other, start. */
export const BROWSER_TOOL_PREFIX = 'browser_'

export function isBrowserTool(name: string): boolean {
  return name.startsWith(BROWSER_TOOL_PREFIX)
}

/**
 * What a turn declares before its conversation has used the browser (BAZ-144): what opens a page,
 * what reads the one left open, and the switch between browsers. The rest wait, so that a
 * conversation that never browses does not carry them; `browserToolsOnUse` (pi/tool-reach.ts)
 * brings them.
 */
const DECLARED_FIRST = new Set([BROWSER_USE, 'browser_navigate', 'browser_snapshot'])

/**
 * The browser a conversation works in (BAZ-102): its latest switch with `browser_use` that went
 * through, otherwise the default. A move to the operator's Chrome counts only if they approved
 * it, or while their Chrome is still the default: one made without asking, because it was the
 * default then, does not outlive that default.
 */
export function browserChoiceIn(
  messages: readonly { role?: string; toolName?: string; isError?: boolean; details?: unknown }[],
  byDefault: BrowserChoice,
): BrowserChoice {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]
    if (message?.role !== 'toolResult' || message.toolName !== BROWSER_USE || message.isError)
      continue
    const details = message.details as { browser?: unknown; approved?: unknown } | undefined
    if (details?.browser === 'own') return 'own'
    if (details?.browser === 'yours')
      return details.approved === true || byDefault === 'yours' ? 'yours' : byDefault
  }
  return byDefault
}

/**
 * `browser_use`: the operator says which browser to work in, for the rest of the conversation.
 * The model's own tool, never a script's: the choice is the operator's.
 */
export function browserUseTool(host: BrowserHost): ToolHandler | null {
  const use = host.use
  if (!use) return null
  return {
    reach: 'model-only',
    def: {
      name: BROWSER_USE,
      description:
        'Switch the browser your browser_* tools work in, for the rest of this conversation: "own" is your own browser, with logins of its own; "yours" is the user\'s running Chrome, where you act as them. Switch only when the user asks for it. Moving to the user\'s Chrome waits for their approval, unless it is already their default.',
      parameters: {
        type: 'object',
        properties: { browser: { type: 'string', enum: ['own', 'yours'] } },
        required: ['browser'],
        additionalProperties: false,
      },
    },
    async invoke(args, context) {
      const browser: BrowserChoice = args.browser === 'yours' ? 'yours' : 'own'
      const done = await use(browser, {
        ...(context?.toolCallId ? { toolCallId: context.toolCallId } : {}),
        ...(context?.signal ? { signal: context.signal } : {}),
      })
      // The transcript keeps a switch, and whether the operator allowed it: the conversation's
      // next turns read it back. Asking for the browser it is already in records nothing.
      return {
        content: [{ type: 'text', text: done.text }],
        details: done.switched ? { browser, ...(done.approved ? { approved: true } : {}) } : {},
      }
    },
  }
}

const REF = { type: 'string', description: 'Element ref from the latest snapshot, e.g. "e5".' }

/** How the folders of one process's uploads to pages start: its PID says whose they are. */
export function uploadFolderPrefix(pid: number): string {
  return `${pid}-`
}

/** How `browser_upload` gets at the Agent's files. */
export interface BrowserFiles {
  /** A file the Agent names, copied whole to a new file on the host (`SessionShellTools.copyFile`). */
  copy: (path: string, destination: string, signal?: AbortSignal) => Promise<number>
  /** Where the copies go, a folder per upload: `Paths.browserUploadsDir`. */
  dir: string
}

export function browserTools(
  host: BrowserHost,
  agentId: string,
  files?: BrowserFiles,
): ToolHandler[] {
  const use = browserUseTool(host)
  return [
    ...(use ? [use] : []),
    ...actionTools(host, agentId),
    ...(files ? [uploadTool(host, agentId, files)] : []),
  ].map((tool) =>
    DECLARED_FIRST.has(tool.def.name) ? tool : { ...tool, reach: 'deferred' as const },
  )
}

/** Why a file the Agent named is not given to the page, in its own words for the path. */
function whyNot(error: unknown, path: string): string {
  if (error instanceof ContainedFileError) {
    if (error.reason === 'outside') return `${path} must stay within your workspace or uploads`
    if (error.reason === 'not_file') return `${path} is not a regular file`
    return `${path} changed while it was read: try again`
  }
  // A file system error names the host path, which a Docker Agent is not told.
  const code = (error as NodeJS.ErrnoException).code
  if (typeof code === 'string') {
    if (code === 'ENOENT' || code === 'ENOTDIR') return `no such file: ${path}`
    if (code === 'ENOSPC' || code === 'EDQUOT') return `the disk has no room for a copy of ${path}`
    return `cannot read ${path} (${code})`
  }
  return error instanceof Error ? error.message : String(error)
}

/**
 * `browser_upload`: a page is given files of the Agent's. What the browser gets is a copy of
 * each, made here from the file as its file tools read it (its workspace and uploads only, links
 * resolved), under its own name in a folder nothing the Agent runs in a sandbox can reach. A
 * browser takes a file by its path and reads it when the page sends it: handed the Agent's own
 * path, it would read whatever stands there by then, a link out of the sandbox included. The
 * folder is the daemon's from the moment it is handed on (`lib/browser/pool.ts`).
 */
function uploadTool(host: BrowserHost, agentId: string, files: BrowserFiles): ToolHandler {
  return {
    def: {
      name: 'browser_upload',
      description:
        'Give a page a file, or several, of any size: an attachment, a picture, a video, a document to import. `ref` is the file field, or the button, link or area that opens the file dialog: it is pressed for you and the dialog is answered without showing, so do not click it yourself, and do not ask the user to pick the file. For an area that takes only files dragged onto it (pressing it opens no dialog), set `drop`: the files are dropped on it. `files` are in your workspace or uploads. Returns a fresh snapshot: check there that the page took them, and go on (most pages still want their Send or Save pressed).',
      parameters: {
        type: 'object',
        properties: {
          ref: {
            ...REF,
            description:
              'The file field, what opens the file dialog, or with `drop` the area the files are dropped on: a ref from the latest snapshot.',
          },
          files: {
            type: 'array',
            minItems: 1,
            items: { type: 'string' },
            description:
              'Files in your workspace or uploads, as your file tools name them: relative to your working directory, or the path a tool gave you.',
          },
          drop: {
            type: 'boolean',
            description:
              'Drop the files on `ref`, as dragged from a folder, in place of setting a file field or answering a file dialog. For an area that takes files no other way.',
          },
        },
        required: ['ref', 'files'],
        additionalProperties: false,
      },
    },
    async invoke(args, context) {
      const named = Array.isArray(args.files) ? args.files : []
      if (named.length === 0 || named.some((file) => typeof file !== 'string' || !file)) {
        throw new Error('browser_upload: "files" must be a list of one or more paths')
      }
      const signal = context?.signal
      mkdirSync(files.dir, { recursive: true, mode: 0o700 })
      // Named after this process: what it leaves behind when it is ended while it copies is
      // found by its name and removed by the daemon (`removeUploadsLeftBy`).
      const folder = mkdtempSync(join(files.dir, uploadFolderPrefix(process.pid)))
      try {
        const copies: string[] = []
        // Each in a folder of its own, so that two of the same name stay two. One after the
        // other, and stopped with the turn: a video takes a while.
        for (const [index, path] of (named as string[]).entries()) {
          const own = join(folder, String(index))
          mkdirSync(own, { mode: 0o700 })
          const copy = join(own, basename(path))
          try {
            await files.copy(path, copy, signal)
          } catch (error) {
            if (signal?.aborted) throw error
            throw new Error(`browser_upload: ${whyNot(error, path)}`)
          }
          copies.push(copy)
        }
        return await host.invoke(agentId, 'upload', {
          ref: args.ref,
          files: copies,
          folder,
          ...(args.drop === true ? { drop: true } : {}),
        })
      } catch (error) {
        // Not handed on, or refused: the daemon keeps a folder only for an upload it made.
        rmSync(folder, { recursive: true, force: true })
        throw error
      }
    },
  }
}

function actionTools(host: BrowserHost, agentId: string): ToolHandler[] {
  const tool = (
    action: string,
    description: string,
    properties: Record<string, unknown> = {},
    required: string[] = [],
  ): ToolHandler => ({
    def: {
      name: `browser_${action}`,
      description,
      parameters: { type: 'object', properties, required, additionalProperties: false },
    },
    invoke: (args) => host.invoke(agentId, action, args),
  })

  return [
    tool(
      'navigate',
      'Open a URL and return a snapshot of the page. The browser and its cookies/logins persist across turns.',
      { url: { type: 'string', description: 'Absolute URL to open.' } },
      ['url'],
    ),
    tool(
      'snapshot',
      'The page that is open, as an accessibility tree whose elements carry refs like [ref=e5] for the other browser tools to act on. Every action returns a fresh snapshot: take refs from the latest. A long one comes in pages: read on with page 2, 3 and so on before concluding. Pass ref to snapshot a single element.',
      {
        ref: REF,
        page: {
          type: 'integer',
          minimum: 1,
          description: 'Page of the latest snapshot to read (the first page is 1).',
        },
      },
    ),
    tool(
      'click',
      'Click an element. Returns a fresh snapshot. What opens a file dialog is for browser_upload, which answers it: a dialog a click opens is not shown, and you are told.',
      { ref: REF },
      ['ref'],
    ),
    tool(
      'type',
      'Type text into an input or textarea; submit=true presses Enter afterwards. Returns a fresh snapshot.',
      {
        ref: REF,
        text: { type: 'string', description: 'Text to type into the field.' },
        submit: { type: 'boolean', description: 'Press Enter after typing.' },
      },
      ['ref', 'text'],
    ),
    tool('hover', 'Hover the pointer over an element.', { ref: REF }, ['ref']),
    tool(
      'select',
      'Select option(s) in a <select> element.',
      {
        ref: REF,
        values: { type: 'array', items: { type: 'string' }, description: 'Option values.' },
      },
      ['ref', 'values'],
    ),
    tool(
      'fill_form',
      'Fill several form fields at once.',
      {
        fields: {
          type: 'array',
          description: 'Fields to fill.',
          items: {
            type: 'object',
            properties: { ref: REF, value: { type: 'string' } },
            required: ['ref', 'value'],
          },
        },
      },
      ['fields'],
    ),
    tool(
      'press_key',
      'Press a keyboard key (e.g. "Enter", "Escape", "ArrowDown", "Control+A").',
      { key: { type: 'string', description: 'Key or chord to press.' } },
      ['key'],
    ),
    tool('go_back', 'Go back to the previous page. Returns a fresh snapshot.'),
    tool(
      'tabs',
      'Manage tabs: op "list" shows open tabs with their ids; "new" opens a tab (optional url); "select" switches to a tab; "close" closes one. A link that opens a new tab does not switch to it: list the tabs and select the new one.',
      {
        op: { type: 'string', enum: ['list', 'new', 'select', 'close'] },
        tabId: { type: 'string', description: 'Tab id from op "list", for select and close.' },
        url: { type: 'string', description: 'URL to open, for op "new".' },
      },
      ['op'],
    ),
    tool(
      'take_screenshot',
      'PNG screenshot of the current page, or of one element (ref), returned as an image. Use it only when the visual layout matters; browser_snapshot is how you read and act on a page.',
      {
        full_page: { type: 'boolean', description: 'Capture the whole scrollable page.' },
        ref: { ...REF, description: 'Capture only this element, a ref from the latest snapshot.' },
      },
    ),
    tool('console', 'Recent browser console messages (logs, warnings, errors).'),
    tool(
      'errors',
      'Console errors and warnings and uncaught page errors since you last asked: the first thing to look at when a page of an app you are building misbehaves.',
    ),
    tool(
      'network',
      'Recent network requests made by the page: method, status (or why it failed) and URL.',
      {
        filter: {
          type: 'string',
          description: 'Only requests whose URL contains this text, or with this method (POST).',
        },
      },
    ),
    tool(
      'text',
      'The readable text of the page (as Markdown), or of one element with ref: for reading an article or a document, where a snapshot is noisy.',
      { ref: { ...REF, description: 'Only this element, a ref from the latest snapshot.' } },
    ),
    tool(
      'wait',
      'Wait until something happens on the page, up to `seconds`: a text or an element (ref) shows, the address contains a text, the page settles (no requests for a moment), or its downloads finish. Returns a fresh snapshot, or what did not happen.',
      {
        seconds: { type: 'number', description: 'How long to wait at most.' },
        text: { type: 'string', description: 'Text that should appear.' },
        ref: { ...REF, description: 'An element that should appear.' },
        url: { type: 'string', description: 'Text the page address should come to contain.' },
        settled: { type: 'boolean', description: 'Wait until the page has no requests going.' },
        download: { type: 'boolean', description: 'Wait for its downloads to finish.' },
      },
      ['seconds'],
    ),
    tool(
      'pdf',
      'Save the page as a PDF with your uploads, and say where. Needs your own browser running headless.',
    ),
    tool(
      'emulate',
      'Show this tab as a device would: a device by name ("iPhone 15", "Pixel 7", "iPad Pro 11"), or a width and height, with or without touch; light or dark colour scheme; a locale; a time zone. reset: true goes back. Lasts for the tab until reset.',
      {
        device: { type: 'string', description: 'A device name, e.g. "iPhone 15".' },
        width: { type: 'number' },
        height: { type: 'number' },
        touch: { type: 'boolean' },
        color_scheme: { type: 'string', enum: ['light', 'dark', 'no-preference'] },
        locale: { type: 'string', description: 'e.g. "it-IT"' },
        timezone: { type: 'string', description: 'e.g. "Europe/Rome"' },
        reset: { type: 'boolean', description: 'Go back to the browser’s own settings.' },
      },
    ),
  ]
}
