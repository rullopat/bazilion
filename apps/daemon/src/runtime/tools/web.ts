import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fetch as undiciFetch } from 'undici'
import type { WebSearchArgs, WebSearchHost } from '../worker/ipc-protocol.ts'
import type { ToolHandler } from './types.ts'
import {
  type ExtractMode,
  type ExtractResult,
  extractReadable,
  markdownToPlain,
} from './web-extract.ts'
import { guardedFetch, SsrFBlockedError } from './web-ssrf.ts'

const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_7_2) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36'
const DEFAULT_CACHE_TTL_MS = 15 * 60_000
const DEFAULT_CACHE_MAX = 100
const DEFAULT_MAX_LENGTH = 20_000
const DEFAULT_TIMEOUT_MS = 30_000
// Raw body cap applied before parsing. Multi-megabyte HTML (Mintlify/Next.js
// docs sites, ad-heavy pages) can stall or OOM Readability+linkedom's
// synchronous DOM walk. 3 MB comfortably covers real articles; anything
// larger gets truncated and the caller sees a note in the output.
const DEFAULT_MAX_BODY_BYTES = 3 * 1024 * 1024
// If the primary Readability path returns fewer than this many characters
// from a 2xx HTML response, and FIRECRAWL_API_KEY is configured, retry the
// fetch via Firecrawl which renders JS server-side. Threshold is heuristic:
// real articles routinely exceed 200 chars; pages that bottom out below it
// are almost always JS-shell pages where extraction collapsed.
const FIRECRAWL_FALLBACK_THRESHOLD = 200
const FIRECRAWL_DEFAULT_URL = 'https://api.firecrawl.dev'

// --- error formatting ---

/**
 * Flatten an Error and its `cause` chain into a single readable string.
 * undici surfaces network failures as `TypeError: fetch failed` with the
 * real reason (UND_ERR_*, ECONNRESET, certificate errors, …) stashed in
 * `err.cause`; without unwrapping it the agent only ever sees "fetch
 * failed" and has no path to diagnose or work around the problem.
 */
function describeError(err: unknown): string {
  if (!(err instanceof Error)) return String(err)
  const parts: string[] = []
  const seen = new Set<unknown>()
  let cur: unknown = err
  while (cur instanceof Error && !seen.has(cur)) {
    seen.add(cur)
    const code = (cur as { code?: string }).code
    parts.push(code ? `[${code}] ${cur.message}` : cur.message)
    cur = (cur as { cause?: unknown }).cause
  }
  return parts.join(' — cause: ')
}

// --- bounded body reader ---

/**
 * Stream `res.body` and accumulate up to `maxBytes`, then truncate. Returns
 * the decoded text (using the charset from content-type, falling back to
 * UTF-8) and a flag the caller can surface to the agent so it knows the
 * page was larger than the cap.
 */
async function readBodyCapped(
  res: Response,
  maxBytes: number,
): Promise<{ text: string; truncated: boolean }> {
  const ct = res.headers.get('content-type') ?? ''
  const charsetMatch = /charset\s*=\s*(?:"([^"]+)"|'([^']+)'|([^;\s]+))/i.exec(ct)
  const charset = (charsetMatch?.[1] ?? charsetMatch?.[2] ?? charsetMatch?.[3] ?? 'utf-8')
    .trim()
    .toLowerCase()
  let decoder: TextDecoder
  try {
    decoder = new TextDecoder(charset, { fatal: false })
  } catch {
    decoder = new TextDecoder('utf-8', { fatal: false })
  }
  const reader = res.body?.getReader()
  if (!reader) {
    const text = await res.text()
    if (text.length > maxBytes) return { text: text.slice(0, maxBytes), truncated: true }
    return { text, truncated: false }
  }
  const chunks: Uint8Array[] = []
  let total = 0
  let truncated = false
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      if (!value) continue
      if (total + value.byteLength > maxBytes) {
        const keep = maxBytes - total
        if (keep > 0) chunks.push(value.subarray(0, keep))
        truncated = true
        try {
          await reader.cancel()
        } catch {
          // body already settled
        }
        break
      }
      chunks.push(value)
      total += value.byteLength
    }
  } finally {
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
  const sum = chunks.reduce((s, c) => s + c.byteLength, 0)
  const merged = new Uint8Array(sum)
  let off = 0
  for (const c of chunks) {
    merged.set(c, off)
    off += c.byteLength
  }
  return { text: decoder.decode(merged), truncated }
}

// --- Firecrawl fallback ---

interface FirecrawlResponse {
  success?: boolean
  data?: { markdown?: string; metadata?: { title?: string } }
  error?: string
}

/**
 * One page rendered by Firecrawl's `/v1/scrape` endpoint; throws with Firecrawl's reason. web_fetch
 * uses it as a last resort when the primary Readability path returns near-empty content from a
 * 2xx HTML response (JS-only shells, anti-bot walls, login redirects), and falls back to the
 * primary extraction unchanged when it fails: Firecrawl is best-effort there, never an error
 * source. `pnpm check:real` calls it directly.
 */
export async function firecrawlScrape(
  url: string,
  mode: ExtractMode,
  env: NodeJS.ProcessEnv,
  fetchFn: typeof fetch,
  timeoutMs: number,
): Promise<ExtractResult> {
  const apiKey = env.FIRECRAWL_API_KEY
  if (!apiKey) throw new Error('Firecrawl needs FIRECRAWL_API_KEY')
  const base = (env.FIRECRAWL_URL ?? FIRECRAWL_DEFAULT_URL).replace(/\/$/, '')
  const ac = new AbortController()
  const t = setTimeout(() => ac.abort(new Error('firecrawl timeout')), timeoutMs)
  try {
    const res = await fetchFn(`${base}/v1/scrape`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${apiKey}`,
        accept: 'application/json',
      },
      body: JSON.stringify({
        url,
        formats: ['markdown'],
        onlyMainContent: true,
      }),
      signal: ac.signal,
    })
    const raw = await res.text()
    let body: FirecrawlResponse = {}
    try {
      body = JSON.parse(raw) as FirecrawlResponse
    } catch {}
    if (!res.ok) {
      const reason = typeof body.error === 'string' ? body.error : raw.trim().slice(0, 300)
      throw new Error(`Firecrawl answered ${res.status}${reason ? `: ${reason}` : ''}`)
    }
    if (!body.success || !body.data?.markdown) {
      throw new Error(
        typeof body.error === 'string' ? `Firecrawl: ${body.error}` : 'Firecrawl returned no page',
      )
    }
    const md = body.data.markdown
    const title = body.data.metadata?.title
    const text = mode === 'text' ? markdownToPlain(md) : md
    return { text, ...(title ? { title } : {}) }
  } finally {
    clearTimeout(t)
  }
}

// --- per-URL cache ---

interface CacheEntry {
  value: ExtractResult
  expiresAt: number
}

function cacheGet(cache: Map<string, CacheEntry>, key: string): ExtractResult | null {
  const entry = cache.get(key)
  if (!entry) return null
  if (entry.expiresAt < Date.now()) {
    cache.delete(key)
    return null
  }
  // Refresh LRU position
  cache.delete(key)
  cache.set(key, entry)
  return entry.value
}

function cacheSet(
  cache: Map<string, CacheEntry>,
  key: string,
  value: ExtractResult,
  ttlMs: number,
  maxEntries: number,
): void {
  cache.set(key, { value, expiresAt: Date.now() + ttlMs })
  while (cache.size > maxEntries) {
    const oldest = cache.keys().next().value
    if (!oldest) break
    cache.delete(oldest)
  }
}

// --- tool factory ---

export interface WebFetchOpts {
  fetchImpl?: typeof fetch
  signal?: AbortSignal
  env?: NodeJS.ProcessEnv
  /** Disable SSRF checks (tests against 127.0.0.1 mock servers). Default false. */
  allowPrivate?: boolean
  /** Cache TTL in ms. Default 15 min. */
  cacheTtlMs?: number
  /** Max cache entries. Default 100. */
  cacheMax?: number
  /** Fetch timeout in ms. Default 30s. */
  timeoutMs?: number
  /** Cap on raw response body bytes before parsing. Default 3 MB. */
  maxBodyBytes?: number
  /**
   * Where a page longer than `max_length` is saved whole: a host folder, and the same folder as
   * the Agent sees it (`/inputs` in Docker). Without it, a long page is cut.
   */
  savePages?: { dir: string; shown: string }
  /** The Agent's secrets, for headers written {{secret:NAME}}: each only for its own hosts. */
  secrets?: readonly WebFetchSecret[]
}

/** One of the Agent's secrets, as web_fetch may use it. */
export interface WebFetchSecret {
  name: string
  value: string
  /** Host names, compared whole and in lower case. */
  hosts: readonly string[]
}

const SECRET_PLACEHOLDER = /\{\{secret:([A-Za-z_][A-Za-z0-9_]*)\}\}/g
const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/
/** Headers the request itself owns; the Agent's would break it or smuggle another one. */
const FIXED_HEADERS = new Set([
  'host',
  'content-length',
  'transfer-encoding',
  'connection',
  'upgrade',
  'te',
  'trailer',
  'keep-alive',
  'proxy-authorization',
])

/**
 * The Agent's request headers with each {{secret:NAME}} filled in. A secret is used only when the
 * request goes to one of its hosts; anything else is refused before a byte is sent.
 */
export function fillHeaders(
  raw: unknown,
  url: URL,
  secrets: readonly WebFetchSecret[],
): Record<string, string> {
  if (raw === undefined || raw === null) return {}
  if (typeof raw !== 'object' || Array.isArray(raw))
    throw new Error('web_fetch: headers is an object of header names and values')
  const host = url.hostname.toLowerCase().replace(/\.$/, '')
  const filled: Record<string, string> = {}
  for (const [name, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!HEADER_NAME.test(name)) throw new Error(`web_fetch: "${name}" is not a header name`)
    if (FIXED_HEADERS.has(name.toLowerCase()))
      throw new Error(`web_fetch: the ${name} header is set by the request itself`)
    if (typeof value !== 'string') throw new Error(`web_fetch: header ${name} must be text`)
    if (/[\r\n]/.test(value)) throw new Error(`web_fetch: header ${name} has a line break`)
    filled[name] = value.replace(SECRET_PLACEHOLDER, (_match, secretName: string) => {
      const secret = secrets.find((candidate) => candidate.name === secretName)
      if (!secret)
        throw new Error(`web_fetch: you have no secret ${secretName}; secret_list shows yours`)
      if (!secret.hosts.includes(host))
        throw new Error(
          secret.hosts.length > 0
            ? `web_fetch: ${secretName} is only for ${secret.hosts.join(', ')}, not ${host}`
            : `web_fetch: ${secretName} is for your commands only; no host may get it from web_fetch`,
        )
      // In clear text it could be read on the way; a local server (tests) is the exception.
      if (url.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(host))
        throw new Error(`web_fetch: ${secretName} is sent over https only`)
      return secret.value
    })
    // Never quoted: the request library's error would show the value.
    if (/[\r\n]/.test(filled[name] as string))
      throw new Error(`web_fetch: header ${name} would hold a line break, so it is not sent`)
  }
  return filled
}

/** web_search: the daemon runs the search; the worker never sees the backend or its credentials. */
export function webSearchTool(host: WebSearchHost): ToolHandler {
  return {
    def: {
      name: 'web_search',
      description:
        'Search the web. Returns result links (and, with provider-hosted search, a written answer). Results are leads, not sources: read the pages with web_fetch and cite what you read. Filters narrow it: freshness or after/before for recent or dated work, sites or exclude_sites for where it comes from, country and language. The result says which filters the search backend could not apply. The same search twice in a turn gives the first answer again.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          query: { type: 'string', maxLength: 512 },
          count: { type: 'integer', minimum: 1, maximum: 10, description: 'Default 5.' },
          freshness: {
            type: 'string',
            enum: ['day', 'week', 'month', 'year'],
            description: 'Only results from the last day, week, month or year.',
          },
          after: { type: 'string', description: 'Published on or after this date, YYYY-MM-DD.' },
          before: { type: 'string', description: 'Published on or before this date, YYYY-MM-DD.' },
          sites: {
            type: 'array',
            items: { type: 'string' },
            description: 'Only these sites, e.g. ["docs.python.org"].',
          },
          exclude_sites: {
            type: 'array',
            items: { type: 'string' },
            description: 'None of these sites.',
          },
          country: { type: 'string', description: 'Two-letter country code, e.g. "IT".' },
          language: { type: 'string', description: 'Two-letter language code, e.g. "it".' },
        },
        required: ['query'],
      },
    },
    async invoke(args) {
      const list = (value: unknown) =>
        Array.isArray(value) ? value.map((item) => String(item)) : undefined
      const sites = list(args.sites)
      const excludeSites = list(args.exclude_sites)
      const output = await host.search({
        query: String(args.query ?? ''),
        ...(typeof args.count === 'number' ? { count: args.count } : {}),
        ...(typeof args.freshness === 'string'
          ? { freshness: args.freshness as NonNullable<WebSearchArgs['freshness']> }
          : {}),
        ...(typeof args.after === 'string' ? { after: args.after } : {}),
        ...(typeof args.before === 'string' ? { before: args.before } : {}),
        ...(sites ? { sites } : {}),
        ...(excludeSites ? { excludeSites } : {}),
        ...(typeof args.country === 'string' ? { country: args.country } : {}),
        ...(typeof args.language === 'string' ? { language: args.language } : {}),
      })
      const lines = output.answer
        ? [`Answer (${output.backend} search):`, output.answer, '', 'Sources:']
        : [`Results (${output.backend}):`]
      output.results.forEach((result, index) => {
        lines.push(`${index + 1}. ${result.title || result.url}`, `   ${result.url}`)
        if (result.published) lines.push(`   Published: ${result.published}`)
        if (result.snippet) lines.push(`   ${result.snippet}`)
      })
      if (!output.results.length) lines.push('No results.')
      if (output.unapplied?.length) {
        lines.push(
          '',
          `Not applied by ${output.backend} search: ${output.unapplied.join(', ')}. Check those yourself in the pages you read.`,
        )
      }
      return lines.join('\n')
    },
  }
}

/**
 * web_fetch: guarded fetch (SSRF-blocked private IPs) + Readability + markdown, with a Firecrawl
 * fallback for JS-only pages when FIRECRAWL_API_KEY is set and a per-URL in-memory cache (15 min
 * TTL).
 */
export function webFetchTool(opts?: WebFetchOpts): ToolHandler {
  // Default to undici 8's fetch so Firecrawl HTTP shares the same stack as
  // guardedFetch, without depending on Node's bundled undici version.
  const fetchFn = opts?.fetchImpl ?? (undiciFetch as unknown as typeof fetch)
  const env = opts?.env ?? process.env
  const allowPrivate = opts?.allowPrivate ?? false
  const cacheTtlMs = opts?.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS
  const cacheMax = opts?.cacheMax ?? DEFAULT_CACHE_MAX
  const timeoutMs = opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const maxBodyBytes = opts?.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES
  const cache = new Map<string, CacheEntry>()

  return {
    def: {
      name: 'web_fetch',
      description:
        'Fetch a URL and return its readable content. HTML is extracted via Readability and converted to markdown. When the primary extraction returns near-empty content from a 2xx HTML page (typical of JS-only shells), the tool automatically retries via Firecrawl if FIRECRAWL_API_KEY is configured (never for a fetch with headers). Results without headers are cached for 15 minutes. headers sends request headers, for an API that needs a key: write one of your secrets as {{secret:NAME}} and it is filled in, only for the hosts that secret is for.',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'The URL to fetch (http or https)' },
          max_length: {
            type: 'number',
            description: 'Max characters to return (default 20000)',
          },
          extract_mode: {
            type: 'string',
            enum: ['markdown', 'text'],
            description: 'Output format for HTML pages. Default "markdown".',
          },
          headers: {
            type: 'object',
            additionalProperties: { type: 'string' },
            description:
              'Request headers, such as {"Authorization": "Bearer {{secret:GITHUB_TOKEN}}"}. They are dropped if the page redirects to another site.',
          },
        },
        required: ['url'],
      },
    },
    async invoke(args) {
      const url = String(args.url ?? '')
      if (!url) throw new Error('web_fetch: url is required')
      const maxLen = typeof args.max_length === 'number' ? args.max_length : DEFAULT_MAX_LENGTH
      const mode: ExtractMode = args.extract_mode === 'text' ? 'text' : 'markdown'
      const cacheKey = `${mode}|${url}`
      let target: URL
      try {
        target = new URL(url)
      } catch {
        throw new Error(`web_fetch: ${url} is not a URL`)
      }
      const headers = fillHeaders(args.headers, target, opts?.secrets ?? [])
      // A request with headers (an API with a key) is neither cached nor answered from the cache.
      const cacheable = Object.keys(headers).length === 0

      const cached = cacheable ? cacheGet(cache, cacheKey) : undefined
      if (cached) return formatOutput(cached, maxLen, cacheKey, opts?.savePages)

      let result: GuardedFetchResultShape | null = null
      try {
        result = await guardedFetch({
          url,
          fetchImpl: opts?.fetchImpl,
          signal: opts?.signal,
          allowPrivate,
          timeoutMs,
          dropOnCrossOrigin: Object.keys(headers),
          init: {
            headers: {
              'user-agent': DEFAULT_USER_AGENT,
              accept: 'text/html,application/xhtml+xml,application/json,text/plain,*/*',
              'accept-language': 'en-US,en;q=0.9',
              ...headers,
            },
          },
        })
        if (!result.response.ok) {
          throw new Error(`${result.response.status} ${result.response.statusText}`)
        }
        const ct = result.response.headers.get('content-type') ?? ''
        const isHtml = ct.includes('text/html') || ct.includes('xhtml')
        const { text: body, truncated } = await readBodyCapped(result.response, maxBodyBytes)
        let extracted: ExtractResult
        if (isHtml) {
          extracted = extractReadable(body, result.finalUrl, mode)
        } else if (ct.includes('application/json')) {
          try {
            extracted = { text: JSON.stringify(JSON.parse(body), null, 2) }
          } catch {
            extracted = { text: body }
          }
        } else {
          extracted = { text: body }
        }
        // Firecrawl fallback: only meaningful for HTML pages where the
        // primary extractor collapsed. Skip JSON / plain-text bodies and
        // skip when extraction already produced something substantial.
        // Never for a request with headers: its page is one that needs the
        // Agent's key (an internal API, a login), which Firecrawl would fetch
        // without it, a third party told the address and a credit spent.
        if (
          cacheable &&
          isHtml &&
          extracted.text.length < FIRECRAWL_FALLBACK_THRESHOLD &&
          env.FIRECRAWL_API_KEY
        ) {
          const rescued = await firecrawlScrape(
            result.finalUrl,
            mode,
            env,
            fetchFn,
            timeoutMs,
          ).catch(() => null)
          if (rescued) {
            extracted = {
              ...rescued,
              text: `${rescued.text}\n\n[content rendered via Firecrawl fallback — primary extraction returned ${extracted.text.length} chars]`,
            }
          }
        }
        if (truncated) {
          extracted = {
            ...extracted,
            text: `${extracted.text}\n\n[raw body truncated at ${maxBodyBytes} bytes before extraction — page exceeded the size cap]`,
          }
        }
        // Redirects are followed: tell the model which page it actually read.
        if (result.finalUrl !== new URL(url).href)
          extracted = { ...extracted, text: `[final URL: ${result.finalUrl}]\n\n${extracted.text}` }
        if (cacheable) cacheSet(cache, cacheKey, extracted, cacheTtlMs, cacheMax)
        return formatOutput(extracted, maxLen, cacheKey, opts?.savePages)
      } catch (err) {
        if (err instanceof SsrFBlockedError) throw new Error(`web_fetch: ${err.message}`)
        throw new Error(`web_fetch: ${describeError(err)}`)
      } finally {
        if (result) await result.release()
      }
    },
  }
}

type GuardedFetchResultShape = Awaited<ReturnType<typeof guardedFetch>>

/** The page, or its first `maxLen` characters with where the whole of it was saved. */
function formatOutput(
  r: ExtractResult,
  maxLen: number,
  key: string,
  save: WebFetchOpts['savePages'],
): string {
  const body = r.title ? `# ${r.title}\n\n${r.text}` : r.text
  if (body.length <= maxLen) return body
  if (!save) return `${body.slice(0, maxLen)}\n\n[truncated at ${maxLen} chars]`
  const [mode, url = ''] = key.split(/\|(.*)/s)
  const name = `${pageSlug(url)}-${createHash('sha256').update(key).digest('hex').slice(0, 8)}.${mode === 'text' ? 'txt' : 'md'}`
  const dir = join(save.dir, 'web')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, name), url ? `<!-- ${url} -->\n\n${body}` : body)
  const shown = `${save.shown.replace(/\/+$/, '')}/web/${name}`
  return `${body.slice(0, maxLen)}\n\n[The page has ${body.length} characters; these are the first ${maxLen}. The whole page is saved at ${shown}: read or grep the rest there.]`
}

/** A file name from a page's address: its host and path, in safe characters. */
function pageSlug(url: string): string {
  let parts = 'page'
  try {
    const parsed = new URL(url)
    parts = `${parsed.hostname}${parsed.pathname}`
  } catch {}
  return (
    parts
      .replace(/[^a-zA-Z0-9.-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'page'
  )
}
