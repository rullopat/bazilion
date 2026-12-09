// Whose Escape it is, in and around the Markdown editor (BAZ-130). In the text the first Escape
// lets Tab leave it, as Tab otherwise indents; in its find panel Escape closes the panel. Only
// then does Escape close what holds the editor (a dialog, the side panel over the page). Kept
// apart from the editor, which is loaded only by a page that shows one: the dialog asks too.

/** On the editor (`.cm-editor`) while Escape at its text is still the editor's. */
export const HOLDS_ESCAPE = 'data-holds-escape'

/** Whether an Escape pressed at `target` is the Markdown editor's own. */
export function escapeIsTheEditors(target: EventTarget | null): boolean {
  if (typeof Element === 'undefined' || !(target instanceof Element)) return false
  const editor = target.closest('.cm-editor')
  if (!editor) return false
  if (!target.closest('.cm-content')) return true
  return editor.hasAttribute(HOLDS_ESCAPE)
}
