import { useEffect, useRef } from 'react'

// Places where the arrow keys already mean something: text entry, and widgets that move
// their own selection with them.
const ARROW_KEY_OWNERS = [
  'input',
  'textarea',
  'select',
  '[contenteditable]:not([contenteditable="false"])',
  '[role="tablist"]',
  '[role="menu"]',
  '[role="listbox"]',
  '[role="combobox"]',
  '[role="radiogroup"]',
  '[role="slider"]',
].join(', ')

function isOverlayOpen() {
  return document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]') !== null
}

/**
 * Left/right arrows step one month; Shift + arrow steps `pageSize` months.
 * Off while typing, while a dialog, popover or menu is open, and with Cmd/Ctrl/Alt held
 * (Cmd + arrow is the app window's back/forward).
 */
export function useMonthNavigationShortcuts(onStep: (delta: number) => void, pageSize: number) {
  const onStepRef = useRef(onStep)
  onStepRef.current = onStep

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
      if (event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented) return
      if (event.target instanceof Element && event.target.closest(ARROW_KEY_OWNERS)) return
      if (isOverlayOpen()) return

      event.preventDefault()
      const direction = event.key === 'ArrowLeft' ? -1 : 1
      onStepRef.current(direction * (event.shiftKey ? pageSize : 1))
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [pageSize])
}
