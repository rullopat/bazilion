import type { AgentResult } from '@bazilion/api-types'
import { Download, FileText } from 'lucide-react'
import { memo, useEffect, useState } from 'react'
import { ApiError, api, errorMessage } from '../../lib/api'
import type { WorkspaceSearch } from '../../lib/workspace'
import { Button } from '../Button'
import { WorkspaceLink } from '../workspace/WorkspaceLink'
import { CanvasFrame } from './CanvasFrame'
import { FileFace } from './FileFace'
import { MediaPlayer } from './FileView'
import { FileViewerDialog } from './FileViewer'
import { formatBytes, kindLabel, kindOf, savedFile } from './viewed-file'

/**
 * A saved file where it was delivered: a picture shows as a picture, a video or a sound plays, a
 * page shows in the sealed frame, a PDF or a text by its start; each opens in the viewer and
 * downloads (BAZ-129).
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
  /** A tile of a grid: every file the same shape, its face drawn once it is in sight. */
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
  const [viewing, setViewing] = useState(false)

  useEffect(() => {
    if (preloaded) return
    const controller = new AbortController()
    api<{ result: AgentResult }>(`/api/results/${encodeURIComponent(resultId)}`, {
      signal: controller.signal,
    })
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

  if (!result) {
    return (
      <div className="rounded-[10px] border border-border bg-muted p-3 text-sm text-muted-foreground">
        {error ? <span role="alert">{error}</span> : <span role="status">Loading saved file…</span>}
      </div>
    )
  }

  const file = savedFile(result)
  const kind = kindOf(file)
  const meta = [
    formatBytes(result.byteLength),
    kindLabel(result.mimeType, result.name),
    result.model ? `made with ${result.model}` : null,
  ]
    .filter(Boolean)
    .join(' · ')
  const download = (
    <a
      href={file.download}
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
    const face = <FileFace file={file} />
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

  if (kind === 'picture') {
    const picture = (
      <img
        src={file.url}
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
          <button
            type="button"
            onClick={() => setViewing(true)}
            aria-label={`Open ${result.name}`}
            className="unstyled block w-full"
          >
            {picture}
          </button>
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
        {viewing && (
          <FileViewerDialog file={file} title={result.name} onClose={() => setViewing(false)} />
        )}
      </figure>
    )
  }

  // A PDF or a text shows its start, which opens it in the viewer.
  const shown = kind === 'pdf' || kind === 'markdown' || kind === 'text'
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
        {kind !== 'other' && (
          <Button
            variant="ghost"
            className="min-h-8 px-2.5 py-1 text-xs"
            aria-label={`Open ${result.name}`}
            onClick={() => setViewing(true)}
          >
            Open
          </Button>
        )}
        {download}
      </div>
      {kind === 'html' && <CanvasFrame file={file} />}
      {(kind === 'video' || kind === 'audio') && (
        <div className="border-t border-border">
          <MediaPlayer file={file} inline />
        </div>
      )}
      {shown && (
        <button
          type="button"
          onClick={() => setViewing(true)}
          className="unstyled block max-h-48 w-full overflow-hidden border-t border-border"
        >
          <span className="sr-only">Open {result.name}</span>
          <FileFace file={file} />
        </button>
      )}
      {viewing && (
        <FileViewerDialog file={file} title={result.name} onClose={() => setViewing(false)} />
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
