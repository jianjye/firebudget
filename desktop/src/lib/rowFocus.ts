export const FOCUSABLE_SELECTOR =
  'input:not([disabled]):not([tabindex="-1"]), button:not([disabled]):not([tabindex="-1"]), [role="combobox"]:not([tabindex="-1"])'

function rowFields(element: HTMLElement) {
  const row = element.closest('[role="row"]')
  return row ? Array.from(row.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)) : []
}

/** Move focus to the next (or previous) editable field in the same table row. */
export function focusAdjacentRowField(element: HTMLElement, direction: 1 | -1 = 1) {
  const fields = rowFields(element)
  const index = fields.indexOf(element)
  if (index === -1) return
  fields[index + direction]?.focus()
}

/** True when focus arrived from another field in the same row, e.g. by Tab. */
export function focusCameFromRowField(event: React.FocusEvent<HTMLElement>) {
  const from = event.relatedTarget
  if (!(from instanceof HTMLElement) || from === event.currentTarget) return false
  const row = event.currentTarget.closest('[role="row"]')
  return Boolean(row && row.contains(from))
}
