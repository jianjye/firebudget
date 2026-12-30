import { assertNativeModeAllowed, nativeMode } from './mode'
import { mockNativeApi } from './mock'
import { tauriNativeApi } from './tauri'
import type { NativeApi } from './types'

assertNativeModeAllowed()

export const nativeApi: NativeApi =
  nativeMode === 'codex-browser' ? mockNativeApi : tauriNativeApi

export type {
  NativeApi,
  NativeEventCallback,
  NativeFileDialogOptions,
  NativeMode,
  NativeUnlisten,
} from './types'
