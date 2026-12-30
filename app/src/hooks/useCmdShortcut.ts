import { useEffect, useRef } from 'react'

function isModalOpen() {
  return document.querySelector('[role="dialog"], [role="alertdialog"]') !== null
}

/** Cmd+`key` (Ctrl+`key` off macOS) triggers `onTrigger` while `enabled`, unless a dialog is open. */
export function useCmdShortcut(key: string, enabled: boolean, onTrigger: () => void) {
  const onTriggerRef = useRef(onTrigger)
  onTriggerRef.current = onTrigger

  useEffect(() => {
    if (!enabled) return

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== key) return
      if (!(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey) return

      event.preventDefault()
      if (event.repeat || isModalOpen()) return
      onTriggerRef.current()
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [key, enabled])
}
