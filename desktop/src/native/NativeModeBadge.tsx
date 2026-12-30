import { nativeApi } from './index'

export function NativeModeBadge() {
  if (!nativeApi.isTestMode) return null

  const label = nativeApi.mode === 'codex-browser'
    ? 'Codex browser native mock'
    : 'Codex Tauri test services'

  return (
    <div className="fixed right-3 bottom-3 z-50 rounded-md border border-amber-700 bg-amber-950 px-2.5 py-1 text-xs font-medium text-amber-100 shadow-lg">
      {label}
    </div>
  )
}
