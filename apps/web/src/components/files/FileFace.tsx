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
      <span className="absolute bottom-1.5 right-2 rounded-[4px] bg-muted px-1.5 py-0.5 font-mono text-[10px] font-medium uppercase tracking-wide text-mocha">
        {kindLabel(file.mimeType, file.name)}
      </span>
    </span>
  )
}

/**
 * A PDF by the top of its first page, as much as the tile shows; by its kind until it is drawn or
 * if it cannot be. It is drawn once and kept as a picture, which the browser may let go of while
 * it is out of sight: a grid of hundreds holds no canvas.
 */
function PdfFace({ file }: { file: ViewedFile }) {
  const box = useRef<HTMLSpanElement | null>(null)
  const [picture, setPicture] = useState<string | null>(null)
  useEffect(() => {
    const element = box.current
    if (!element) return
    const controller = new AbortController()
    let opened: Awaited<ReturnType<typeof openPdf>> | null = null
    let kept: string | null = null
    const canvas = document.createElement('canvas')
    // As wide as the tile, as tall as it shows.
    const width = Math.max(1, element.clientWidth)
    openPdf(file.url, controller.signal)
      .then(async (pdf) => {
        opened = pdf
        await drawPage(await pdf.getPage(1), canvas, width, controller.signal, {
          height: (width * 3) / 4,
        })
        const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/png'))
        controller.signal.throwIfAborted()
        if (!blob) return
        kept = URL.createObjectURL(blob)
        setPicture(kept)
      })
      .catch(() => {})
      .finally(() => {
        canvas.width = 0
        canvas.height = 0
        void opened?.loadingTask.destroy()
      })
    return () => {
      controller.abort()
      if (kept) URL.revokeObjectURL(kept)
    }
  }, [file.url])
  return (
    <span ref={box} className={`${BOX} relative h-full`}>
      {picture ? (
        <img
          src={picture}
          alt=""
          data-pdf-page="1"
          className={`${BOX} h-full bg-white object-cover object-top`}
        />
      ) : (
        <KindFace file={file} />
      )}
    </span>
  )
}
