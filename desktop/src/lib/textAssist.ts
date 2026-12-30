/**
 * Turns off the WebKit/macOS typing aids (autofill, autocorrect, spellcheck, auto-capitalise and
 * inline "writing suggestions"). Applied by default in the shared Input, Textarea and CommandInput
 * primitives so they're off app-wide; their popups also capture arrow keys and Enter, which would
 * fight keyboard navigation in transaction rows and pickers.
 */
export const TEXT_ASSIST_OFF = {
  autoComplete: 'off',
  autoCorrect: 'off',
  autoCapitalize: 'off',
  spellCheck: false,
  writingsuggestions: 'false',
} as {
  autoComplete: string
  autoCorrect: string
  autoCapitalize: string
  spellCheck: boolean
}
