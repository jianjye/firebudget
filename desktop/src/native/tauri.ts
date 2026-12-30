import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { open } from '@tauri-apps/plugin-dialog'
import { openUrl } from '@tauri-apps/plugin-opener'
import { isCodexTauriTestMode } from './mode'
import type { NativeApi } from './types'

export const tauriNativeApi: NativeApi = {
  mode: 'tauri',
  isTestMode: isCodexTauriTestMode,
  invoke(command, args) {
    return invoke(command, args)
  },
  listen(event, callback) {
    return listen(event, callback)
  },
  async openExternalUrl(url) {
    await openUrl(url)
  },
  async pickFile(options) {
    // Codex Test may queue fixture paths (FIREBUDGET_TEST_FILE_PICKS) because
    // WebDriver cannot drive the native dialog; the queue empties to the dialog.
    if (isCodexTauriTestMode) {
      const queued = await invoke<string | null>('app_next_picked_file')
      if (queued) return queued
    }
    const result = await open(options)
    if (!result || Array.isArray(result)) return null
    return result
  },
}
