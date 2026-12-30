import '@testing-library/jest-dom/vitest'
import { afterEach, vi } from 'vitest'
import { cleanup } from '@testing-library/react'
import { invokeMock, resetMockInvoke } from './mockInvoke'

afterEach(() => {
  cleanup()
  resetMockInvoke()
})

// Tauri invoke is global to the app. Replace it with our mock so tests run
// without a native backend. Individual tests register handlers per-command.
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (command: string, args?: Record<string, unknown>) => invokeMock(command, args),
}))

vi.mock('@tauri-apps/plugin-opener', () => ({
  openUrl: (url: string | URL, openWith?: string) => invokeMock('plugin:opener|open_url', {
    url: String(url),
    with: openWith,
  }),
}))

vi.mock('@tauri-apps/plugin-dialog', () => ({
  open: (options?: Record<string, unknown>) => invokeMock('plugin:dialog|open', options),
}))

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(async () => () => {}),
}))

globalThis.ResizeObserver ??= class ResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

Element.prototype.scrollIntoView ??= vi.fn()
Element.prototype.hasPointerCapture ??= vi.fn(() => false)
Element.prototype.setPointerCapture ??= vi.fn()
Element.prototype.releasePointerCapture ??= vi.fn()
