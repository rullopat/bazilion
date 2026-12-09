// The viewer over the workspace (BAZ-129): a file at full size, with its kind, its size and
// Download. A file of the open Agent's opens by the path it was named by (`?path=`): a file the
// owner sent, a path in a reply. The daemon finds it as the Agent's file tools do, and nothing
// outside its workspace and uploads.

import type { AgentFileResponse } from '@bazilion/api-types'
import { useRouter } from '@tanstack/react-router'
import { Download } from 'lucide-react'
import type { ReactNode } from 'react'
import { ApiError, api, errorMessage } from '../../lib/api'
import { useResource } from '../../lib/use-resource'
import { Dialog } from '../Dialog'
import { useWorkspace } from '../workspace/context'
import { FileView } from './FileView'
import { agentFile, formatBytes, kindLabel, type ViewedFile } from './viewed-file'

export function FileViewerDialog({
  file,
  title,
  status,
  onClose,
}: {
  /** Null while it is found, or when it cannot be. */
  file: ViewedFile | null
  title: string
  /** Said instead of the file while there is none. */
  status?: ReactNode
  onClose: () => void
}) {
  return (
    <Dialog title={title} onClose={onClose} className="w-[min(72rem,96vw)]">
      {file ? (
        <>
          <FileView file={file} fill />
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <span className="min-w-0 flex-1 truncate text-xs text-mocha">
              {kindLabel(file.mimeType, file.name)}
              {file.byteLength === undefined ? '' : ` · ${formatBytes(file.byteLength)}`}
            </span>
            <a
              href={file.download}
              download={file.name}
              className="btn-primary min-h-9 px-3 py-1.5 text-sm no-underline"
            >
              <Download className="size-4" aria-hidden="true" />
              Download
            </a>
          </div>
        </>
      ) : (
        <p className="m-0 text-sm text-mocha">{status}</p>
      )}
    </Dialog>
  )
}

/** The open Agent's file named in the address, in the viewer. */
export function AgentFileViewer() {
  const { agent, search, to } = useWorkspace()
  const router = useRouter()
  const path = search.path
  const agentId = agent?.agent.id
  const found = useResource(
    async (signal) => {
      if (!path || !agentId) return null
      try {
        const { file } = await api<AgentFileResponse>(
          `/api/agents/${encodeURIComponent(agentId)}/files?path=${encodeURIComponent(path)}`,
          { signal },
        )
        return agentFile(agentId, file)
      } catch (cause) {
        if (cause instanceof ApiError && cause.status === 404) return 'gone' as const
        throw cause
      }
    },
    [path, agentId],
  )
  if (!path || !agentId) return null
  const close = () => void router.navigate({ to: '/', search: to({ path: undefined }) })
  const file = found.data && found.data !== 'gone' ? found.data : null
  const status = found.error ? (
    <span role="alert">{errorMessage(found.error)}</span>
  ) : found.data === 'gone' ? (
    <span role="alert">
      {path} is not in {agent.agent.name}’s workspace or uploads, or is no file of theirs to show.
    </span>
  ) : (
    <span role="status">Loading {path}…</span>
  )
  return (
    <FileViewerDialog
      file={file}
      title={file?.name ?? path.split('/').pop() ?? path}
      status={status}
      onClose={close}
    />
  )
}
