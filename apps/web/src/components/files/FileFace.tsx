// A file's face on a tile (BAZ-129): a picture as itself, a video by a still, a PDF by its first
// page, a text by its first lines, anything else by its kind. A face is drawn once it comes into
// sight and asks only for what it shows; until then, and when that cannot be had, it shows the
// file's kind.

import { FileText, Music } from 'lucide-react'
import { memo, useEffect, useRef, useState } from 'react'
import { useInView } from '../../lib/use-in-view'
import { drawPage, openPdf } from './pdf'
import { kindLabel, kindOf, readPart, TILE_TEXT_BYTES, type ViewedFile } from './viewed-file'

const BOX = 'block aspect-[4/3] w-full'

/** The face of `file`, the shape of every tile: the tile's link or button names the file. */
export const FileFace = memo(function FileFace({ file }: { file: ViewedFile }) {
  const [ref, seen] = useInView<HTMLSpanElement>()
  const kind = kindOf(file)
  return (
    <span ref={ref} aria-hidden="true" className={`${BOX} overflow-hidden bg-card`}>
      {!seen ? (
        <KindFace file={file} />
      ) : kind === 'picture' ? (
        <img
          src={file.url}
          alt=""
          decoding="async"
          className={`${BOX} h-full object-contain p-1.5`}
        />
      ) : kind === 'video' ? (
        // A still of the video's start: it plays in the viewer.
        <video
          src={`${file.url}#t=0.1`}
          preload="metadata"
          muted
          tabIndex={-1}
          className={`${BOX} pointer-events-none h-full bg-chocolate object-contain`}
        />
      ) : kind === 'audio' ? (
        <KindFace file={file} icon="music" />
      ) : kind === 'pdf' ? (
        <PdfFace file={file} />
      ) : kind === 'markdown' || kind === 'text' || kind === 'html' ? (
        <TextFace file={file} />
      ) : (
        <KindFace file={file} />
      )}
    </span>
  )
}, sameFile)

function sameFile(a: { file: ViewedFile }, b: { file: ViewedFile }): boolean {
  return a.file.key === b.file.key && a.file.mimeType === b.file.mimeType
}

/** A file shown by its kind: an icon and "PDF", "ZIP". */
export function KindFace({ file, icon }: { file: ViewedFile; icon?: 'music' }) {
  const Icon = icon === 'music' ? Music : FileText
  return (
    <span className={`${BOX} flex h-full flex-col items-center justify-center gap-1.5 text-mocha`}>
      <Icon className="size-7" />
      <span className="max-w-full truncate px-2 font-mono text-xs font-medium uppercase tracking-wide">
        {kindLabel(file.mimeType, file.name)}
      </span>
    </span>
  )
}

/** A text file by its first lines, fading out; by its kind until they arrive or if not. */
function TextFace({ file }: { file: ViewedFile }) {
  const [start, setStart] = useState<string | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    readPart(file.url, 0, TILE_TEXT_BYTES, controller.signal)
      .then(({ bytes, size }) => {
        // A character cut at the end of the part is left out.
        const text = new TextDecoder().decode(bytes, { stream: bytes.length < size })
        setStart(text.trim() ? text : null)
      })
      .catch(() => setStart(null))
    return () => controller.abort()
  }, [file.url])
  if (start === null) return <KindFace file={file} />
  return (
    <span className={`${BOX} relative h-full overflow-hidden text-left`}>
      <pre className="m-0 h-full overflow-hidden whitespace-pre-wrap break-words p-2.5 font-mono text-[10px] leading-[1.45] text-mocha">
        {start}
      </pre>
      <span className="pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-card to-transparent" />
      <span className="absolute bottom-1.5 right-2 rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] font-medium uppercase tracking-wide text-mocha">
        {kindLabel(file.mimeType, file.name)}
      </span>
    </span>
  )
}

/** A PDF by the top of its first page; by its kind until it is drawn or if it cannot be. */
function PdfFace({ file }: { file: ViewedFile }) {
  const canvas = useRef<HTMLCanvasElement | null>(null)
  const [drawn, setDrawn] = useState<boolean | null>(null)
  useEffect(() => {
    const target = canvas.current
    if (!target) return
    const controller = new AbortController()
    let opened: Awaited<ReturnType<typeof openPdf>> | null = null
    // As wide as the tile is: the tile shows it whole across.
    const width = target.parentElement?.clientWidth || target.clientWidth
    openPdf(file.url, controller.signal)
      .then(async (pdf) => {
        opened = pdf
        await drawPage(await pdf.getPage(1), target, width, controller.signal)
        setDrawn(true)
      })
      .catch(() => {
        if (!controller.signal.aborted) setDrawn(false)
      })
      // The page stays drawn; the document is let go.
      .finally(() => void opened?.loadingTask.destroy())
    return () => controller.abort()
  }, [file.url])
  return (
    <span className={`${BOX} relative h-full`}>
      <canvas
        ref={canvas}
        data-pdf-page="1"
        className={`${BOX} h-full bg-white object-cover object-top ${drawn ? '' : 'invisible'}`}
      />
      {!drawn && (
        <span className="absolute inset-0">
          <KindFace file={file} />
        </span>
      )}
    </span>
  )
}
