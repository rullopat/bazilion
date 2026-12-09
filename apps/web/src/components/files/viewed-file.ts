// A file as the viewer shows it (BAZ-129), wherever it comes from: a saved result, a file the
// owner sent, a file an Agent named in a reply. The daemon answers each in parts (`Range`), so no
// size decides what is shown: a face asks for the start it shows, a viewer for the part in sight.

import { type AgentResult, type FileKind, fileKind, mimeTypeOf } from '@bazilion/api-types'
import { ApiError } from '../../lib/api'
import { noteServerBuild } from '../../lib/build'

export interface ViewedFile {
  /** The same for the same file: what a face is drawn again by. */
  key: string
  name: string
  mimeType: string
  /** Its size, when it is known before it is read. */
  byteLength?: number
  /** The file as the page shows it, whole or in parts. */
  url: string
  /** The file to save. */
  download: string
}

export function savedFile(
  result: Pick<AgentResult, 'id' | 'name' | 'mimeType' | 'byteLength'>,
): ViewedFile {
  const base = `/api/results/${encodeURIComponent(result.id)}`
  return {
    key: `result:${result.id}`,
    name: result.name,
    mimeType: result.mimeType,
    byteLength: result.byteLength,
    url: `${base}/file`,
    download: `${base}/download`,
  }
}

/** A file of the Agent's, by the path it was named by. */
export function agentFile(
  agentId: string,
  file: { path: string; name: string; mimeType: string; byteLength?: number | undefined },
): ViewedFile {
  const base = `/api/agents/${encodeURIComponent(agentId)}/files`
  const query = `?path=${encodeURIComponent(file.path)}`
  return {
    key: `agent:${agentId}:${file.path}`,
    name: file.name,
    mimeType: file.mimeType,
    ...(file.byteLength === undefined ? {} : { byteLength: file.byteLength }),
    url: `${base}/content${query}`,
    download: `${base}/download${query}`,
  }
}

export const kindOf = (file: Pick<ViewedFile, 'name' | 'mimeType'>): FileKind => fileKind(file)

/** How much of a text a view reads at a time; Show more reads the next as much. */
export const TEXT_PART_BYTES = 256 * 1024

/** How much of a text file a tile shows: its first lines. */
export const TILE_TEXT_BYTES = 1200

/** A part of a file, from `start`, of at most `length` bytes, and the size of the whole file. */
export async function readPart(
  url: string,
  start: number,
  length: number,
  signal?: AbortSignal,
): Promise<{ bytes: Uint8Array; size: number }> {
  const response = await fetch(url, {
    headers: { range: `bytes=${start}-${start + length - 1}` },
    signal: signal ?? null,
  })
  noteServerBuild(response.headers)
  if (!response.ok) {
    let message = `The file could not be read (HTTP ${response.status})`
    try {
      const body = (await response.json()) as { error?: unknown }
      if (typeof body.error === 'string') message = body.error
    } catch {}
    throw new ApiError(message, response.status)
  }
  const bytes = new Uint8Array(await response.arrayBuffer())
  // 206 says the whole size after the slash; a 200 (an empty file) is the whole file.
  const total = /\/(\d+)$/.exec(response.headers.get('content-range') ?? '')?.[1]
  return { bytes, size: response.status === 206 && total ? Number(total) : bytes.length }
}

/** The text of the parts read so far, decoded as one: a character split between parts is kept. */
export function textReader(): { add: (bytes: Uint8Array, last: boolean) => string } {
  const decoder = new TextDecoder()
  let text = ''
  return {
    add(bytes, last) {
      text += decoder.decode(bytes, { stream: !last })
      return text
    },
  }
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`
}

/** "PNG image", "Markdown", "PDF": a file's kind in a word or two. */
export function kindLabel(given: string, name: string): string {
  // A file sent untyped goes by its name.
  const mimeType = !given || given === 'application/octet-stream' ? mimeTypeOf(name) : given
  const kind = fileKind({ name, mimeType })
  if (mimeType.startsWith('image/'))
    return `${mimeType.slice(6).split('+')[0]?.toUpperCase()} image`
  if (kind === 'video') return 'Video'
  if (mimeType === 'audio/mpeg') return 'MP3 audio'
  if (kind === 'audio') return `${mimeType.slice(6).toUpperCase()} audio`
  if (kind === 'html') return 'HTML page'
  if (kind === 'markdown') return 'Markdown'
  if (kind === 'pdf') return 'PDF'
  if (mimeType === 'text/plain') return 'Text'
  const extension = /\.([a-z0-9]{1,6})$/i.exec(name)?.[1]
  return extension ? extension.toUpperCase() : mimeType
}
