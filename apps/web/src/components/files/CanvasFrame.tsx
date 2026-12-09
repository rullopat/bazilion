// An HTML page an Agent made (`canvas`, a delivered .html file, one it named), shown in a sealed
// frame (BAZ-097): its own opaque origin (a sandbox without
// allow-same-origin), scripts allowed, no network, no forms, no pop-ups, and no way to reach the
// page around it or Bazilion. The page's own policy already keeps a srcdoc frame off other sites;
// the frame adds a stricter one of its own that leaves it no network at all. An SVG drawing is a
// picture, drawn as an image (BAZ-129).

import { Maximize2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { apiFetch, errorMessage } from '../../lib/api'
import { Dialog } from '../Dialog'
import { kindOf, type ViewedFile } from './viewed-file'

/** What the frame may do: run its own inline scripts and styles, show inline pictures and media. */
const FRAME_POLICY =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:"

/** The tallest the frame grows to in the chat; the full-size view shows the rest. Layout only. */
const MAX_HEIGHT_PX = 640
const START_HEIGHT_PX = 320

export const isCanvas = (file: Pick<ViewedFile, 'name' | 'mimeType'>) => kindOf(file) === 'html'

/**
 * The document the frame shows: our policy first, before anything the Agent wrote, then a line
 * that tells the chat how tall the page is.
 */
export function canvasDocument(text: string): string {
  const head = [
    '<!doctype html>',
    '<meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="${FRAME_POLICY}">`,
    '<script>(function(){function post(){parent.postMessage({bazilionCanvasHeight:document.documentElement.scrollHeight},"*")}addEventListener("load",post);new ResizeObserver(post).observe(document.documentElement)})()</script>',
  ].join('')
  return head + text
}

export function Frame({
  doc,
  title,
  fill = false,
  fillHeight = 'h-[75vh]',
}: {
  doc: string
  title: string
  /** Fill the space it is given (the full-size view) instead of growing to its page. */
  fill?: boolean
  /** How tall it is when it fills: the viewer gives it its own height. */
  fillHeight?: string
}) {
  const ref = useRef<HTMLIFrameElement | null>(null)
  const [height, setHeight] = useState(START_HEIGHT_PX)
  useEffect(() => {
    if (fill) return
    const onMessage = (event: MessageEvent) => {
      if (event.source !== ref.current?.contentWindow) return
      const asked = (event.data as { bazilionCanvasHeight?: unknown } | null)?.bazilionCanvasHeight
      if (typeof asked === 'number' && Number.isFinite(asked) && asked > 0)
        setHeight(Math.min(MAX_HEIGHT_PX, Math.ceil(asked)))
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [fill])
  return (
    <iframe
      ref={ref}
      title={title}
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      srcDoc={doc}
      style={fill ? undefined : { height }}
      className={`block w-full border-0 bg-white ${fill ? fillHeight : ''}`}
    />
  )
}

/** A page's text, which the frame is given: the daemon sends it as inert text. */
export function usePageText(file: ViewedFile): { text: string | null; error: string } {
  const [text, setText] = useState<string | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    setText(null)
    setError('')
    apiFetch(file.url, { signal: controller.signal })
      .then((response) => response.text())
      .then(setText)
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) setError(errorMessage(cause))
      })
    return () => controller.abort()
  }, [file.url])
  return { text, error }
}

/** The frame under a page's row, with a way to see it full size. */
export function CanvasFrame({ file }: { file: ViewedFile }) {
  const { text, error } = usePageText(file)
  const [full, setFull] = useState(false)
  if (error)
    return (
      <p role="alert" className="m-0 border-t border-border px-3 py-2 text-xs text-danger">
        {error}
      </p>
    )
  if (text === null)
    return (
      <p role="status" className="m-0 border-t border-border px-3 py-2 text-xs text-mocha">
        Loading {file.name}…
      </p>
    )
  const doc = canvasDocument(text)
  return (
    <div className="relative border-t border-border">
      <Frame doc={doc} title={file.name} />
      <button
        type="button"
        onClick={() => setFull(true)}
        aria-label={`Show ${file.name} full size`}
        title="Full size"
        className="unstyled absolute right-2 top-2 flex size-8 items-center justify-center rounded-[10px] border border-border bg-card text-foreground shadow-baziu-sm hover:border-sapphire-light hover:text-sapphire"
      >
        <Maximize2 className="size-[15px]" aria-hidden="true" />
      </button>
      {full && (
        <Dialog title={file.name} onClose={() => setFull(false)} className="w-[min(72rem,96vw)]">
          <Frame doc={doc} title={file.name} fill />
        </Dialog>
      )}
    </div>
  )
}
