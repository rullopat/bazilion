// The one Markdown editor (BAZ-130), wherever Markdown is written: About you, a Team's notes, its
// memory notes, a skill's SKILL.md and an Agent template's files. It edits the Markdown itself
// (CodeMirror, loaded the first time a page shows the editor), with a toolbar, Write, Split and
// Preview, and an outline of the headings. The preview is drawn as chat messages are.

import {
  Bold,
  Code,
  Heading,
  Italic,
  Link,
  List,
  ListChecks,
  ListOrdered,
  ListTree,
  TextQuote,
} from 'lucide-react'
import { DropdownMenu } from 'radix-ui'
import {
  type CSSProperties,
  type KeyboardEvent,
  memo,
  type ReactNode,
  useCallback,
  useDeferredValue,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react'
import { renderMd } from '../../lib/md'
import { useHydrated } from '../../lib/use-resource'
import { cn } from '../../lib/utils'
import { Segmented } from '../Segmented'
import { Problem } from './form'
import type { Heading as Outlined } from './markdown-editor/commands'
import type { Action, MarkdownView } from './markdown-editor/editor'

type EditorModule = typeof import('./markdown-editor/editor')

let editorModule: Promise<EditorModule> | null = null

function loadEditor(): Promise<EditorModule> {
  // The browser's alone: the server's build of the page holds no CodeMirror, which the published
  // package does not install.
  if (import.meta.env.SSR) {
    return Promise.reject(new Error('The editor runs in the browser'))
  } else {
    editorModule ??= import('./markdown-editor/editor')
    // A failed load (the network went) is tried again by the next editor.
    editorModule.catch(() => {
      editorModule = null
    })
    return editorModule
  }
}

type Mode = 'write' | 'split' | 'preview'

const MODES: ReadonlyArray<{ id: Mode; label: string }> = [
  { id: 'write', label: 'Write' },
  { id: 'split', label: 'Split' },
  { id: 'preview', label: 'Preview' },
]

/** The shortcut's key as this machine's keyboard has it: known once the page runs. */
function useModifier(): string {
  const [modifier, setModifier] = useState('Ctrl+')
  useEffect(() => setModifier(/Mac|iPhone|iPad/.test(navigator.userAgent) ? '⌘' : 'Ctrl+'), [])
  return modifier
}

/** Markdown's deepest heading, `######`. */
const DEEPEST_HEADING = 6

const TOOLS: ReadonlyArray<{
  action: Action
  label: string
  icon: typeof Bold
  keys?: string
}> = [
  { action: 'heading', label: 'Heading', icon: Heading },
  { action: 'bold', label: 'Bold', icon: Bold, keys: 'B' },
  { action: 'italic', label: 'Italic', icon: Italic, keys: 'I' },
  { action: 'bullet', label: 'Bulleted list', icon: List },
  { action: 'number', label: 'Numbered list', icon: ListOrdered },
  { action: 'task', label: 'Checklist', icon: ListChecks },
  { action: 'link', label: 'Link', icon: Link, keys: 'K' },
  { action: 'quote', label: 'Quote', icon: TextQuote },
  { action: 'code', label: 'Code', icon: Code },
]

const LABEL = 'm-0 text-sm font-semibold text-foreground'
const HINT = 'mt-1 block text-xs text-muted-foreground'
const LINE_HEIGHT = 1.6

/** A heading's words without their marks, to find the heading the preview drew for it. */
function words(text: string): string {
  return text
    .replace(/\]\([^)]*\)/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, '')
    .toLowerCase()
}

/**
 * The heading the preview drew for the outline's `index`th: the one with its words, as many times
 * on as the outline has them before it. A heading written as HTML, or front matter, is one the
 * outline does not list, so its place in the outline is the last resort.
 */
function drawnHeading(
  preview: HTMLElement | null,
  headings: readonly Outlined[],
  index: number,
): Element | undefined {
  const drawn = [...(preview?.querySelectorAll('h1, h2, h3, h4, h5, h6') ?? [])]
  const wanted = words(headings[index]?.text ?? '')
  const before = headings.slice(0, index).filter((other) => words(other.text) === wanted).length
  const same = drawn.filter((element) => words(element.textContent ?? '') === wanted)
  return same[before] ?? drawn[index]
}

export function MarkdownEditor({
  label,
  hideLabel = false,
  value,
  onChange,
  placeholder,
  hint,
  problem,
  rows = 12,
  disabled = false,
  autoFocus = false,
}: {
  label: string
  /** The label is said to assistive technology alone: the page around names the text already. */
  hideLabel?: boolean
  value: string
  onChange: (value: string) => void
  placeholder?: string
  hint?: ReactNode
  problem?: string
  /** How many lines the empty editor shows; it grows with the text. */
  rows?: number
  disabled?: boolean
  autoFocus?: boolean
}) {
  const id = useId()
  const labelId = `${id}-label`
  const textId = `${id}-text`
  const hintId = `${id}-hint`
  const problemId = `${id}-problem`
  const host = useRef<HTMLDivElement | null>(null)
  const preview = useRef<HTMLDivElement | null>(null)
  const [view, setView] = useState<MarkdownView | null>(null)
  const [failed, setFailed] = useState(false)
  const [mode, setMode] = useState<Mode>('write')
  const hydrated = useHydrated()

  // Made again when a hint or a problem comes or goes, not when its words change (a hint that
  // counts what is typed changes at every key).
  const hinted = Boolean(hint)
  const invalid = Boolean(problem)
  const attributes = useMemo(() => {
    const described = [hinted ? hintId : null, invalid ? problemId : null].filter(Boolean)
    return {
      id: textId,
      'aria-labelledby': labelId,
      ...(described.length > 0 ? { 'aria-describedby': described.join(' ') } : {}),
      ...(invalid ? { 'aria-invalid': 'true' } : {}),
      ...(disabled ? { 'aria-disabled': 'true' } : {}),
    }
  }, [hinted, invalid, disabled, hintId, problemId, textId, labelId])

  // What the editor starts from when its code arrives, and where what is typed goes.
  const latest = useRef({ value, onChange, disabled, attributes, placeholder, autoFocus })
  latest.current = { value, onChange, disabled, attributes, placeholder, autoFocus }

  useEffect(() => {
    let live = true
    let made: MarkdownView | null = null
    loadEditor()
      .then((module) => {
        const parent = host.current
        if (!live || !parent) return
        const start = latest.current
        made = module.createEditor(parent, {
          text: start.value,
          onChange: (text) => latest.current.onChange(text),
          attributes: start.attributes,
          placeholder: start.placeholder,
          disabled: start.disabled,
        })
        if (start.autoFocus) made.focus()
        setView(made)
      })
      // Said, so that a fault in the editor's own code, loading it or making it, does not pass
      // for a plain text box.
      .catch((cause: unknown) => {
        console.error('The Markdown editor could not be loaded:', cause)
        if (live) setFailed(true)
      })
    return () => {
      live = false
      made?.destroy()
    }
  }, [])

  useEffect(() => view?.setText(value), [view, value])
  useEffect(() => view?.setDisabled(disabled), [view, disabled])
  useEffect(() => view?.setAttributes(attributes), [view, attributes])

  // The preview follows the text a moment behind the keys, so typing never waits for it; with no
  // preview shown, it is not drawn again at all.
  const shown = useDeferredValue(mode === 'write' ? '' : value)
  const rendered = useMemo(
    () => (mode === 'write' ? '' : renderMd(shown, hydrated)),
    [mode, shown, hydrated],
  )

  // The toolbar and the outline are drawn again when the editor loads or the view changes, not
  // at every key.
  const onAction = useCallback((action: Action) => view?.run(action), [view])
  const goTo = useCallback(
    (headings: readonly Outlined[], index: number) => {
      if (mode === 'preview') {
        drawnHeading(preview.current, headings, index)?.scrollIntoView({ block: 'start' })
      } else {
        const heading = headings[index]
        if (heading) view?.goTo(heading.from)
      }
    },
    [mode, view],
  )

  const height = { '--markdown-editor-height': `${rows * LINE_HEIGHT}em` } as CSSProperties

  return (
    <div>
      <span id={labelId} className={cn(LABEL, 'block', hideLabel && 'sr-only')}>
        {label}
      </span>
      {failed ? (
        // Without its code (the network went), the text is still there to write.
        <textarea
          aria-labelledby={labelId}
          aria-describedby={attributes['aria-describedby']}
          aria-invalid={problem ? true : undefined}
          value={value}
          rows={rows}
          disabled={disabled}
          spellCheck={false}
          placeholder={placeholder ?? ''}
          onChange={(event) => onChange(event.target.value)}
          className="mt-1.5 w-full font-mono text-[0.9em]"
        />
      ) : (
        <div
          data-markdown-editor=""
          className={cn(
            'mt-1.5 rounded-[var(--radius-md)] border border-frost transition-[border-color,box-shadow]',
            'focus-within:border-sapphire focus-within:shadow-[0_0_0_3px_var(--color-sapphire-glow)]',
            problem && 'border-warning',
          )}
        >
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-frost px-1.5 py-1">
            {/* The text it formats is named once it is there: the editor's code makes it. */}
            <Toolbar
              label="Formatting"
              controls={view ? textId : undefined}
              disabled={!view || disabled || mode === 'preview'}
              onAction={onAction}
            />
            <div className="ml-auto flex items-center gap-1.5">
              <Outline view={view} onPick={goTo} />
              <Segmented label="Show as" value={mode} options={MODES} onChange={setMode} />
            </div>
          </div>
          {/* Split shows both where the editor has room for two columns, the text alone elsewhere:
              on a phone, and in a narrow side panel. */}
          <div className={cn('@container', mode === 'split' && 'grid @2xl:grid-cols-2')}>
            <div
              style={height}
              className={cn('min-w-0 rounded-b-[inherit]', mode === 'preview' && 'hidden')}
            >
              {!view && (
                <p role="status" className="m-0 px-3 py-2.5 text-sm text-muted-foreground">
                  Opening the editor…
                </p>
              )}
              <div ref={host} className="rounded-b-[inherit]" />
            </div>
            {mode !== 'write' && (
              <section
                ref={preview}
                aria-label="Preview"
                className={cn(
                  'min-w-0 px-4 py-3',
                  mode === 'split' && 'hidden border-l border-frost @2xl:block',
                )}
                style={{ minHeight: `${rows * LINE_HEIGHT}em` }}
              >
                {shown.trim() === '' ? (
                  <p className="m-0 text-sm text-muted-foreground">Nothing written yet.</p>
                ) : (
                  <div
                    className="md-content leading-[1.6] text-chocolate"
                    // biome-ignore lint/security/noDangerouslySetInnerHtml: marked output sanitized by DOMPurify.
                    dangerouslySetInnerHTML={{ __html: rendered }}
                  />
                )}
              </section>
            )}
          </div>
        </div>
      )}
      {hint && (
        <span id={hintId} className={HINT}>
          {hint}
        </span>
      )}
      {problem && (
        <span id={problemId}>
          <Problem>{problem}</Problem>
        </span>
      )}
    </div>
  )
}

/**
 * The formatting buttons: one stop for Tab, the arrow keys move along them (as a toolbar does).
 * A click leaves the focus in the text, where the words are.
 */
const Toolbar = memo(function Toolbar({
  label,
  controls,
  disabled,
  onAction,
}: {
  label: string
  controls: string | undefined
  disabled: boolean
  onAction: (action: Action) => void
}) {
  const [current, setCurrent] = useState(0)
  const buttons = useRef<(HTMLButtonElement | null)[]>([])
  const keys = useModifier()
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const last = TOOLS.length - 1
    const next =
      event.key === 'ArrowRight'
        ? current === last
          ? 0
          : current + 1
        : event.key === 'ArrowLeft'
          ? current === 0
            ? last
            : current - 1
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? last
              : null
    if (next === null) return
    event.preventDefault()
    setCurrent(next)
    buttons.current[next]?.focus()
  }
  return (
    <div
      role="toolbar"
      aria-label={label}
      aria-controls={controls}
      onKeyDown={onKeyDown}
      className="flex flex-wrap items-center gap-0.5"
    >
      {TOOLS.map((tool, index) => {
        const Icon = tool.icon
        const name = tool.keys ? `${tool.label} (${keys}${tool.keys})` : tool.label
        return (
          <button
            key={tool.action}
            ref={(node) => {
              buttons.current[index] = node
            }}
            type="button"
            aria-label={name}
            title={name}
            disabled={disabled}
            tabIndex={index === current ? 0 : -1}
            onFocus={() => setCurrent(index)}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => onAction(tool.action)}
            className="unstyled inline-flex size-8 items-center justify-center rounded-lg text-mocha transition-colors hover:bg-ivory hover:text-foreground disabled:opacity-50"
          >
            <Icon className="size-4" aria-hidden="true" />
          </button>
        )
      })}
    </div>
  )
})

/** The headings, to jump to one: read when the list opens, not at every key. */
const Outline = memo(function Outline({
  view,
  onPick,
}: {
  view: MarkdownView | null
  onPick: (headings: readonly Outlined[], index: number) => void
}) {
  const [headings, setHeadings] = useState<Outlined[]>([])
  const picked = useRef(false)
  const trigger = useRef<HTMLButtonElement | null>(null)
  const shallowest = headings.reduce(
    (least, heading) => Math.min(least, heading.level),
    DEEPEST_HEADING,
  )
  return (
    <DropdownMenu.Root
      onOpenChange={(open) => {
        if (open) setHeadings(view?.headings() ?? [])
      }}
    >
      <DropdownMenu.Trigger
        ref={trigger}
        disabled={!view}
        aria-label="Outline: jump to a heading"
        title="Outline"
        className="inline-flex size-8 items-center justify-center rounded-lg text-mocha transition-colors hover:bg-ivory hover:text-foreground disabled:opacity-50 data-[state=open]:bg-ivory data-[state=open]:text-foreground"
      >
        <ListTree className="size-4" aria-hidden="true" />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={6}
          onCloseAutoFocus={(event) => {
            // A picked heading has the focus in the text; otherwise it goes back to the button.
            event.preventDefault()
            if (!picked.current) trigger.current?.focus()
            picked.current = false
          }}
          className="z-50 max-h-[min(24rem,70dvh)] min-w-[14rem] max-w-[min(28rem,calc(100vw-1.5rem))] overflow-y-auto rounded-xl border border-border bg-popover p-1.5 text-popover-foreground shadow-baziu-lg"
        >
          {headings.length === 0 ? (
            <p className="m-0 px-2.5 py-2 text-sm text-muted-foreground">
              No headings yet. A line that starts with # is one.
            </p>
          ) : (
            headings.map((heading, index) => (
              <DropdownMenu.Item
                key={`${heading.from}`}
                onSelect={() => {
                  picked.current = true
                  // After the menu has let go of the focus.
                  requestAnimationFrame(() => onPick(headings, index))
                }}
                className="block w-full cursor-pointer truncate rounded-lg px-2.5 py-1.5 text-left text-sm text-foreground outline-none data-[highlighted]:bg-accent"
                style={{ paddingLeft: `${0.625 + (heading.level - shallowest) * 0.875}rem` }}
              >
                <span className={heading.level === shallowest ? 'font-semibold' : undefined}>
                  {heading.text || 'Untitled heading'}
                </span>
              </DropdownMenu.Item>
            ))
          )}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
})
