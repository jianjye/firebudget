import { nativeApi } from '@/native'
import { toast } from 'sonner'

/**
 * FireBudget release link the UI opens from a constant. The update check has
 * its own constants in Rust: PROD_UPDATES_ENDPOINT (src-tauri/src/app_env.rs),
 * TRUSTED_LINK_HOST and TRUSTED_LINK_PATH_PREFIX (src-tauri/src/domain/updates.rs).
 */
export const DOWNLOAD_PAGE_URL = 'https://github.com/jianjye/firebudget/releases/latest'

export async function openExternalUrl(url: string | null | undefined): Promise<void> {
  if (!url) return

  try {
    await nativeApi.openExternalUrl(url)
  } catch {
    toast.error('Could not open link')
  }
}
