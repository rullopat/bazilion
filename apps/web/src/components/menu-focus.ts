import type { DropdownMenu } from 'radix-ui'
import { useRef } from 'react'
import { restoreDialogFocus } from './Dialog'

type FocusProps = Pick<
  DropdownMenu.DropdownMenuContentProps,
  'onInteractOutside' | 'onCloseAutoFocus'
>

/**
 * How a menu gives the focus back to its button. Radix gives it back a moment after the menu
 * closes, when a key pressed meanwhile may have opened a dialog (⌘K straight after a pick):
 * that dialog keeps it. Otherwise it goes back as Radix decides: not when a click elsewhere
 * closed a menu that is not modal, nor after a right click outside one.
 *
 * Put `trigger` on the menu's `Trigger` and spread `content` on its `Content`.
 */
export function useMenuFocus({ modal = true }: { modal?: boolean } = {}) {
  const trigger = useRef<HTMLButtonElement>(null)
  const outside = useRef(false)
  const content: FocusProps = {
    onInteractOutside: (event) => {
      const original = event.detail.originalEvent as Partial<MouseEvent>
      const rightClick = original.button === 2 || (original.button === 0 && original.ctrlKey)
      if (!modal || rightClick) outside.current = true
    },
    onCloseAutoFocus: (event) => {
      event.preventDefault()
      if (!outside.current) restoreDialogFocus(trigger.current, document, { scroll: true })
      outside.current = false
    },
  }
  return { trigger, content }
}
