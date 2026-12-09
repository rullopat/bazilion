// A file the owner sent, in their message (BAZ-129): a tile with its face, which opens in the
// viewer, and Download. One that is not there any more, or not saved yet, shows by its kind.

import { Download } from 'lucide-react'
import { memo } from 'react'
import type { SentFileEntry } from '../chat/entries'
import { WorkspaceLink } from '../workspace/WorkspaceLink'
import { FileFace, KindFace } from './FileFace'
import { pathEntry } from './FileViewer'
import { agentFile, formatBytes, kindLabel, type ViewedFile } from './viewed-file'

export const SentFileTile = memo(function SentFileTile({
  agentId,
  file,
}: {
  agentId: string | undefined
  file: SentFileEntry
}) {
  const mimeType = file.mimeType ?? 'application/octet-stream'
  // Saved and still there: its face, the viewer and Download.
  const there =
    agentId && file.path && file.byteLength !== undefined
      ? agentFile(agentId, { ...file, path: file.path, mimeType })
      : null
  const shown: ViewedFile = there ?? {
    key: `sent:${file.name}`,
    name: file.name,
    mimeType,
    url: '',
    download: '',
  }
  return (
    <figure className="m-0 w-40 min-w-0 overflow-hidden rounded-[10px] border border-sapphire-light bg-sapphire-glow text-left">
      {there && file.path ? (
        <WorkspaceLink
          search={{ path: file.path, shown: undefined }}
          merge
          className="block bg-card"
          data-viewer-entry={pathEntry(file.path)}
        >
          <span className="sr-only">Open {file.name}</span>
          <FileFace file={there} />
        </WorkspaceLink>
      ) : (
        <span aria-hidden="true" className="block bg-card">
          <KindFace file={shown} />
        </span>
      )}
      <figcaption className="flex items-center gap-1 py-1 pl-2 pr-1">
        <span className="min-w-0 flex-1">
          <span className="block truncate text-xs font-semibold text-chocolate" title={file.name}>
            {file.name}
          </span>
          <span className="block truncate text-[11px] text-mocha">
            {file.byteLength !== undefined
              ? formatBytes(file.byteLength)
              : file.path
                ? 'Not there any more'
                : kindLabel(mimeType, file.name)}
          </span>
        </span>
        {there && (
          <a
            href={there.download}
            download={file.name}
            aria-label={`Download ${file.name}`}
            title="Download"
            className="flex size-7 shrink-0 items-center justify-center rounded-[8px] text-chocolate hover:bg-card hover:text-sapphire"
          >
            <Download className="size-3.5" aria-hidden="true" />
          </a>
        )}
      </figcaption>
    </figure>
  )
})
