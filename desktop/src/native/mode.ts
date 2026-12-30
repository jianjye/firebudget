import type { NativeMode } from './types'

const requestedNativeMode = import.meta.env.VITE_FIREBUDGET_NATIVE_MODE
const requestedServiceMode = import.meta.env.VITE_FIREBUDGET_SERVICE_MODE
const requestedAppEnvironment = import.meta.env.VITE_FIREBUDGET_ENV

export const nativeMode: NativeMode =
  requestedNativeMode === 'mock' ? 'codex-browser' : 'tauri'

export const isCodexBrowserMode = nativeMode === 'codex-browser'
export const isCodexTauriTestMode = requestedServiceMode === 'codex-test'
export const isNativeTestMode = isCodexBrowserMode || isCodexTauriTestMode

export function assertNativeModeAllowed(): void {
  const codexModeRequested = requestedNativeMode === 'mock' || isCodexTauriTestMode
  const productionRequested = requestedAppEnvironment === 'production' || import.meta.env.PROD

  if (codexModeRequested && productionRequested) {
    throw new Error(
      'FireBudget Codex native modes are disabled for production builds.',
    )
  }
}
