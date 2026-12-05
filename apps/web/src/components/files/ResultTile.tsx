import type { AgentResult } from '@bazilion/api-types'
import { Download, FileText, Music } from 'lucide-react'
import { memo, useEffect, useState } from 'react'
import { ApiError, api, apiFetch, errorMessage } from '../../lib/api'
import type { WorkspaceSearch } from '../../lib/workspace'
import { Button } from '../Button'
import { WorkspaceLink } from '../workspace/WorkspaceLink'
import { CanvasFrame, isCanvas } from './CanvasFrame'
import {
  formatBytes,
  isPlayable,
  isPreviewImage,
  isPreviewText,
  kindLabel,
  resultPath,
  tileTextPath,
} from './result-utils'

/**
 * A saved file where it was delivered: a picture shows as a picture, anything else as a row with
 * its name, a preview for text and a download.
 */
interface TileProps {
  resultId: string
  /** Pass the result when a list already loaded it. */
  result?: AgentResult
  /** A second line under the name, e.g. who delivered it and when. */
  detail?: string
  /** Where clicking the picture leads (the Files view); a plain picture without it. */
  open?: WorkspaceSearch
  /** `open` says only what changes in the address as it is when clicked. */
  merge?: boolean
  selected?: boolean
  /** A tile of a grid: every file the same shape, cropped pictures, the start of a text file. */
  compact?: boolean
  /** In a grid, choose the tile instead of following `open`. */
  onPick?: (resultId: string) => void
}

/**
 * Drawn again only when the file, where it leads or its choice changes: a list of many files is
 * not drawn again whole for one of them.
 */
export const ResultTile = memo(function ResultTile({
  resultId,
  result: preloaded,
  detail,
  open,
  merge = false,
  selected = false,
  compact = false,
  onPick,
}: TileProps) {
  // A list that loaded the file passes it; one drawn on its own asks for it.
  const [fetched, setResult] = useState<AgentResult | null>(null)
  const result = preloaded ?? fetched
  const [error, setError] = useState('')
  const [text, setText] = useState<string | null>(null)

  useEffect(() => {
    if (preloaded) return
    const controller = new AbortController()
    api<{ result: AgentResult }>(resultPath(resultId), { signal: controller.signal })
      .then((body) => setResult(body.result))
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return
        setError(
          cause instanceof ApiError && cause.status === 404
            ? 'This saved file is unavailable (it may have been deleted).'
            : errorMessage(cause),
        )
      })
    return () => controller.abort()
  }, [resultId, preloaded])

  async function toggleText() {
    if (text !== null) return setText(null)
    setError('')
    try {
      setText(await (await apiFetch(resultPath(resultId, 'preview'))).text())
    } catch (cause) {
      setError(errorMessage(cause))
    }
  }

  if (!result) {
    return (
      <div className="rounded-[10px] border border-border bg-muted p-3 text-sm text-muted-foreground">
        {error ? <span role="alert">{error}</span> : <span role="status">Loading saved file…</span>}
      </div>
    )
  }

  const meta = [
    formatBytes(result.byteLength),
    kindLabel(result.mimeType, result.name),
    result.model ? `made with ${result.model}` : null,
  ]
    .filter(Boolean)
    .join(' · ')
  const download = (
    <a
      href={resultPath(result.id, 'download')}
      download={result.name}
      aria-label={`Download ${result.name}`}
      title="Download"
      className="flex size-8 shrink-0 items-center justify-center rounded-[10px] border border-border bg-card text-foreground hover:border-sapphire-light hover:text-sapphire"
    >
      <Download className="size-[15px]" aria-hidden="true" />
    </a>
  )
  const frame = `min-w-0 overflow-hidden rounded-[10px] border bg-muted ${
    selected ? 'border-primary ring-1 ring-primary' : 'border-border'
  }`

  if (compact) {
    // The tile's link or button names the file: the picture adds nothing to read out.
    const face = isPreviewImage(result) ? (
      <img
        src={resultPath(result.id, 'preview')}
        alt=""
        loading="lazy"
        className="block aspect-[4/3] w-full bg-card object-contain p-1.5"
      />
    ) : result.mimeType.startsWith('video/') ? (
      // A still of the video's start: it plays where it was delivered and under Files.
      <video
        src={`${resultPath(result.id, 'media')}#t=0.1`}
        preload="metadata"
        muted
        aria-hidden="true"
        tabIndex={-1}
        className="pointer-events-none block aspect-[4/3] w-full bg-chocolate object-contain"
      />
    ) : result.mimeType.startsWith('audio/') ? (
      <span
        aria-hidden="true"
        className="flex aspect-[4/3] w-full flex-col items-center justify-center gap-1.5 bg-card text-mocha"
      >
        <Music className="size-7" />
        <span className="max-w-full truncate px-2 font-mono text-xs font-medium uppercase tracking-wide">
          {kindLabel(result.mimeType, result.name)}
        </span>
      </span>
    ) : isPreviewText(result) ? (
      <TextFace result={result} />
    ) : (
      <KindFace result={result} />
    )
    return (
      <figure className={`m-0 ${frame}`}>
        {onPick ? (
          // Named by words read out, not aria-label: the face shows text of its own (a kind, a
          // file's first lines), and a name should hold what is seen.
          <button
            type="button"
            onClick={() => onPick(resultId)}
            aria-pressed={selected}
            className="unstyled block w-full"
          >
            <span className="sr-only">Choose {result.name}</span>
            {face}
          </button>
        ) : open ? (
          <WorkspaceLink
            search={open}
            merge={merge}
            aria-current={selected ? 'true' : undefined}
            className="block"
          >
            <span className="sr-only">Open {result.name}</span>
            {face}
          </WorkspaceLink>
        ) : (
          face
        )}
        <figcaption className="flex items-center gap-1.5 py-1.5 pl-2.5 pr-1.5">
          <span className="min-w-0 flex-1">
            <span
              className="block truncate text-sm font-semibold text-foreground"
              title={result.name}
            >
              {result.name}
            </span>
            <span className="block truncate text-xs text-mocha">{detail ?? meta}</span>
          </span>
          {download}
        </figcaption>
      </figure>
    )
  }

  if (isPreviewImage(result)) {
    const picture = (
      <img
        src={resultPath(result.id, 'preview')}
        alt={result.name}
        loading="lazy"
        className="block max-h-80 w-full bg-card object-contain"
      />
    )
    return (
      <figure className={`m-0 ${frame}`}>
        {open ? (
          <WorkspaceLink
            search={open}
            merge={merge}
            aria-label={`Open ${result.name} in Files`}
            className="block"
          >
            {picture}
          </WorkspaceLink>
        ) : (
          picture
        )}
        <figcaption className="flex items-center gap-2 py-1.5 pl-2.5 pr-1.5">
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-semibold text-foreground">
              {result.name}
            </span>
            <span className="block truncate text-xs text-mocha">{detail ?? meta}</span>
          </span>
          {download}
        </figcaption>
      </figure>
    )
  }

  return (
    <div className={frame}>
      <div className="flex items-center gap-2.5 py-2 pl-2.5 pr-1.5">
        <FileText className="size-[18px] shrink-0 text-mocha" aria-hidden="true" />
        <span className="min-w-0 flex-1">
          {open ? (
            <WorkspaceLink
              search={open}
              merge={merge}
              className="block truncate text-sm font-semibold text-foreground hover:text-sapphire"
            >
              {result.name}
            </WorkspaceLink>
          ) : (
            <span className="block truncate text-sm font-semibold text-foreground">
              {result.name}
            </span>
          )}
          <span className="block truncate text-xs text-mocha">{detail ?? meta}</span>
        </span>
        {isPreviewText(result) && (
          <Button
            variant="ghost"
            className="min-h-8 px-2.5 py-1 text-xs"
            onClick={() => void toggleText()}
          >
            {text !== null ? 'Hide' : 'Preview'}
          </Button>
        )}
        {download}
      </div>
      {isCanvas(result) && <CanvasFrame result={result} />}
      {isPlayable(result) && <Player result={result} />}
      {text !== null && (
        <pre className="m-0 max-h-80 overflow-auto whitespace-pre-wrap break-words border-t border-border bg-card p-3 text-xs">
          {text}
        </pre>
      )}
      {error && (
        <p role="alert" className="m-0 border-t border-border px-3 py-2 text-xs text-danger">
          {error}
        </p>
      )}
    </div>
  )
}, sameTile)

/** The same file, leading to the same place, chosen the same: nothing to draw again. */
function sameTile(a: TileProps, b: TileProps): boolean {
  return (
    a.resultId === b.resultId &&
    a.result === b.result &&
    a.detail === b.detail &&
    a.merge === b.merge &&
    a.selected === b.selected &&
    a.compact === b.compact &&
    a.onPick === b.onPick &&
    JSON.stringify(a.open) === JSON.stringify(b.open)
  )
}

/** A sound or a video, played in place. Seeking asks the daemon for parts of the file. */
function Player({ result }: { result: AgentResult }) {
  const src = resultPath(result.id, 'media')
  return result.mimeType.startsWith('video/') ? (
    // biome-ignore lint/a11y/useMediaCaption: a generated video comes without captions.
    <video
      controls
      preload="metadata"
      src={src}
      aria-label={result.name}
      className="block max-h-96 w-full border-t border-border bg-chocolate"
    />
  ) : (
    <div className="border-t border-border bg-card px-2.5 py-2">
      {/* biome-ignore lint/a11y/useMediaCaption: generated sound and speech come without captions. */}
      <audio
        controls
        preload="metadata"
        src={src}
        aria-label={result.name}
        className="block w-full"
      />
    </div>
  )
}

/** A file shown by its kind: an icon and "PDF", "ZIP". */
function KindFace({ result }: { result: AgentResult }) {
  return (
    // The tile's link or button names the file; this face only shows its kind.
    <span
      aria-hidden="true"
      className="flex aspect-[4/3] w-full flex-col items-center justify-center gap-1.5 bg-card text-mocha"
    >
      <FileText className="size-7" />
      <span className="max-w-full truncate px-2 font-mono text-xs font-medium uppercase tracking-wide">
        {kindLabel(result.mimeType, result.name)}
      </span>
    </span>
  )
}

/** A text file shown by its first lines, fading out; by its kind until they arrive or if not. */
function TextFace({ result }: { result: AgentResult }) {
  const [start, setStart] = useState<string | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    apiFetch(tileTextPath(result.id), { signal: controller.signal })
      .then((response) => response.text())
      .then((text) => setStart(text.trim() ? text : null))
      .catch(() => setStart(null))
    return () => controller.abort()
  }, [result.id])
  if (start === null) return <KindFace result={result} />
  return (
    <span
      aria-hidden="true"
      className="relative block aspect-[4/3] w-full overflow-hidden bg-card text-left"
    >
      <pre className="m-0 h-full overflow-hidden whitespace-pre-wrap break-words p-2.5 font-mono text-[10px] leading-[1.45] text-mocha">
        {start}
      </pre>
      <span className="pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-card to-transparent" />
      <span className="absolute bottom-1.5 right-2 rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] font-medium uppercase tracking-wide text-mocha">
        {kindLabel(result.mimeType, result.name)}
      </span>
    </span>
  )
}
