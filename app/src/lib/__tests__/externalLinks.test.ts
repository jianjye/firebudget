import { beforeEach, describe, expect, it, vi } from 'vitest'

const { openUrl, toastError } = vi.hoisted(() => ({ openUrl: vi.fn(), toastError: vi.fn() }))
vi.mock('@/native', () => ({ nativeApi: { openExternalUrl: openUrl } }))
vi.mock('sonner', () => ({ toast: { error: toastError } }))

import { DOWNLOAD_PAGE_URL, openExternalUrl } from '../externalLinks'

describe('externalLinks', () => {
  beforeEach(() => {
    openUrl.mockReset()
    toastError.mockReset()
  })

  it('points the download page at GitHub Releases', () => {
    expect(DOWNLOAD_PAGE_URL).toBe('https://github.com/jianjye/firebudget/releases/latest')
  })

  it('opens the given URL through the native API', async () => {
    await openExternalUrl(DOWNLOAD_PAGE_URL)
    expect(openUrl).toHaveBeenCalledWith(DOWNLOAD_PAGE_URL)
  })

  it('ignores a missing URL', async () => {
    await openExternalUrl(null)
    await openExternalUrl('')
    expect(openUrl).not.toHaveBeenCalled()
  })

  it('shows an error toast when the link cannot be opened', async () => {
    openUrl.mockRejectedValueOnce(new Error('denied'))
    await openExternalUrl(DOWNLOAD_PAGE_URL)
    expect(toastError).toHaveBeenCalledWith('Could not open link')
  })
})
