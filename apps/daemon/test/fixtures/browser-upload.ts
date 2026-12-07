// A page that takes files, for the real-browser tests of `browser_upload`: a file field, a button
// that opens the file dialog of a hidden one, a button that opens none, and a Send that posts
// what was picked to the origin, which keeps every body it gets.

import { existsSync, readdirSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Paths } from '../../src/core/paths.ts'
import { copyFromRoots } from '../../src/runtime/safe-files.ts'
import { browserTools } from '../../src/runtime/tools/browser.ts'
import type { ToolResultPart } from '../../src/runtime/tools/types.ts'

export interface UploadOrigin {
  origin: string
  /** The body of every upload the origin received, as it was sent. */
  received: Buffer[]
  close(): Promise<void>
}

const PAGE = `<!doctype html><html><head><title>Upload</title></head><body>
<h1>Send a document</h1>
<label>Document <input type="file" id="doc"></label>
<input type="file" id="pictures" multiple hidden>
<button type="button" onclick="document.getElementById('pictures').click()">Choose pictures</button>
<button type="button">Nothing to pick</button>
<ul id="picked"></ul>
<button type="button" id="send">Send</button>
<p id="sent"></p>
<script>
const picked = []
for (const id of ['doc', 'pictures']) {
  document.getElementById(id).addEventListener('change', (event) => {
    for (const file of event.target.files) {
      picked.push(file)
      const line = document.createElement('li')
      line.textContent = 'picked ' + file.name + ' of ' + file.size + ' bytes'
      document.getElementById('picked').append(line)
    }
  })
}
document.getElementById('send').addEventListener('click', async () => {
  const form = new FormData()
  for (const file of picked) form.append('files', file)
  const sent = document.getElementById('sent')
  try {
    sent.textContent = await (await fetch('/receive', { method: 'POST', body: form })).text()
  } catch (error) {
    sent.textContent = 'not sent: ' + error
  }
})
</script></body></html>`

export async function createUploadOrigin(): Promise<UploadOrigin> {
  const received: Buffer[] = []
  const server = createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/receive') {
      const chunks: Buffer[] = []
      req.on('data', (chunk: Buffer) => chunks.push(chunk))
      req.on('end', () => {
        const body = Buffer.concat(chunks)
        received.push(body)
        res.writeHead(200, { 'content-type': 'text/plain' }).end(`received ${received.length}`)
      })
      return
    }
    res.writeHead(200, { 'content-type': 'text/html' }).end(PAGE)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    received,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }
}

/**
 * `browser_upload` as a turn has it, for an Agent whose files are those of `workspace` alone:
 * the worker's tool, with `run` standing in for the daemon's host. Answers with the result's text.
 */
export function uploadTool(
  run: (agent: string, action: string, args: Record<string, unknown>) => Promise<ToolResultPart[]>,
  agent: string,
  workspace: string,
  paths: Paths,
): (ref: string, files: string[]) => Promise<string> {
  const tool = browserTools({ invoke: run }, agent, {
    copy: (path, to) => copyFromRoots(path, [workspace], workspace, to),
    dir: paths.browserUploadsDir,
  }).find((handler) => handler.def.name === 'browser_upload')
  if (!tool) throw new Error('no browser_upload')
  return async (ref, files) =>
    ((await tool.invoke({ ref, files })) as ToolResultPart[])
      .map((part) => (part.type === 'text' ? part.text : ''))
      .join('')
}

/** The folders of copies the home keeps for pages that were given files by their path. */
export function keptUploads(paths: Paths): string[] {
  return existsSync(paths.browserUploadsDir) ? readdirSync(paths.browserUploadsDir) : []
}

/** The ref of the element a snapshot names so. */
export function refIn(snapshot: string, pattern: RegExp): string {
  const ref = pattern.exec(snapshot)?.[1]
  if (!ref) throw new Error(`no ref matching ${pattern} in:\n${snapshot}`)
  return ref
}
