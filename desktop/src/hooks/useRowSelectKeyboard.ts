import { useCallback, useRef, useState } from 'react'
import { focusAdjacentRowField, focusCameFromRowField } from '@/lib/rowFocus'

/**
 * Keyboard behaviour for a Radix Select inside an editable transaction row:
 * opens when tabbed into, arrow keys wrap around the ends of the list, Tab/Shift+Tab leave the
 * open list (picking the highlighted option once the user has moved through the list), Enter
 * picks without saving the row, and picking an option moves on to the next field.
 *
 * Options must carry `data-value` so Tab can read the highlighted option's value.
 */
export function useRowSelectKeyboard(onTabPick: (value: string) => void) {
  const [isOpen, setIsOpenState] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const moveDirectionRef = useRef<1 | -1 | null>(null)
  // Radix highlights an option as soon as the list opens; only a deliberate move counts as a choice.
  const hasNavigatedRef = useRef(false)

  const setIsOpen = useCallback((open: boolean) => {
    if (open) hasNavigatedRef.current = false
    setIsOpenState(open)
  }, [])

  const closeAfterPick = useCallback(() => {
    moveDirectionRef.current = 1
    setIsOpen(false)
  }, [setIsOpen])

  const triggerProps = {
    ref: triggerRef,
    onFocus: (event: React.FocusEvent<HTMLButtonElement>) => {
      if (focusCameFromRowField(event)) setIsOpen(true)
    },
  }

  const contentProps = {
    onKeyDown: (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (event.key === 'Enter') event.stopPropagation()
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        // Wrap around the ends of the list, like the payee menu.
        const options = Array.from(
          event.currentTarget.querySelectorAll<HTMLElement>('[role="option"]:not([data-disabled])'),
        )
        const current = (event.target as HTMLElement).closest<HTMLElement>('[role="option"]')
        const wrapTo = event.key === 'ArrowDown'
          ? current === options[options.length - 1] && options[0]
          : current === options[0] && options[options.length - 1]
        if (wrapTo) {
          event.preventDefault()
          wrapTo.focus()
          wrapTo.scrollIntoView({ block: 'nearest' })
        }
      }
      if (event.key !== 'Tab') {
        if (!['Escape', 'Shift', 'Meta', 'Control', 'Alt'].includes(event.key)) hasNavigatedRef.current = true
        return
      }
      // Radix blocks Tab inside an open select; pick the highlighted option if the user moved
      // to it, then close and continue to the neighbouring field.
      event.preventDefault()
      const highlighted = (event.target as HTMLElement).closest<HTMLElement>('[role="option"][data-value]')
      if (hasNavigatedRef.current && highlighted?.dataset.value) onTabPick(highlighted.dataset.value)
      moveDirectionRef.current = event.shiftKey ? -1 : 1
      setIsOpen(false)
    },
    onCloseAutoFocus: (event: Event) => {
      const direction = moveDirectionRef.current
      moveDirectionRef.current = null
      if (direction && triggerRef.current) {
        event.preventDefault()
        focusAdjacentRowField(triggerRef.current, direction)
      }
    },
  }

  return { isOpen, setIsOpen, closeAfterPick, triggerProps, contentProps }
}
