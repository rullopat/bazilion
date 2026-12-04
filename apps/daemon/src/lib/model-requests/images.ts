// Pictures (and other files) in a request body are sent as base64, which says nothing to whoever
// reads the request and can be most of its size. Served bodies carry a note of each one's type and
// size instead, unless asked for whole. They are found by their shape, in each API's form:
// a data URL (OpenAI, Mistral), `data` beside its media type (Anthropic's base64 source, Google's
// `inlineData`, Pi's own image content), and Bedrock's `source.bytes` beside its `format`.

const DATA_URL = /^data:([^;,]+)((?:;[^;,]*)*);base64,/

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Bytes that base64 text holds. */
function decodedBytes(base64: string): number {
  const length = base64.replace(/\s/g, '').length
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0
  return Math.max(0, Math.floor((length * 3) / 4) - padding)
}

/** What stands in for a file's data. */
export function fileNote(type: string, base64: string): string {
  return `[${type}, ${decodedBytes(base64).toLocaleString('en-US')} bytes, left out]`
}

const MEDIA_TYPE_KEYS = ['mimeType', 'media_type', 'mime_type']

/** A copy of `value` with each file's data replaced by a note; `value` is left as it is. */
export function withoutFileData(value: unknown): unknown {
  if (typeof value === 'string') {
    const url = DATA_URL.exec(value)
    return url ? fileNote(url[1] ?? 'data', value.slice(url[0].length)) : value
  }
  if (Array.isArray(value)) return value.map(withoutFileData)
  if (!isRecord(value)) return value
  const type = MEDIA_TYPE_KEYS.map((key) => value[key]).find((entry) => typeof entry === 'string')
  const source = value.source
  const bytes = isRecord(source) && typeof source.bytes === 'string' ? source.bytes : undefined
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => {
      if (key === 'data' && typeof type === 'string' && typeof entry === 'string')
        return [key, fileNote(type, entry)]
      if (key === 'source' && bytes !== undefined && isRecord(entry)) {
        const format = typeof value.format === 'string' ? value.format : 'data'
        return [key, { ...(withoutFileData(entry) as object), bytes: fileNote(format, bytes) }]
      }
      return [key, withoutFileData(entry)]
    }),
  )
}
