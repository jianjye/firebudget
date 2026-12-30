import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, renderHook } from '@testing-library/react'
import { useMonthNavigationShortcuts } from '../useMonthNavigationShortcuts'

function append(html: string) {
  document.body.insertAdjacentHTML('beforeend', html)
  return document.body.lastElementChild as HTMLElement
}

describe('useMonthNavigationShortcuts', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('steps one month with the arrows and prevents the default action', () => {
    const onStep = vi.fn()
    renderHook(() => useMonthNavigationShortcuts(onStep, 3))

    const notCancelled = fireEvent.keyDown(document.body, { key: 'ArrowLeft' })
    fireEvent.keyDown(document.body, { key: 'ArrowRight' })

    expect(onStep.mock.calls).toEqual([[-1], [1]])
    expect(notCancelled).toBe(false)
  })

  it('steps a full page with Shift held', () => {
    const onStep = vi.fn()
    renderHook(() => useMonthNavigationShortcuts(onStep, 6))

    fireEvent.keyDown(document.body, { key: 'ArrowLeft', shiftKey: true })
    fireEvent.keyDown(document.body, { key: 'ArrowRight', shiftKey: true })

    expect(onStep.mock.calls).toEqual([[-6], [6]])
  })

  it('leaves Cmd, Ctrl and Alt combinations alone', () => {
    const onStep = vi.fn()
    renderHook(() => useMonthNavigationShortcuts(onStep, 3))

    const notCancelled = fireEvent.keyDown(document.body, { key: 'ArrowLeft', metaKey: true })
    fireEvent.keyDown(document.body, { key: 'ArrowLeft', ctrlKey: true })
    fireEvent.keyDown(document.body, { key: 'ArrowLeft', altKey: true })

    expect(onStep).not.toHaveBeenCalled()
    expect(notCancelled).toBe(true)
  })

  it.each([
    ['a text input', '<input />'],
    ['a textarea', '<textarea></textarea>'],
    ['an editable element', '<div contenteditable="true"></div>'],
    ['a tab', '<div role="tablist"><button role="tab">3 Months</button></div>'],
  ])('is off while focus is in %s', (_label, html) => {
    const onStep = vi.fn()
    renderHook(() => useMonthNavigationShortcuts(onStep, 3))
    const container = append(html)

    fireEvent.keyDown(container.querySelector('[role="tab"]') ?? container, { key: 'ArrowLeft' })

    expect(onStep).not.toHaveBeenCalled()
  })

  it('is off while a dialog or popover is open', () => {
    const onStep = vi.fn()
    renderHook(() => useMonthNavigationShortcuts(onStep, 3))
    append('<div role="dialog"></div>')

    fireEvent.keyDown(document.body, { key: 'ArrowRight' })

    expect(onStep).not.toHaveBeenCalled()
  })

  it('works while focus is on a button', () => {
    const onStep = vi.fn()
    renderHook(() => useMonthNavigationShortcuts(onStep, 3))

    fireEvent.keyDown(append('<button>Previous month</button>'), { key: 'ArrowRight' })

    expect(onStep).toHaveBeenCalledWith(1)
  })
})
