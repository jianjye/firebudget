import { nativeApi } from '@/native'

export interface PickedFile {
  path: string
  name: string
}

function fileNameFromPath(path: string): string {
  const segments = path.split(/[\\/]/)
  return segments[segments.length - 1] || path
}

const CSV_FILTER = { name: 'CSV Files', extensions: ['csv'] }
// YNAB exports tab-separated .tsv files for plans that use a decimal comma.
const YNAB_EXPORT_FILTER = { name: 'YNAB Export Files', extensions: ['csv', 'tsv'] }

async function pickSingleFile(
  filter: { name: string; extensions: string[] },
): Promise<PickedFile | null> {
  try {
    const result = await nativeApi.pickFile({
      multiple: false,
      directory: false,
      filters: [filter],
    })

    if (!result) return null

    return {
      path: result,
      name: fileNameFromPath(result),
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown dialog error'
    throw new Error(`Unable to open the file picker. ${message}`)
  }
}

export async function pickCsvFile(): Promise<PickedFile | null> {
  return pickSingleFile(CSV_FILTER)
}

export async function pickYnabRegisterFile(): Promise<PickedFile | null> {
  return pickSingleFile(YNAB_EXPORT_FILTER)
}

export async function pickYnabPlanFile(): Promise<PickedFile | null> {
  return pickSingleFile(YNAB_EXPORT_FILTER)
}
