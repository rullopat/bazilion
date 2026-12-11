// Markdown rendering for chat output and Markdown files. marked produces HTML; DOMPurify strips
// any <script>, <iframe>, event handlers, and javascript: URIs. The LLM can
// emit arbitrary text — a prompt-injected response or a tool output echoing
// untrusted content could otherwise execute in this tab.
//
// Pictures are drawn only when the text holds them (`data:`): one named by a path or an address
// is not fetched, and its alt text shows instead (BAZ-129). Nothing else the text holds loads by
// itself either: no media, no styles, no other way to name a picture, so that no text makes the
// page ask anything of this site or another. A path an Agent's reply names, of a file the daemon
// found, becomes a link that opens it in the viewer.

import DOMPurify from 'dompurify'
import { marked } from 'marked'

let installed = false

function install(): void {
  if (installed) return
  marked.setOptions({ breaks: true, gfm: true })
  // Route every rendered <a> through a new tab. Clicking a link mid-stream in
  // the same tab aborts the fetch and loses the in-flight turn; target=_blank
  // + rel=noopener noreferrer keeps the chat alive and follows the standard
  // security recommendation for user-content links.
  DOMPurify.addHook('afterSanitizeAttributes', (node) => {
    if (node.nodeName === 'A') {
      node.setAttribute('target', '_blank')
      node.setAttribute('rel', 'noopener noreferrer')
    }
  })
  installed = true
}

/**
 * What would load by itself: media and its sources, a style sheet (which can also restyle the
 * page around the text), SVG's own ways to show another file, and the attributes that name a
 * picture or a style. A picture's `src` is handled on its own (`picturesAsWords`).
 */
const LOADS = {
  FORBID_TAGS: ['style', 'picture', 'source', 'video', 'audio', 'track', 'image', 'feImage', 'use'],
  FORBID_ATTR: ['style', 'srcset', 'poster', 'background', 'lowsrc', 'dynsrc', 'ping'],
}

/** What a link to one of the Agent's files carries: the path, as the reply named it. */
export const AGENT_FILE_ATTRIBUTE = 'data-agent-file'

/** The address of the viewer for a path, over the address as it is (see `Markdown`). */
export const agentFileHref = (path: string) => `?path=${encodeURIComponent(path)}`

export function renderMd(
  text: string,
  domReady: boolean,
  /** The paths of the Agent's files the text names, which become links to the viewer. */
  named: readonly string[] = [],
): string {
  if (!text) return ''
  if (!domReady || typeof window === 'undefined') {
    // DOMPurify needs a DOM. SSR and the browser's hydration pass both use
    // this escaped representation; ChatPane upgrades it after hydration.
    return escapeHtml(text)
  }
  try {
    install()
    const html = marked.parse(text, { async: false }) as string
    const fragment = DOMPurify.sanitize(html, { ...LOADS, RETURN_DOM_FRAGMENT: true })
    // DOMPurify gives no fragment for what it cannot parse: the text is shown as it is.
    if (!fragment) return escapeHtml(text)
    picturesAsWords(fragment)
    if (named.length > 0) linkNamedFiles(fragment, named)
    const box = document.createElement('div')
    box.append(fragment)
    return box.innerHTML
  } catch {
    return escapeHtml(text)
  }
}

/**
 * A picture the text names by a path or an address: its alt text, or its file's name, never a
 * request. Anything else that names a source to load (a form's picture button) loses it.
 */
function picturesAsWords(root: DocumentFragment): void {
  for (const other of root.querySelectorAll('[src]:not(img)')) other.removeAttribute('src')
  for (const picture of root.querySelectorAll('img')) {
    const src = picture.getAttribute('src') ?? ''
    if (src.startsWith('data:')) continue
    const words = picture.getAttribute('alt')?.trim() || nameOf(src)
    const shown = document.createElement('span')
    shown.className = 'md-picture-words'
    shown.title = 'A picture this text names, not shown here'
    shown.textContent = words
    picture.replaceWith(shown)
  }
}

/** The file name an address or a path ends in, as a picture without words is shown. */
function nameOf(src: string): string {
  const last = src.split(/[?#]/)[0]?.split('/').filter(Boolean).at(-1) ?? ''
  try {
    return decodeURIComponent(last) || 'picture'
  } catch {
    return last || 'picture'
  }
}

const ADDRESS = /^[a-z][a-z0-9+.-]*:/i

function fileLink(path: string): HTMLAnchorElement {
  const link = document.createElement('a')
  link.setAttribute('href', agentFileHref(path))
  link.setAttribute(AGENT_FILE_ATTRIBUTE, path)
  link.title = `Open ${path}`
  return link
}

/** Links for the paths of `named`: link targets, code spans and words of the text. */
function linkNamedFiles(root: DocumentFragment, named: readonly string[]): void {
  const paths = new Set(named)
  for (const link of root.querySelectorAll('a[href]')) {
    const href = link.getAttribute('href') ?? ''
    if (ADDRESS.test(href) || href.startsWith('#')) continue
    let target: string
    try {
      target = decodeURIComponent(href)
    } catch {
      continue
    }
    if (!paths.has(target)) continue
    const own = fileLink(target)
    own.append(...link.childNodes)
    link.replaceWith(own)
  }
  for (const code of root.querySelectorAll('code')) {
    if (code.closest('pre, a')) continue
    const path = code.textContent?.trim() ?? ''
    if (!paths.has(path)) continue
    const link = fileLink(path)
    code.replaceWith(link)
    link.append(code)
  }
  // Words: a path stands between spaces, quotes or brackets, and may end a sentence; a dot that
  // goes on into more of a name (`a.md.bak`) is not an end.
  const longestFirst = [...paths].sort((a, b) => b.length - a.length).map(escapeRegExp)
  const word = new RegExp(
    `(^|[\\s"'(\\[<])(${longestFirst.join('|')})(?=$|[\\s"')\\]>,;:!?]|\\.(?![\\w/-]))`,
    'g',
  )
  // Only the words of the text: not inside code, a link, or an element whose content is not
  // shown as text (a field, a list of options, SVG).
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) =>
      node.parentElement?.closest(
        'pre, code, a, textarea, select, option, button, title, svg, math, noscript, script, style',
      )
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_ACCEPT,
  })
  const texts: Text[] = []
  for (let node = walker.nextNode(); node; node = walker.nextNode()) texts.push(node as Text)
  for (const node of texts) {
    const value = node.data
    word.lastIndex = 0
    if (!word.test(value)) continue
    word.lastIndex = 0
    const parts: Node[] = []
    let from = 0
    for (const match of value.matchAll(word)) {
      const [, before = '', path = ''] = match
      const at = (match.index ?? 0) + before.length
      if (at > from) parts.push(document.createTextNode(value.slice(from, at)))
      const link = fileLink(path)
      link.textContent = path
      parts.push(link)
      from = at + path.length
    }
    if (from < value.length) parts.push(document.createTextNode(value.slice(from)))
    node.replaceWith(...parts)
  }
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function escapeHtml(s: string): string {
  return String(s).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}
