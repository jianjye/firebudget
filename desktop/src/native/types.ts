export type NativeMode = 'tauri' | 'codex-browser'

export type NativeUnlisten = () => void

export interface NativeFileDialogOptions {
  multiple?: boolean
  directory?: boolean
  filters?: Array<{
    name: string
    extensions: string[]
  }>
}

export type NativeEventCallback<T = unknown> = (event: { payload: T }) => void

export interface NativeApi {
  mode: NativeMode
  isTestMode: boolean
  invoke<T = unknown>(command: string, args?: Record<string, unknown>): Promise<T>
  listen<T = unknown>(event: string, callback: NativeEventCallback<T>): Promise<NativeUnlisten>
  openExternalUrl(url: string): Promise<void>
  pickFile(options: NativeFileDialogOptions): Promise<string | null>
}
