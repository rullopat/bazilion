// A file at full size (BAZ-129), the same in Files, in the viewer over the chat and side by side:
// a picture as an image, a video or a sound in a player, a PDF's pages drawn by pdf.js, Markdown
// rendered with its source a switch away, a page in the sealed frame, text as text, anything else
// by its kind and size. Text and PDFs are read in the parts in sight, whatever their size.

import { Minus, Plus } from 'lucide-react'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { errorMessage } from '../../lib/api'
import { renderMd } from '../../lib/md'
import { useInView } from '../../lib/use-in-view'
import { Button } from '../Button'
import { canvasDocument, Frame, usePageText } from './CanvasFrame'
import { drawPage, openPdf, wasStopped } from './pdf'
import {
  formatBytes,
  kindLabel,
  kindOf,
  readPart,
  TEXT_PART_BYTES,
  textReader,
  type ViewedFile,
} from './viewed-file'

/**
 * `fill`: the viewer over the page, as tall as it lets a file be; else a pane's height. Another
 * file is a new view: nothing of the last one's (its zoom, its page, its parts) carries over.
 */
export function FileView({ file, fill = false }: { file: ViewedFile; fill?: boolean }) {
  return <ViewOf key={file.key} file={file} fill={fill} />
}

function ViewOf({ file, fill }: { file: ViewedFile; fill: boolean }) {
  const height = fill ? 'max-h-[75vh]' : 'max-h-[60vh]'
  switch (kindOf(file)) {
    case 'picture':
      return (
        <img
          src={file.url}
          alt={file.name}
          className={`mx-auto block ${height} w-full rounded-[10px] border border-border bg-muted object-contain`}
        />
      )
    case 'video':
    case 'audio':
      return <MediaPlayer file={file} />
    case 'pdf':
      return <PdfView file={file} height={height} />
    case 'markdown':
      return <TextView file={file} height={height} markdown />
    case 'html':
      return <PageView file={file} fill={fill} />
    case 'text':
      return <TextView file={file} height={height} />
    default:
      return <KindView file={file} />
  }
}

/**
 * A video or a sound, played in place; seeking asks the daemon for parts of the file. A format
 * this browser does not play says so and offers the file, rather than an empty player. The player
 * tries every file: what a browser says it plays (`canPlayType`) leaves out some it plays.
 */
export function MediaPlayer({ file, inline = false }: { file: ViewedFile; inline?: boolean }) {
  const video = kindOf(file) === 'video'
  // The address the player could not play: another file is tried afresh.
  const [failed, setFailed] = useState<string | null>(null)
  if (failed === file.url) return <CannotPlay file={file} />
  return video ? (
    // biome-ignore lint/a11y/useMediaCaption: a generated or sent video comes without captions.
    <video
      controls
      preload="metadata"
      src={file.url}
      aria-label={file.name}
      onError={() => setFailed(file.url)}
      className={`block w-full bg-chocolate ${inline ? 'max-h-96' : 'max-h-[70vh] rounded-[10px]'}`}
    />
  ) : (
    <div
      className={inline ? 'bg-card px-2.5 py-2' : 'rounded-[10px] border border-border bg-card p-3'}
    >
      {/* biome-ignore lint/a11y/useMediaCaption: generated sound and speech come without captions. */}
      <audio
        controls
        preload="metadata"
        src={file.url}
        aria-label={file.name}
        onError={() => setFailed(file.url)}
        className="block w-full"
      />
    </div>
  )
}

function CannotPlay({ file }: { file: ViewedFile }) {
  return (
    <p role="status" className="m-0 bg-card px-3 py-4 text-sm text-mocha">
      This browser cannot play this {kindLabel(file.mimeType, file.name)} file.{' '}
      <a href={file.download} download={file.name} className="font-semibold">
        Download it
      </a>{' '}
      to play it elsewhere.
    </p>
  )
}

/** A file shown by its kind and size, to download. */
function KindView({ file }: { file: ViewedFile }) {
  return (
    <p className="m-0 rounded-[10px] border border-dashed border-border bg-muted/50 px-3 py-8 text-center text-sm text-muted-foreground">
      {kindLabel(file.mimeType, file.name)}
      {file.byteLength === undefined ? '' : ` · ${formatBytes(file.byteLength)}`}. This kind of file
      is not shown here:{' '}
      <a href={file.download} download={file.name} className="font-semibold">
        download it
      </a>{' '}
      to open it.
    </p>
  )
}

/** A page in the sealed frame. */
function PageView({ file, fill }: { file: ViewedFile; fill: boolean }) {
  const { text, error } = usePageText(file)
  if (error)
    return (
      <p role="alert" className="m-0 text-sm text-danger">
        {error}
      </p>
    )
  if (text === null)
    return (
      <p role="status" className="m-0 text-sm text-mocha">
        Loading {file.name}…
      </p>
    )
  return (
    <div className="overflow-hidden rounded-[10px] border border-border">
      <Frame doc={canvasDocument(text)} title={file.name} fill={fill} />
    </div>
  )
}

/** A text read a part at a time: the first part at once, the next ones on Show more. */
function useTextParts(url: string) {
  const [state, setState] = useState<{
    text: string
    read: number
    size: number | null
    loading: boolean
    error: string
  }>({ text: '', read: 0, size: null, loading: true, error: '' })
  const reader = useRef(textReader())
  const controller = useRef<AbortController | null>(null)
  const readFrom = useCallback(
    (from: number) => {
      controller.current?.abort()
      const own = new AbortController()
      controller.current = own
      setState((before) => ({ ...before, loading: true, error: '' }))
      readPart(url, from, TEXT_PART_BYTES, own.signal)
        .then(({ bytes, size }) => {
          const read = from + bytes.length
          const text = reader.current.add(bytes, read >= size)
          setState({ text, read, size, loading: false, error: '' })
        })
        .catch((cause: unknown) => {
          if (own.signal.aborted) return
          setState((before) => ({ ...before, loading: false, error: errorMessage(cause) }))
        })
    },
    [url],
  )
  useEffect(() => {
    reader.current = textReader()
    setState({ text: '', read: 0, size: null, loading: true, error: '' })
    readFrom(0)
    return () => controller.current?.abort()
  }, [readFrom])
  const left = state.size === null ? 0 : state.size - state.read
  return { ...state, left, more: () => readFrom(state.read) }
}

/** Text as text, or Markdown rendered with a Source switch; a large one a part at a time. */
function TextView({
  file,
  height,
  markdown = false,
}: {
  file: ViewedFile
  height: string
  markdown?: boolean
}) {
  const parts = useTextParts(file.url)
  const [source, setSource] = useState(false)
  const rendered = useMemo(
    () => (markdown && !source ? renderMd(parts.text, true) : ''),
    [markdown, source, parts.text],
  )
  return (
    <div className="min-w-0">
      {markdown && (
        <div className="mb-2 flex justify-end">
          <Button
            variant="ghost"
            className="min-h-8 px-2.5 py-1 text-xs"
            aria-pressed={source}
            onClick={() => setSource((shown) => !shown)}
          >
            Source
          </Button>
        </div>
      )}
      <section
        className={`${height} overflow-auto rounded-[10px] border border-border bg-muted`}
        // A box that scrolls is reached by keyboard too.
        // biome-ignore lint/a11y/noNoninteractiveTabindex: it scrolls, and only by keyboard otherwise.
        tabIndex={0}
        aria-label={file.name}
      >
        {parts.error && parts.text === '' ? (
          <p role="alert" className="m-0 p-3 text-sm text-danger">
            {parts.error}
          </p>
        ) : parts.text === '' && parts.loading ? (
          <p role="status" className="m-0 p-3 text-sm text-mocha">
            Loading {file.name}…
          </p>
        ) : markdown && !source ? (
          <div
            className="md-content p-4 leading-[1.55] text-chocolate"
            // biome-ignore lint/security/noDangerouslySetInnerHtml: marked output sanitized by DOMPurify.
            dangerouslySetInnerHTML={{ __html: rendered }}
          />
        ) : (
          <pre className="m-0 whitespace-pre-wrap break-words p-3 font-mono text-xs leading-relaxed">
            {parts.text}
          </pre>
        )}
      </section>
      {parts.left > 0 && (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-mocha">
          <Button
            variant="ghost"
            className="min-h-8 px-2.5 py-1 text-xs"
            disabled={parts.loading}
            onClick={parts.more}
          >
            {parts.loading ? 'Loading…' : parts.error ? 'Try again' : 'Show more'}
          </Button>
          <span>{formatBytes(parts.left)} not shown yet</span>
          {/* What was read stays; only the next part failed. */}
          {parts.error && parts.text !== '' && (
            <span role="alert" className="text-danger">
              {parts.error}
            </span>
          )}
        </div>
      )}
    </div>
  )
}

/** How much a step of zoom changes a PDF's width, and the least and most it goes to. */
const ZOOM_STEP = 1.25
const ZOOM_LEAST = 0.5
const ZOOM_MOST = 4

/** A PDF's pages, as wide as the view (times the zoom), each drawn while it is in sight. */
function PdfView({ file, height }: { file: ViewedFile; height: string }) {
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null)
  const [ratio, setRatio] = useState(Math.SQRT2)
  const [error, setError] = useState('')
  const [zoom, setZoom] = useState(1)
  const [width, setWidth] = useState(0)
  const [current, setCurrent] = useState(1)
  const box = useRef<HTMLElement | null>(null)
  const visible = useRef(new Set<number>())

  useEffect(() => {
    const controller = new AbortController()
    let opened: PDFDocumentProxy | null = null
    setPdf(null)
    setError('')
    openPdf(file.url, controller.signal)
      .then(async (document) => {
        opened = document
        // Pages are placed before they are drawn, as tall as the first one.
        const first = (await document.getPage(1)).getViewport({ scale: 1 })
        setRatio(first.height / first.width)
        setPdf(document)
      })
      .catch((cause: unknown) => {
        if (!wasStopped(cause, controller.signal))
          setError(`This PDF could not be shown: ${errorMessage(cause)}`)
      })
    return () => {
      controller.abort()
      void opened?.loadingTask.destroy()
    }
  }, [file.url])

  useEffect(() => {
    const element = box.current
    if (!element) return
    const observer = new ResizeObserver(() => setWidth(element.clientWidth))
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const onVisible = useCallback((page: number, seen: boolean) => {
    if (seen) visible.current.add(page)
    else visible.current.delete(page)
    if (visible.current.size > 0) setCurrent(Math.min(...visible.current))
  }, [])
  const goTo = (page: number) =>
    box.current?.querySelector(`[data-pdf-page="${page}"]`)?.scrollIntoView({ block: 'start' })

  // The padding of the box is left on both sides of a page.
  const pageWidth = Math.max(0, Math.floor((width - 24) * zoom))
  const pages = pdf?.numPages ?? 0
  return (
    <div className="min-w-0">
      <div className="mb-2 flex flex-wrap items-center gap-1.5 text-xs text-mocha">
        <Button
          variant="ghost"
          className="min-h-8 px-2.5 py-1 text-xs"
          disabled={current <= 1}
          onClick={() => goTo(current - 1)}
        >
          Previous page
        </Button>
        <span aria-live="polite">{pages > 0 ? `Page ${current} of ${pages}` : 'Loading…'}</span>
        <Button
          variant="ghost"
          className="min-h-8 px-2.5 py-1 text-xs"
          disabled={current >= pages}
          onClick={() => goTo(current + 1)}
        >
          Next page
        </Button>
        <span className="flex-1" />
        <Button
          variant="ghost"
          className="min-h-8 px-2 py-1 text-xs"
          aria-label="Zoom out"
          disabled={zoom <= ZOOM_LEAST}
          onClick={() => setZoom((now) => Math.max(ZOOM_LEAST, now / ZOOM_STEP))}
        >
          <Minus className="size-3.5" aria-hidden="true" />
        </Button>
        <Button
          variant="ghost"
          className="min-h-8 px-2.5 py-1 text-xs"
          aria-label={`${Math.round(zoom * 100)}%, fit the width`}
          onClick={() => setZoom(1)}
        >
          {Math.round(zoom * 100)}%
        </Button>
        <Button
          variant="ghost"
          className="min-h-8 px-2 py-1 text-xs"
          aria-label="Zoom in"
          disabled={zoom >= ZOOM_MOST}
          onClick={() => setZoom((now) => Math.min(ZOOM_MOST, now * ZOOM_STEP))}
        >
          <Plus className="size-3.5" aria-hidden="true" />
        </Button>
      </div>
      <section
        ref={box}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: it scrolls, and only by keyboard otherwise.
        tabIndex={0}
        aria-label={`${file.name}, ${pages || 'its'} pages`}
        // The scroll bar's room is kept, so that its coming does not narrow every page and draw
        // them again.
        className={`${height} min-h-64 overflow-auto rounded-[10px] border border-border bg-muted p-3 [scrollbar-gutter:stable]`}
      >
        {error ? (
          <p role="alert" className="m-0 text-sm text-danger">
            {error}
          </p>
        ) : (
          pdf &&
          pageWidth > 0 &&
          Array.from({ length: pages }, (_, index) => (
            <PdfPage
              // biome-ignore lint/suspicious/noArrayIndexKey: a PDF's pages never reorder.
              key={index}
              pdf={pdf}
              number={index + 1}
              width={pageWidth}
              ratio={ratio}
              onVisible={onVisible}
            />
          ))
        )}
      </section>
    </div>
  )
}

/** One page: drawn while it is in sight, let go of when it is far out of it. */
const PdfPage = memo(function PdfPage({
  pdf,
  number,
  width,
  ratio,
  onVisible,
}: {
  pdf: PDFDocumentProxy
  number: number
  width: number
  ratio: number
  onVisible: (page: number, seen: boolean) => void
}) {
  // Drawn a box's height ahead of the scroll; counted as the page shown only while in sight.
  const [nearRef, inView] = useInView<HTMLDivElement>({ keep: false, margin: '100%' })
  const [shownRef, shown] = useInView<HTMLDivElement>({ keep: false, margin: '0px' })
  const ref = useCallback(
    (element: HTMLDivElement | null) => {
      nearRef(element)
      shownRef(element)
    },
    [nearRef, shownRef],
  )
  const canvas = useRef<HTMLCanvasElement | null>(null)
  const [own, setOwn] = useState<number | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    onVisible(number, shown)
    // A page that goes is in sight no more.
    return () => onVisible(number, false)
  }, [number, shown, onVisible])
  useEffect(() => {
    const target = canvas.current
    if (!inView || !target) return
    const controller = new AbortController()
    pdf
      .getPage(number)
      .then((page) => {
        const viewport = page.getViewport({ scale: 1 })
        setOwn(viewport.height / viewport.width)
        return drawPage(page, target, width, controller.signal)
      })
      .then(() => setFailed(false))
      .catch((cause: unknown) => {
        if (!wasStopped(cause, controller.signal)) setFailed(true)
      })
    return () => {
      controller.abort()
      // Far out of sight, its pixels are let go of; it is drawn again when it comes back.
      target.width = 0
      target.height = 0
    }
  }, [pdf, number, width, inView])
  return (
    <div
      ref={ref}
      data-pdf-page={number}
      className="relative mx-auto mb-3 bg-white shadow-baziu-sm last:mb-0"
      style={{ width, height: Math.round(width * (own ?? ratio)) }}
    >
      <canvas
        ref={canvas}
        role="img"
        aria-label={`Page ${number}`}
        className="block h-full w-full"
      />
      {failed && (
        <p className="absolute inset-0 m-0 flex items-center justify-center text-sm text-mocha">
          Page {number} could not be drawn.
        </p>
      )}
    </div>
  )
})
