// The Markdown editor's text box (BAZ-130): CodeMirror 6 editing the Markdown itself, so what is
// saved is what was typed. Loaded by `MarkdownEditor` the first time a page shows one, in the
// browser only.

import {
  defaultKeymap,
  history,
  historyKeymap,
  indentLess,
  indentMore,
  simplifySelection,
} from '@codemirror/commands'
import { markdownKeymap, markdownLanguage, pasteURLAsLink } from '@codemirror/lang-markdown'
import { ensureSyntaxTree, HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { closeSearchPanel, search, searchKeymap } from '@codemirror/search'
import {
  Compartment,
  EditorSelection,
  EditorState,
  Prec,
  type StateCommand,
} from '@codemirror/state'
import { EditorView, keymap, placeholder } from '@codemirror/view'
import { tags } from '@lezer/highlight'
import {
  cycleHeading,
  type Heading,
  headingsOf,
  indentListItem,
  insertLink,
  outdentListItem,
  toggleInline,
  toggleList,
  toggleQuote,
} from './commands'
import { escapeIsTheEditors, HOLDS_ESCAPE } from './escape'

export type Action =
  | 'heading'
  | 'bold'
  | 'italic'
  | 'bullet'
  | 'number'
  | 'task'
  | 'link'
  | 'quote'
  | 'code'

const ACTIONS: Record<Action, StateCommand> = {
  heading: cycleHeading,
  bold: toggleInline('bold'),
  italic: toggleInline('italic'),
  bullet: toggleList('bullet'),
  number: toggleList('number'),
  task: toggleList('task'),
  link: insertLink,
  quote: toggleQuote,
  code: toggleInline('code'),
}

/** The keys the toolbar's actions have; Enter goes on with a list (the Markdown keymap). */
const FORMATTING = keymap.of([
  { key: 'Mod-b', run: ACTIONS.bold },
  { key: 'Mod-i', run: ACTIONS.italic },
  { key: 'Mod-k', run: ACTIONS.link },
  { key: 'Tab', run: indentListItem, shift: outdentListItem },
  { key: 'Tab', run: indentMore, shift: indentLess },
])

/** The page's palette, so the editor follows the light and the dark theme as they change. */
const THEME = EditorView.theme({
  '&': {
    color: 'var(--color-chocolate)',
    backgroundColor: 'color-mix(in srgb, var(--color-snow) 82%, var(--color-ivory))',
    borderRadius: 'inherit',
    transition: 'background-color 0.2s',
  },
  // Marked as the page's fields are, the moment the focus comes: CodeMirror's own class follows it
  // a moment later.
  '&.cm-focused': { outline: 'none' },
  '&:focus-within': { backgroundColor: 'var(--color-snow)' },
  '.cm-scroller': { fontFamily: 'var(--font-mono)', fontSize: '0.9em', lineHeight: '1.6' },
  // A theme's rules come after the base theme's, as specific: these replace its light ones.
  '.cm-content': {
    minHeight: 'var(--markdown-editor-height)',
    padding: '0.58rem 0',
    caretColor: 'var(--color-chocolate)',
  },
  '.cm-line': { padding: '0 0.8rem' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--color-chocolate)' },
  '.cm-placeholder': { color: 'var(--color-mocha-light)' },
  '.cm-panels': { backgroundColor: 'var(--color-ivory)', color: 'var(--color-chocolate)' },
  '.cm-panels-top': { borderBottom: '1px solid var(--color-frost)' },
  '.cm-searchMatch': { backgroundColor: 'var(--color-sapphire-glow)' },
  '.cm-searchMatch-selected': {
    backgroundColor: 'color-mix(in srgb, var(--color-sapphire) 30%, transparent)',
  },
  // The page styles every field and label in a form; the find panel's are small and in a row.
  '.cm-panel.cm-search': {
    padding: '0.4rem 2.2rem 0.4rem 0.6rem',
    fontFamily: 'var(--font-body)',
    fontSize: '0.85rem',
    '& input.cm-textfield': {
      display: 'inline-block',
      width: '12rem',
      maxWidth: '100%',
      minHeight: '0',
      padding: '0.2rem 0.5rem',
      fontSize: '0.85rem',
    },
    '& label': {
      display: 'inline-flex',
      alignItems: 'center',
      margin: '0.2rem 0.6rem 0.2rem 0',
      fontSize: '0.8rem',
      color: 'var(--color-mocha)',
    },
    '& .cm-button': {
      margin: '0.2rem 0.4rem 0.2rem 0',
      padding: '0.15rem 0.6rem',
      border: '1px solid var(--color-frost)',
      borderRadius: '6px',
      backgroundColor: 'var(--color-snow)',
      backgroundImage: 'none',
      color: 'var(--color-chocolate)',
      fontSize: '0.8rem',
    },
    '& [name=close]': {
      top: '0.35rem',
      right: '0.6rem',
      color: 'var(--color-mocha)',
      fontSize: '1.1rem',
    },
  },
})

/** Markdown as it is written, marked as it reads: headings, emphasis, links, code, quotes. */
const MARKS = HighlightStyle.define([
  { tag: tags.heading1, fontWeight: '700', fontSize: '1.15em' },
  { tag: tags.heading, fontWeight: '700' },
  { tag: tags.strong, fontWeight: '700' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.strikethrough, textDecoration: 'line-through' },
  { tag: tags.link, color: 'var(--color-sapphire)' },
  { tag: tags.url, color: 'var(--color-sapphire)', textDecoration: 'underline' },
  { tag: tags.monospace, backgroundColor: 'var(--color-ivory)', borderRadius: '3px' },
  { tag: tags.quote, color: 'var(--color-mocha)', fontStyle: 'italic' },
  {
    tag: [tags.processingInstruction, tags.contentSeparator, tags.meta, tags.labelName],
    color: 'var(--color-mocha)',
  },
])

/** The find panel's words, written as the rest of the page writes them. */
const PHRASES = EditorState.phrases.of({
  Find: 'Find',
  Replace: 'Replace with',
  next: 'Next',
  previous: 'Previous',
  all: 'All',
  'match case': 'Match case',
  'by word': 'Whole words',
  regexp: 'Regular expression',
  replace: 'Replace',
  'replace all': 'Replace all',
  close: 'Close',
})

/** Keys that leave Escape's hold on Tab in place: Tab itself, and the modifiers. */
const KEEPS_TAB_FREE = new Set(['Tab', 'Shift', 'Control', 'Alt', 'Meta', 'CapsLock'])

export interface EditorOptions {
  text: string
  onChange: (text: string) => void
  /** The content's own attributes: its id, its label and description, whether it is invalid. */
  attributes: Record<string, string>
  placeholder?: string
  disabled: boolean
}

export interface MarkdownView {
  /** Show `text`, unless it is what the editor holds (what was just typed). */
  setText(text: string): void
  setDisabled(disabled: boolean): void
  setAttributes(attributes: Record<string, string>): void
  run(action: Action): void
  headings(): Heading[]
  /** Put the cursor at the end of the line at `from`, in view. */
  goTo(from: number): void
  focus(): void
  destroy(): void
}

export function createEditor(parent: HTMLElement, options: EditorOptions): MarkdownView {
  const access = new Compartment()
  const described = new Compartment()
  let disabled = options.disabled
  let attributes = options.attributes

  const editable = (off: boolean) => [EditorState.readOnly.of(off), EditorView.editable.of(!off)]
  const stateOf = (text: string) =>
    EditorState.create({
      doc: text,
      extensions: [
        history(),
        EditorView.lineWrapping,
        // GitHub's Markdown, without `markdown()`, which brings HTML, CSS and JavaScript along to
        // mark HTML inside the text: a page loads several times the editor for that.
        markdownLanguage,
        Prec.high(keymap.of(markdownKeymap)),
        pasteURLAsLink,
        syntaxHighlighting(MARKS),
        search({ top: true }),
        FORMATTING,
        keymap.of([...searchKeymap, ...historyKeymap, ...defaultKeymap]),
        options.placeholder ? placeholder(options.placeholder) : [],
        PHRASES,
        THEME,
        access.of(editable(disabled)),
        described.of(EditorView.contentAttributes.of(attributes)),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) options.onChange(update.state.doc.toString())
        }),
      ],
    })

  const view = new EditorView({ state: stateOf(options.text), parent })
  const holdEscape = () => {
    view.setTabFocusMode(false)
    view.dom.setAttribute(HOLDS_ESCAPE, '')
  }
  holdEscape()
  // Escape at the text frees Tab to leave it, until another key; the page's own Escape (closing a
  // dialog or the side panel) waits for the next one. A dialog asks `escapeIsTheEditors` first.
  const onKey = (event: KeyboardEvent) => {
    const inText = event.target instanceof Element && event.target.closest('.cm-content')
    if (event.key === 'Escape') {
      if (!escapeIsTheEditors(event.target)) return
      event.preventDefault()
      if (inText) {
        view.setTabFocusMode(true)
        view.dom.removeAttribute(HOLDS_ESCAPE)
      }
    } else if (inText && !KEEPS_TAB_FREE.has(event.key)) {
      holdEscape()
    }
  }
  // A dialog takes Escape before anything below it (Radix listens on the document as it comes
  // down) and CodeMirror leaves a key someone took: what its Escape does, closing Find or
  // letting go of all but one selection, is done here then.
  const onKeyComing = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || !event.defaultPrevented) return
    if (!(event.target instanceof Element && event.target.closest('.cm-content'))) return
    if (escapeIsTheEditors(event.target)) closeSearchPanel(view) || simplifySelection(view)
  }
  // Coming back to the text, by the focus or a click in it, holds Escape again.
  const onFocus = (event: FocusEvent) => {
    if (event.target === view.contentDOM) holdEscape()
  }
  view.dom.addEventListener('keydown', onKeyComing, { capture: true })
  view.dom.addEventListener('keydown', onKey)
  view.dom.addEventListener('focusin', onFocus)
  view.contentDOM.addEventListener('pointerdown', holdEscape)

  return {
    setText(text) {
      if (text === view.state.doc.toString()) return
      view.setState(stateOf(text))
    },
    setDisabled(off) {
      if (off === disabled) return
      disabled = off
      view.dispatch({ effects: access.reconfigure(editable(off)) })
    },
    setAttributes(next) {
      attributes = next
      view.dispatch({ effects: described.reconfigure(EditorView.contentAttributes.of(next)) })
    },
    run(action) {
      if (disabled) return
      ACTIONS[action](view)
      view.focus()
    },
    headings() {
      const { state } = view
      const tree = ensureSyntaxTree(state, state.doc.length, Number.POSITIVE_INFINITY)
      return tree ? headingsOf(state, tree) : headingsOf(state)
    },
    goTo(from) {
      const line = view.state.doc.lineAt(from)
      view.dispatch({
        selection: EditorSelection.cursor(line.to),
        effects: EditorView.scrollIntoView(line.from, { y: 'start' }),
      })
      view.focus()
    },
    focus() {
      view.focus()
    },
    destroy() {
      view.dom.removeEventListener('keydown', onKeyComing, { capture: true })
      view.dom.removeEventListener('keydown', onKey)
      view.dom.removeEventListener('focusin', onFocus)
      view.contentDOM.removeEventListener('pointerdown', holdEscape)
      view.destroy()
    },
  }
}
