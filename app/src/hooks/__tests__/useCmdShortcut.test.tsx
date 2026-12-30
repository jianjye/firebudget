import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, renderHook } from '@testing-library/react'
import { useCmdShortcut } from '../useCmdShortcut'

describe('useCmdShortcut', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('triggers on Cmd+N and prevents the default action', () => {
    const onTrigger = vi.fn()
    renderHook(() => useCmdShortcut('n', true, onTrigger))

    const notCancelled = fireEvent.keyDown(document, { key: 'n', metaKey: true })

    expect(onTrigger).toHaveBeenCalledTimes(1)
    expect(notCancelled).toBe(false)
  })

  it('only responds to its own key', () => {
    const onTrigger = vi.fn()
    renderHook(() => useCmdShortcut('l', true, onTrigger))

    fireEvent.keyDown(document, { key: 'n', metaKey: true })
    expect(onTrigger).not.toHaveBeenCalled()

    fireEvent.keyDown(document, { key: 'l', metaKey: true })
    expect(onTrigger).toHaveBeenCalledTimes(1)
  })

  it('also triggers while focus is in a text input', () => {
    const onTrigger = vi.fn()
    renderHook(() => useCmdShortcut('n', true, onTrigger))
    const input = document.createElement('input')
    document.body.appendChild(input)

    fireEvent.keyDown(input, { key: 'n', metaKey: true })

    expect(onTrigger).toHaveBeenCalledTimes(1)
  })

  it('ignores bare n, other modifier combos, and key repeat', () => {
    const onTrigger = vi.fn()
    renderHook(() => useCmdShortcut('n', true, onTrigger))

    fireEvent.keyDown(document, { key: 'n' })
    fireEvent.keyDown(document, { key: 'N', metaKey: true, shiftKey: true })
    fireEvent.keyDown(document, { key: 'n', metaKey: true, altKey: true })
    fireEvent.keyDown(document, { key: 'n', metaKey: true, repeat: true })

    expect(onTrigger).not.toHaveBeenCalled()
  })

  it('does nothing when disabled', () => {
    const onTrigger = vi.fn()
    renderHook(() => useCmdShortcut('n', false, onTrigger))

    fireEvent.keyDown(document, { key: 'n', metaKey: true })

    expect(onTrigger).not.toHaveBeenCalled()
  })

  it('does nothing while a dialog is open', () => {
    const onTrigger = vi.fn()
    renderHook(() => useCmdShortcut('n', true, onTrigger))
    const dialog = document.createElement('div')
    dialog.setAttribute('role', 'dialog')
    document.body.appendChild(dialog)

    fireEvent.keyDown(document, { key: 'n', metaKey: true })

    expect(onTrigger).not.toHaveBeenCalled()
  })
})
