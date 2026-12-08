// A page that takes files, for the real-browser tests of `browser_upload`: a file field, a button
// that opens the file dialog of a hidden one, a button that opens none, an area that takes only
// files dropped on it, one that takes them a moment after they are held over it (and names a move
// as what its drop does), a Send that posts what was picked to the origin, which keeps every body
// it gets, and below it a frame and an area three views tall that takes drops anywhere.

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
<div id="drop" role="region" aria-label="Drop files here" style="width: 320px; height: 80px; border: 2px dashed gray">Drop files here</div>
<div id="late" role="region" aria-label="Attach by dropping" style="width: 320px; height: 80px; border: 2px dashed gray">Attach by dropping</div>
<ul id="picked"></ul>
<button type="button" id="send">Send</button>
<p id="sent"></p>
<iframe title="A frame" srcdoc="<p>Inside the frame</p>" style="width: 320px; height: 60px"></iframe>
<div id="tall" role="region" aria-label="Drop anywhere" style="height: 300vh; border: 2px dashed gray">Drop anywhere</div>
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
// What a drop brought, with what tells a hand's drop from a script's: the browser's own event,
// and each file there as a file of the computer.
function dropped(event, where) {
  event.preventDefault()
  const entries = [...event.dataTransfer.items].map((item) => item.webkitGetAsEntry())
  for (const [index, file] of [...event.dataTransfer.files].entries()) {
    picked.push(file)
    const line = document.createElement('li')
    line.textContent =
      'dropped ' + file.name + ' of ' + file.size + ' bytes' + where +
      (event.isTrusted ? '' : ', by a script') + (entries[index]?.isFile ? '' : ', no entry')
    document.getElementById('picked').append(line)
  }
}
const area = document.getElementById('drop')
area.addEventListener('dragover', (event) => event.preventDefault())
area.addEventListener('drop', (event) => dropped(event, ''))
// Takes files only once they have been over it for a moment, as a page does that draws its
// place for them when it sees them come.
const late = document.getElementById('late')
let ready = false
late.addEventListener('dragenter', () => setTimeout(() => (ready = true), 400))
late.addEventListener('dragover', (event) => {
  if (!ready) return
  event.preventDefault()
  event.dataTransfer.dropEffect = 'move'
})
late.addEventListener('dragleave', () => (ready = false))
late.addEventListener('drop', (event) => dropped(event, ', late'))
const tall = document.getElementById('tall')
tall.addEventListener('dragover', (event) => event.preventDefault())
tall.addEventListener('drop', (event) => dropped(event, ', anywhere'))
// What takes none hears that the files left.
document.querySelectorAll('button')[1].addEventListener('dragleave', () => {
  const line = document.createElement('li')
  line.textContent = 'files left the button'
  document.getElementById('picked').append(line)
})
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
): (ref: string, files: string[], how?: { drop: true }) => Promise<string> {
  const tool = browserTools({ invoke: run }, agent, {
    copy: (path, to, signal) => copyFromRoots(path, [workspace], workspace, to, signal),
    dir: paths.browserUploadsDir,
  }).find((handler) => handler.def.name === 'browser_upload')
  if (!tool) throw new Error('no browser_upload')
  return async (ref, files, how) =>
    ((await tool.invoke({ ref, files, ...how })) as ToolResultPart[])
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
