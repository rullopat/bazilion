// The viewer over the page (BAZ-129, BAZ-139): a file as large as the window, with its kind, its
// size, Download and the browser's full screen, and the files beside it a step away. Its address
// names the file: a saved file (`?shown=`), or a file of the open Agent's by the path it was named
// by (`?path=`), which the daemon finds as the Agent's file tools do, inside its workspace and
// uploads alone. Previous and Next go through the files the page shows around it, in their order:
// a conversation's, or Files' gallery as it is filtered.

import type { AgentFileResponse, AgentResult } from '@bazilion/api-types'
import { useRouter } from '@tanstack/react-router'
import { ChevronLeft, ChevronRight, Download, Maximize, Minimize, X } from 'lucide-react'
import { Dialog as DialogPrimitive } from 'radix-ui'
import {
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { ApiError, api, errorMessage } from '../../lib/api'
import { AGENT_FILE_ATTRIBUTE } from '../../lib/md'
import { useResource } from '../../lib/use-resource'
import type { WorkspaceSearch } from '../../lib/workspace'
import { Button } from '../Button'
import { getDialogFocusRestoreTarget, restoreDialogFocus } from '../Dialog'
import { useWorkspace } from '../workspace/context'
import { FileView } from './FileView'
import { agentFile, formatBytes, kindLabel, savedFile, type ViewedFile } from './viewed-file'

/** On an element that shows a file the viewer can step to: `result:<id>` or `path:<path>`. */
export const VIEWER_ENTRY = 'data-viewer-entry'
/** Beside it, the file's name, for the viewer to say while it finds the file. */
export const VIEWER_NAME = 'data-viewer-name'
/** On the part of the page whose files are stepped through together. */
export const VIEWER_GROUP = 'data-viewer-group'

export const resultEntry = (id: string) => `result:${id}`
export const pathEntry = (path: string) => `path:${path}`

/**
 * The files of the group that shows `entry`, in the page's order, each once; null when none does
 * (a file opened by its address alone). A path a reply names is one too.
 */
export function entriesAround(entry: string, root: ParentNode): string[] | null {
  for (const group of root.querySelectorAll(`[${VIEWER_GROUP}]`)) {
    const found: string[] = []
    for (const element of group.querySelectorAll(`[${VIEWER_ENTRY}], a[${AGENT_FILE_ATTRIBUTE}]`)) {
      const path = element.getAttribute(AGENT_FILE_ATTRIBUTE)
      const id = element.getAttribute(VIEWER_ENTRY) ?? (path ? pathEntry(path) : null)
      if (id && !found.includes(id)) found.push(id)
    }
    if (found.includes(entry)) return found
  }
  return null
}

type Place = { index: number; count: number }

/** Where `entry` is among the files around it, or null where the page shows none around it. */
function placeOf(entry: string): Place | null {
  const around = entriesAround(entry, document)
  return around ? { index: around.indexOf(entry), count: around.length } : null
}

/** The place as it was when it is the same, so that nothing is drawn again for it. */
function samePlace(was: Place | null, now: Place | null): Place | null {
  return was && now && was.index === now.index && was.count === now.count ? was : now
}

/** The name the page gives `entry`, before the file is found. */
function nameOf(entry: string): string | null {
  return (
    document
      .querySelector(`[${VIEWER_GROUP}] [${VIEWER_ENTRY}="${CSS.escape(entry)}"][${VIEWER_NAME}]`)
      ?.getAttribute(VIEWER_NAME) ?? null
  )
}

/**
 * What to focus for `entry` on the page: the link or button of its tile (the tile itself, when it
 * is one), or the link to it; none out of sight (a gallery a narrow window hides).
 */
function focusOf(entry: string): HTMLElement | null {
  const path = entry.startsWith('path:') ? entry.slice('path:'.length) : null
  for (const group of document.querySelectorAll(`[${VIEWER_GROUP}]`)) {
    const tile = group.querySelector<HTMLElement>(`[${VIEWER_ENTRY}="${CSS.escape(entry)}"]`)
    const target =
      (tile?.matches('a[href], button')
        ? tile
        : tile?.querySelector<HTMLElement>('a[href], button')) ??
      (path
        ? group.querySelector<HTMLElement>(`a[${AGENT_FILE_ATTRIBUTE}="${CSS.escape(path)}"]`)
        : null)
    if (target && target.getClientRects().length > 0) return target
  }
  return null
}

const useBrowserLayoutEffect = typeof document === 'undefined' ? useEffect : useLayoutEffect

/** Arrows a part of the file uses itself: a field, a player, or a box scrolled sideways. */
function arrowsAreTheFiles(target: EventTarget | null, viewer: Element | null): boolean {
  if (!(target instanceof Element)) return false
  if (target.closest('input, textarea, select, [contenteditable], video, audio')) return true
  for (let at: Element | null = target; at && at !== viewer; at = at.parentElement) {
    const overflow = getComputedStyle(at).overflowX
    if ((overflow === 'auto' || overflow === 'scroll') && at.scrollWidth > at.clientWidth + 1)
      return true
  }
  return false
}

export function FileViewerDialog({
  file,
  title,
  status,
  failed = false,
  onClose,
  place,
  onStep,
  returnTo,
}: {
  /** Null while it is found, or when it cannot be. */
  file: ViewedFile | null
  title: string
  /** Said instead of the file while there is none. */
  status?: ReactNode
  /** There is none to find: gone, or not to be had. */
  failed?: boolean
  onClose: () => void
  /** Where it is among the files around it, when the page shows them. */
  place?: { index: number; count: number } | null
  /** Go to the file `by` steps away. */
  onStep?: (by: -1 | 1) => void
  /** Where focus goes at closing, if not back to what opened it (the file stepped to). */
  returnTo?: () => HTMLElement | null
}) {
  const content = useRef<HTMLDivElement | null>(null)
  const opener = useRef<ReturnType<typeof getDialogFocusRestoreTarget>>(null)
  useBrowserLayoutEffect(() => {
    opener.current = getDialogFocusRestoreTarget(document)
  }, [])
  const [canFill, setCanFill] = useState(false)
  const [filling, setFilling] = useState(false)
  // The element that fills the screen, while it is this viewer: the portal it is drawn in comes
  // after this effect, and is gone before its cleanup.
  const filled = useRef<Element | null>(null)
  useEffect(() => {
    setCanFill(document.fullscreenEnabled === true)
    const changed = () => {
      const ours = content.current !== null && document.fullscreenElement === content.current
      filled.current = ours ? content.current : null
      setFilling(ours)
    }
    document.addEventListener('fullscreenchange', changed)
    return () => {
      document.removeEventListener('fullscreenchange', changed)
      // Closed while it filled the screen: the screen is the page's again.
      if (filled.current && document.fullscreenElement === filled.current)
        void document.exitFullscreen().catch(() => {})
    }
  }, [])
  const fillScreen = () => {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {})
    else void content.current?.requestFullscreen().catch(() => {})
  }

  const hasPrevious = Boolean(onStep && place && place.index > 0)
  const hasNext = Boolean(onStep && place && place.index < place.count - 1)
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)
      return
    const by = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0
    if (by === 0 || !onStep || (by < 0 ? !hasPrevious : !hasNext)) return
    if (arrowsAreTheFiles(event.target, content.current)) return
    event.preventDefault()
    onStep(by)
  }

  const step = 'min-h-9 gap-1 px-2.5 py-1.5 text-sm'
  return (
    <DialogPrimitive.Root
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-chocolate/45 backdrop-blur-[2px] data-[state=open]:animate-in data-[state=open]:fade-in-0" />
        <DialogPrimitive.Content
          ref={content}
          onKeyDown={onKeyDown}
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            restoreDialogFocus(returnTo?.() ?? opener.current, document)
          }}
          className="fixed inset-0 z-50 flex flex-col gap-2 bg-snow p-2 text-chocolate shadow-baziu-lg outline-none data-[state=open]:animate-in data-[state=open]:fade-in-0 sm:inset-3 sm:gap-3 sm:rounded-[16px] sm:border sm:border-frost sm:p-4 [&:fullscreen]:rounded-none"
        >
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
            <div className="min-w-0 flex-1 basis-48">
              <DialogPrimitive.Title className="m-0 truncate font-body text-base font-semibold text-foreground">
                {title}
              </DialogPrimitive.Title>
              <DialogPrimitive.Description className="m-0 truncate text-xs text-mocha">
                {file
                  ? `${kindLabel(file.mimeType, file.name)}${
                      file.byteLength === undefined ? '' : ` · ${formatBytes(file.byteLength)}`
                    }`
                  : failed
                    ? 'Not shown'
                    : 'Finding the file'}
              </DialogPrimitive.Description>
            </div>
            {place && place.count > 1 && onStep && (
              <nav aria-label="Files around it" className="flex items-center gap-1">
                <Button
                  variant="ghost"
                  className={step}
                  disabled={!hasPrevious}
                  onClick={() => onStep(-1)}
                >
                  <ChevronLeft className="size-4" aria-hidden="true" />
                  Previous
                </Button>
                <span className="whitespace-nowrap px-1 text-xs text-mocha" aria-live="polite">
                  {place.index + 1} of {place.count}
                </span>
                <Button
                  variant="ghost"
                  className={step}
                  disabled={!hasNext}
                  onClick={() => onStep(1)}
                >
                  Next
                  <ChevronRight className="size-4" aria-hidden="true" />
                </Button>
              </nav>
            )}
            {canFill && (
              <Button
                variant="ghost"
                className="min-h-9 px-2.5 py-1.5"
                aria-label={filling ? 'Leave full screen' : 'Full screen'}
                title={filling ? 'Leave full screen' : 'Full screen'}
                onClick={fillScreen}
              >
                {filling ? (
                  <Minimize className="size-4" aria-hidden="true" />
                ) : (
                  <Maximize className="size-4" aria-hidden="true" />
                )}
              </Button>
            )}
            {file && (
              <a
                href={file.download}
                download={file.name}
                className="btn-primary min-h-9 px-3 py-1.5 text-sm no-underline"
              >
                <Download className="size-4" aria-hidden="true" />
                Download
              </a>
            )}
            <DialogPrimitive.Close
              aria-label="Close"
              className="inline-flex size-9 items-center justify-center rounded-lg text-mocha hover:bg-ivory hover:text-sapphire"
            >
              <X className="size-4" aria-hidden="true" />
            </DialogPrimitive.Close>
          </div>
          <div className="flex min-h-0 flex-1 flex-col">
            {file ? (
              <FileView file={file} fill />
            ) : (
              <p className="m-0 text-sm text-mocha">{status}</p>
            )}
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}

/** What was found for the file asked for, named by the file it was asked for. */
type Found = { asked: string; file: ViewedFile | null; gone: boolean; error: string | null }

/**
 * The file the address names, in the viewer: a saved file, or one of the open Agent's. Opened
 * from the page, it closes by going back, so that Back after Close leaves the page; opened by its
 * address alone, by taking the file out of the address.
 */
export function WorkspaceFileViewer() {
  const { agent, search, to } = useWorkspace()
  const router = useRouter()
  const shown = search.shown
  const path = shown ? undefined : search.path
  const agentId = agent?.agent.id
  const entry = shown ? resultEntry(shown) : path && agentId ? pathEntry(path) : null
  // A saved file's key, or an Agent's file's (viewed-file.ts): what was found is shown only while
  // it is the file asked for, as the last one is still there at a step.
  const expected = shown ? `result:${shown}` : agentId && path ? `agent:${agentId}:${path}` : ''
  const found = useResource<Found | null>(
    async (signal) => {
      if (!expected) return null
      try {
        if (shown) {
          const { result } = await api<{ result: AgentResult }>(
            `/api/results/${encodeURIComponent(shown)}`,
            { signal },
          )
          return { asked: expected, file: savedFile(result), gone: false, error: null }
        }
        const { file } = await api<AgentFileResponse>(
          `/api/agents/${encodeURIComponent(agentId ?? '')}/files?path=${encodeURIComponent(path ?? '')}`,
          { signal },
        )
        return { asked: expected, file: agentFile(agentId ?? '', file), gone: false, error: null }
      } catch (cause) {
        if (signal.aborted) throw cause
        const gone = cause instanceof ApiError && cause.status === 404
        return { asked: expected, file: null, gone, error: gone ? null : errorMessage(cause) }
      }
    },
    [expected],
  )

  // Where it is among the files the page shows, read again as it moves and as files arrive.
  const [place, setPlace] = useState<Place | null>(null)
  // Its name as the page gives it, said while the file is found.
  const [named, setNamed] = useState<string | null>(null)
  useEffect(() => {
    if (!entry) {
      setPlace(null)
      setNamed(null)
      return
    }
    const read = () => {
      setPlace((was) => samePlace(was, placeOf(entry)))
      setNamed(nameOf(entry))
    }
    read()
    let frame = 0
    const watch = new MutationObserver(() => {
      if (frame === 0)
        frame = requestAnimationFrame(() => {
          frame = 0
          read()
        })
    })
    for (const group of document.querySelectorAll(`[${VIEWER_GROUP}]`))
      watch.observe(group, { childList: true, subtree: true })
    return () => {
      watch.disconnect()
      cancelAnimationFrame(frame)
    }
  }, [entry])
  // The file the last step went to: a key pressed again before the address has followed goes on
  // from there, not from the file before it.
  const latest = useRef(entry)
  // The file it opened on (the viewer stays in the page while it is closed): focus goes back to
  // what opened it unless it stepped from there.
  const opened = useRef(entry)
  // Whether the page opened it, so that the entry before it in the history is the page without it.
  const openedHere = useRef(false)
  // The file before, undefined before the first: a file there at the start came by its address.
  const before = useRef<string | null | undefined>(undefined)
  // The steps on their way to the address: their arrival is no news; any other file is.
  const pending = useRef<string[]>([])
  useEffect(() => {
    const was = before.current
    before.current = entry
    // Closed: kept for focus, which Radix gives back after the viewer has gone.
    if (!entry) return
    const at = pending.current.indexOf(entry)
    if (at >= 0) {
      pending.current = pending.current.slice(at + 1)
      return
    }
    // Opened, or sent to another file by the page: it starts again from there.
    openedHere.current = was === null
    pending.current = []
    latest.current = entry
    opened.current = entry
  }, [entry])
  const onStep = useCallback(
    (by: -1 | 1) => {
      const from = latest.current
      if (!from) return
      const around = entriesAround(from, document)
      const next = around?.[around.indexOf(from) + by]
      if (!next) return
      latest.current = next
      pending.current.push(next)
      setPlace((was) => samePlace(was, placeOf(next)))
      setNamed(nameOf(next))
      const value = next.slice(next.indexOf(':') + 1)
      const target = next.startsWith('result:')
        ? to({ shown: value, path: undefined })
        : to({ path: value, shown: undefined })
      void router.navigate({ to: '/', search: target, replace: true })
    },
    [router, to],
  )

  if (!entry) return null
  const close = () => {
    const last = latest.current
    // In Files the gallery's choice goes to the file shown last.
    const chosen =
      search.view === 'files' && last && last !== opened.current && last.startsWith('result:')
        ? { result: last.slice('result:'.length) }
        : null
    if (openedHere.current && !chosen) {
      router.history.back()
      return
    }
    void router.navigate({
      to: '/',
      search: to({ path: undefined, shown: undefined, ...chosen }),
      replace: true,
    })
  }
  const outcome = found.data?.asked === expected ? found.data : null
  const file = outcome?.file ?? null
  const name = shown ? (named ?? 'This saved file') : (path?.split('/').pop() ?? path ?? '')
  const status = outcome?.error ? (
    <span role="alert">{outcome.error}</span>
  ) : outcome?.gone ? (
    <span role="alert">
      {shown
        ? 'This saved file is unavailable (it may have been deleted).'
        : `${path} is not in ${agent?.agent.name ?? 'the Agent'}’s workspace or uploads, or is no file of theirs to show.`}
    </span>
  ) : (
    <span role="status">Loading {shown ? 'the file' : path}…</span>
  )
  return (
    <FileViewerDialog
      file={file}
      title={file?.name ?? name}
      status={status}
      failed={Boolean(outcome && !outcome.file)}
      onClose={close}
      place={place}
      onStep={onStep}
      returnTo={() => {
        const last = latest.current
        if (!last || last === opened.current) return null
        // Back undid the steps with the opening: Files has the file it opened on chosen again.
        const now = router.state.location.search as WorkspaceSearch
        if (now.view === 'files' && `result:${now.result}` !== last) return null
        return focusOf(last)
      }}
    />
  )
}
