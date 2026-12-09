// What a file is shown as, wherever it shows (BAZ-129): a saved result, a file the owner sent, a
// file an Agent named in a reply. Its type decides, else its name; never its size.

/** How the web UI shows a file: its face on a tile and its full view. */
export type FileKind =
  | 'picture'
  | 'video'
  | 'audio'
  | 'pdf'
  | 'markdown'
  | 'html'
  | 'text'
  | 'other'

/** A file of an Agent's (its workspace or its uploads), as the daemon finds it by the path named. */
export interface AgentFile {
  /** The path as it was named: relative to the workspace, or as a tool gave it. */
  path: string
  name: string
  byteLength: number
  mimeType: string
}

/** A file the owner sent with a message, saved among the Agent's uploads. */
export interface SentFile {
  /** Where it was saved, as the Agent was told. */
  path: string
  /** The line the message told the Agent of it with, as it was: what an edit of it sends again. */
  note: string
  name: string
  mimeType: string
  /** Its size while it is still there; absent once it is gone. */
  byteLength?: number
}

export interface AgentFileResponse {
  file: AgentFile
}

/** Pictures a browser draws as an image: an SVG among them, which runs nothing as an image. */
const PICTURE_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/avif',
  'image/bmp',
  'image/svg+xml',
  'image/x-icon',
  'image/vnd.microsoft.icon',
])

const TEXT_TYPES = new Set([
  'application/json',
  'application/ld+json',
  'application/xml',
  'application/yaml',
  'application/x-yaml',
  'application/toml',
  'application/javascript',
  'application/x-sh',
  'application/sql',
  'application/x-ndjson',
])

/** Files sent without a text type (`application/octet-stream`) that are text by their name. */
const TEXT_EXTENSIONS = new Set(
  (
    'txt md markdown csv tsv json jsonl ndjson yaml yml toml ini cfg conf log xml css scss ' +
    'js mjs cjs jsx ts tsx py rb go rs java kt swift c h cc cpp hpp cs php sh bash zsh fish ps1 ' +
    'sql r lua pl tex diff patch vue svelte graphql proto dockerfile makefile'
  ).split(' '),
)

/** The type of a file by its name's extension, `application/octet-stream` when it says none. */
const TYPES_BY_EXTENSION: Record<string, string> = {
  pdf: 'application/pdf',
  txt: 'text/plain',
  md: 'text/markdown',
  markdown: 'text/markdown',
  csv: 'text/csv',
  tsv: 'text/tab-separated-values',
  json: 'application/json',
  html: 'text/html',
  htm: 'text/html',
  xml: 'application/xml',
  yaml: 'application/yaml',
  yml: 'application/yaml',
  zip: 'application/zip',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  svg: 'image/svg+xml',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  opus: 'audio/ogg',
  flac: 'audio/flac',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  mkv: 'video/x-matroska',
  avi: 'video/x-msvideo',
}

function extensionOf(name: string): string {
  const lower = name.toLowerCase()
  return lower.includes('.') ? lower.slice(lower.lastIndexOf('.') + 1) : lower
}

/** A file's type by its name. */
export function mimeTypeOf(name: string): string {
  return TYPES_BY_EXTENSION[extensionOf(name)] ?? 'application/octet-stream'
}

/** What a file is shown as: by its type, or by its name when its type says nothing. */
export function fileKind(file: { name: string; mimeType: string }): FileKind {
  let type = file.mimeType.toLowerCase().split(';')[0]?.trim() ?? ''
  if (type === 'application/octet-stream' || type === '') type = mimeTypeOf(file.name)
  const extension = extensionOf(file.name)
  if (PICTURE_TYPES.has(type)) return 'picture'
  if (type.startsWith('video/')) return 'video'
  if (type.startsWith('audio/')) return 'audio'
  if (type === 'application/pdf') return 'pdf'
  if (type === 'text/html' || type === 'application/xhtml+xml') return 'html'
  if (type === 'text/markdown' || type === 'text/x-markdown') return 'markdown'
  if (type.startsWith('text/') || TEXT_TYPES.has(type) || /\+(json|xml)$/.test(type)) {
    return extension === 'md' || extension === 'markdown' ? 'markdown' : 'text'
  }
  if (type === 'application/octet-stream' && TEXT_EXTENSIONS.has(extension)) return 'text'
  return 'other'
}

/**
 * The type the daemon sends a file as when it is shown in the page: a picture, a video, a sound
 * and a PDF as themselves; anything to read as text as plain text, an HTML page included, so that
 * nothing the page is given runs; anything else as bytes.
 */
export function inlineType(file: { name: string; mimeType: string }): string {
  const kind = fileKind(file)
  const type = file.mimeType.toLowerCase().split(';')[0]?.trim() ?? ''
  const own = type === 'application/octet-stream' || type === '' ? mimeTypeOf(file.name) : type
  if (kind === 'picture' || kind === 'video' || kind === 'audio' || kind === 'pdf') return own
  if (kind === 'markdown' || kind === 'html' || kind === 'text') return 'text/plain; charset=utf-8'
  return 'application/octet-stream'
}
