import type { Attachment, ContextUse } from '@bazilion/api-types'
import { FileText, Paperclip } from 'lucide-react'
import { memo, type RefObject, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Button } from '../Button'
import { DictationButton } from './Dictation'
import { isImageMime } from './entries'
import { WindowMeter } from './WindowMeter'

const MAX_INPUT_HEIGHT = 200
export const MAX_ATTACHMENTS = 16

/** A file as a base64 attachment; the daemon sends images to the model and stores the rest. */
function fileToAttachment(file: File): Promise<Attachment> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const url = String(reader.result)
      resolve({
        name: file.name,
        data: url.slice(url.indexOf(',') + 1),
        mimeType: file.type || 'application/octet-stream',
      })
    }
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
}

export function encodeFiles(files: FileList | File[]): Promise<Attachment[]> {
  return Promise.all(Array.from(files).map(fileToAttachment))
}

/**
 * Make the field as tall as its text needs at the width it has, up to the most it grows to. It
 * is measured folded to one line. The form around it keeps its height meanwhile: shorter for
 * that moment, it would leave the conversation above taller, and one at its end would be pulled
 * up to fit and left there, a jolt at every key once the field had lines.
 */
function fitToText(element: HTMLTextAreaElement): void {
  const form = element.closest('form')
  const held = form?.style.minHeight ?? ''
  if (form) form.style.minHeight = `${form.offsetHeight}px`
  element.style.height = 'auto'
  element.style.height = `${Math.min(element.scrollHeight, MAX_INPUT_HEIGHT)}px`
  if (form) form.style.minHeight = held
}

/**
 * A picture waiting to be sent, drawn once: its address holds the whole file, and the message box
 * is drawn again at each key typed.
 */
const PendingPicture = memo(function PendingPicture({ attachment }: { attachment: Attachment }) {
  return (
    <img
      src={`data:${attachment.mimeType};base64,${attachment.data}`}
      alt="pending attachment"
      className="h-16 w-16 rounded-md border border-frost object-cover"
    />
  )
})

/** The message box: text, attachments, the edit banner, Send and Stop, and the window meter. */
export function Composer({
  agentName,
  agentId,
  value,
  onChange,
  onSubmit,
  attachments,
  onAddFiles,
  onRemoveAttachment,
  editing,
  onCancelEdit,
  agentBusy,
  tellable = false,
  onQueue,
  onStop,
  inputRef,
  dictation = false,
  context = null,
}: {
  agentName: string
  agentId: string
  value: string
  onChange: (value: string) => void
  onSubmit: () => void
  attachments: Attachment[]
  onAddFiles: (files: FileList | File[]) => void
  onRemoveAttachment: (index: number) => void
  editing: boolean
  onCancelEdit: () => void
  /** The Agent runs a turn: Stop is offered, and what is sent is told to it or waits for it. */
  agentBusy: boolean
  /**
   * The turn is the conversation on screen's: Send tells the Agent at once (BAZ-159), and a
   * second button queues the message for after the turn. Otherwise Send queues it.
   */
  tellable?: boolean
  /** Queue what is typed as a follow-up. */
  onQueue?: () => void
  onStop: () => void
  inputRef: RefObject<HTMLTextAreaElement | null>
  /** A transcription model is ready: the microphone is offered (BAZ-096). */
  dictation?: boolean
  /** How full the model's window is; null before the daemon has said. */
  context?: ContextUse | null
}) {
  const fileInput = useRef<HTMLInputElement | null>(null)
  const [dictationError, setDictationError] = useState<string | null>(null)
  // What the field holds now: words dictated land after what was typed meanwhile.
  const valueRef = useRef(value)
  valueRef.current = value

  // biome-ignore lint/correctness/useExhaustiveDependencies: resize whenever the text, or the placeholder naming the Agent, changes.
  useLayoutEffect(() => {
    if (inputRef.current) fitToText(inputRef.current)
  }, [value, agentName])

  // How many lines a text takes goes by how wide the field is too, and that changes with no key
  // typed: a turn's buttons come and go beside it, the side panel opens, the window is resized.
  // A draft kept the height it had wrapped to, in a field twice as wide since.
  useEffect(() => {
    const element = inputRef.current
    if (!element) return
    let width = element.offsetWidth
    let frame = 0
    const resized = new ResizeObserver(() => {
      if (element.offsetWidth === width) return
      width = element.offsetWidth
      // At the next frame: a size changed inside the call that reports sizes is one the browser
      // cannot report in turn, and says so as an error.
      window.cancelAnimationFrame(frame)
      frame = window.requestAnimationFrame(() => fitToText(element))
    })
    resized.observe(element)
    return () => {
      resized.disconnect()
      window.cancelAnimationFrame(frame)
    }
  }, [inputRef])

  return (
    <>
      {editing && (
        <div className="flex items-center gap-2 border-t border-frost bg-sapphire-glow px-5 py-2 text-[0.85em] text-sapphire-deep">
          <span>Editing your last message: send to replace it.</span>
          <button
            type="button"
            onClick={onCancelEdit}
            className="ml-auto rounded-sm border border-sapphire-light bg-transparent px-2 py-0.5 text-[0.92em] text-sapphire-deep hover:bg-snow"
          >
            Cancel
          </button>
        </div>
      )}

      {attachments.length > 0 && (
        <div className="flex max-h-24 shrink-0 flex-wrap gap-2 overflow-y-auto border-t border-frost bg-ivory px-5 pt-3">
          {attachments.map((attachment, index) =>
            isImageMime(attachment.mimeType) ? (
              // biome-ignore lint/suspicious/noArrayIndexKey: removal is by position.
              <div key={index} className="relative">
                <PendingPicture attachment={attachment} />
                <button
                  type="button"
                  onClick={() => onRemoveAttachment(index)}
                  className="absolute -right-1.5 -top-1.5 flex h-5 w-5 items-center justify-center rounded-full border border-frost bg-snow text-[0.7em] text-mocha hover:border-sapphire hover:text-sapphire"
                  aria-label="remove attachment"
                >
                  ✕
                </button>
              </div>
            ) : (
              <div
                // biome-ignore lint/suspicious/noArrayIndexKey: removal is by position.
                key={index}
                className="flex items-center gap-1.5 rounded-md border border-frost bg-snow px-2 py-1 text-[0.82em] text-mocha"
              >
                <FileText className="size-3.5 shrink-0" aria-hidden="true" />
                <span className="max-w-[160px] truncate">{attachment.name ?? 'file'}</span>
                <button
                  type="button"
                  onClick={() => onRemoveAttachment(index)}
                  className="text-[0.85em] text-mocha hover:text-sapphire"
                  aria-label="remove attachment"
                >
                  ✕
                </button>
              </div>
            ),
          )}
        </div>
      )}

      {/* One row while it holds everything. The field is where a message is written, so it is
          never squeezed to a few words: when what stands beside it would leave it less than its
          share, that goes under it. A working Agent's turn brings up to three buttons, and what
          is written then is told to it, so the field asks for more room while one runs. */}
      <form
        className="flex shrink-0 flex-wrap items-end justify-end gap-2 border-t border-frost bg-ivory px-2.5 py-2"
        onSubmit={(event) => {
          event.preventDefault()
          onSubmit()
        }}
      >
        <input
          ref={fileInput}
          type="file"
          multiple
          className="hidden"
          onChange={(event) => {
            if (event.target.files) onAddFiles(event.target.files)
            event.target.value = ''
          }}
        />
        <div className={`flex min-w-0 grow items-end gap-2 ${agentBusy ? 'basis-96' : 'basis-64'}`}>
          <button
            type="button"
            onClick={() => fileInput.current?.click()}
            title="attach images or files"
            aria-label="attach files"
            className="flex h-10 items-center justify-center [@media(hover:none)]:h-11 rounded-md border-[1.5px] border-frost bg-snow px-3 py-2 text-[1em] text-mocha transition-colors hover:border-sapphire hover:text-sapphire"
          >
            <Paperclip className="size-[18px]" aria-hidden="true" />
          </button>
          {dictation && (
            <DictationButton
              agentName={agentName}
              agentId={agentId}
              onText={(text) => {
                setDictationError(null)
                const typed = valueRef.current
                onChange(typed.trim() ? `${typed.trimEnd()} ${text}` : text)
                inputRef.current?.focus()
              }}
              onError={setDictationError}
            />
          )}
          <textarea
            ref={inputRef}
            // The / shortcut brings the keyboard here.
            data-composer="true"
            rows={1}
            value={value}
            onChange={(event) => onChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault()
                onSubmit()
              }
            }}
            onPaste={(event) => {
              const files = Array.from(event.clipboardData.files)
              if (files.some((file) => isImageMime(file.type))) {
                event.preventDefault()
                onAddFiles(files)
              }
            }}
            placeholder={`Message ${agentName}`}
            title={
              agentBusy && tellable
                ? 'Enter tells the Agent now: it reads it after the step it is at. Shift+Enter adds a line.'
                : 'Enter sends, Shift+Enter adds a line, /help lists commands. Paste or attach files with the paperclip.'
            }
            autoComplete="off"
            aria-label={`Message ${agentName}`}
            className="max-h-[200px] min-h-10 [@media(hover:none)]:min-h-11 min-w-0 flex-1 resize-none overflow-y-auto rounded-md border-[1.5px] border-frost bg-snow px-3 py-2 text-[0.93em] leading-[1.45] text-chocolate outline-none transition-colors focus:border-sapphire focus:shadow-[0_0_0_3px_var(--color-sapphire-glow)]"
          />
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <WindowMeter context={context} className="mx-1 text-xs text-mocha-light" />
          <Button
            variant="primary"
            type="submit"
            className="min-h-10 whitespace-normal text-center [@media(hover:none)]:min-h-11"
            disabled={!value.trim() && attachments.length === 0}
          >
            {agentBusy ? (tellable ? 'Tell now' : 'Queue follow-up') : 'Send'}
          </Button>
          {agentBusy && tellable && onQueue && (
            <Button
              variant="ghost"
              className="min-h-10 whitespace-normal text-center [@media(hover:none)]:min-h-11"
              onClick={onQueue}
              disabled={!value.trim() && attachments.length === 0}
              title="Send it once this turn is over"
            >
              Queue follow-up
            </Button>
          )}
          {agentBusy && (
            <Button
              variant="danger"
              className="min-h-10 [@media(hover:none)]:min-h-11"
              onClick={onStop}
              aria-label="Stop response"
            >
              Stop
            </Button>
          )}
        </div>
        {dictationError && (
          <p role="alert" className="m-0 w-full text-xs text-danger">
            {dictationError}
          </p>
        )}
      </form>
    </>
  )
}
