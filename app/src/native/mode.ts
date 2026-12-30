import type { NativeMode } from './types'

const requestedNativeMode = import.meta.env.VITE_FIREBUDGET_NATIVE_MODE
const requestedServiceMode = import.meta.env.VITE_FIREBUDGET_SERVICE_MODE
const requestedAppEnvironment = import.meta.env.VITE_FIREBUDGET_ENV

export const nativeMode: NativeMode =
  requestedNativeMode === 'mock' ? 'mock-browser' : 'tauri'

export const isMockBrowserMode = nativeMode === 'mock-browser'
export const isTauriTestMode = requestedServiceMode === 'test'
export const isNativeTestMode = isMockBrowserMode || isTauriTestMode

export function assertNativeModeAllowed(): void {
  const testModeRequested = requestedNativeMode === 'mock' || isTauriTestMode
  const productionRequested = requestedAppEnvironment === 'production' || import.meta.env.PROD

  if (testModeRequested && productionRequested) {
    throw new Error(
      'FireBudget mock/test native modes are disabled for production builds.',
    )
  }
}
