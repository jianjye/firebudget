import { useState } from 'react'
import { Upload, FileText, AlertCircle, CheckCircle2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { cn } from '@/lib/utils'
import { pickYnabPlanFile, pickYnabRegisterFile, type PickedFile } from '@/lib/fileDialogs'
import type { YnabParseResult } from '@/types'
import { apiClient } from '@/lib/api'

interface FileUploadStepProps {
  ledgerId: string
  onComplete: (parsedData: YnabParseResult) => void
  onBack: () => void
  backLabel?: string
}

interface FileState {
  file: PickedFile | null
  error: string | null
  isValid: boolean
}

function validateFile(file: PickedFile): string | null {
  const name = file.name.toLowerCase()
  if (!name.endsWith('.csv') && !name.endsWith('.tsv')) {
    return 'File must be a .csv or .tsv file'
  }
  return null
}

export function FileUploadStep({
  ledgerId,
  onComplete,
  onBack,
  backLabel = 'Back',
}: FileUploadStepProps) {
  const [registerFile, setRegisterFile] = useState<FileState>({
    file: null,
    error: null,
    isValid: false,
  })
  const [planFile, setPlanFile] = useState<FileState>({
    file: null,
    error: null,
    isValid: false,
  })
  const [isUploading, setIsUploading] = useState(false)
  const [uploadError, setUploadError] = useState<string | null>(null)
  const [parseResult, setParseResult] = useState<YnabParseResult | null>(null)

  const handlePickFile = async (type: 'register' | 'plan') => {
    try {
      const file = type === 'register'
        ? await pickYnabRegisterFile()
        : await pickYnabPlanFile()

      if (!file) return

      const error = validateFile(file)
      const setState = type === 'register' ? setRegisterFile : setPlanFile
      setState({
        file,
        error,
        isValid: error === null,
      })
      setUploadError(null)
      setParseResult(null)
    } catch (error: any) {
      setUploadError(error?.message || 'Unable to open the file picker')
    }
  }

  const handleParse = async () => {
    if (!registerFile.file || !planFile.file) return

    setIsUploading(true)
    setUploadError(null)

    try {
      const result = await apiClient.parseYnabFiles(
        registerFile.file.path,
        planFile.file.path,
        ledgerId,
      )
      setParseResult(result)
    } catch (error: any) {
      setUploadError(error.message || 'Failed to parse files')
    } finally {
      setIsUploading(false)
    }
  }

  const canParse = registerFile.isValid && planFile.isValid && !isUploading

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-semibold text-slate-100 mb-2">
          Upload YNAB Export Files
        </h2>
        <p className="text-sm text-slate-300">
          Choose both your `Plan.csv` and `Register.csv` files exported from YNAB.
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <FilePickZone
          label="Plan.csv"
          description="Contains your categories and budgets"
          fileState={planFile}
          onPick={() => handlePickFile('plan')}
          hasParseError={!!uploadError}
        />

        <FilePickZone
          label="Register.csv"
          description="Contains your transactions"
          fileState={registerFile}
          onPick={() => handlePickFile('register')}
          hasParseError={!!uploadError}
        />
      </div>

      {uploadError && (
        <Alert className="bg-red-900 border-red-500 border-2">
          <AlertCircle className="h-5 w-5 text-red-400" />
          <AlertDescription className="text-red-100 font-medium">
            {uploadError}
          </AlertDescription>
        </Alert>
      )}

      {!parseResult && (
        <div className="flex justify-between">
          <Button variant="ghost" onClick={onBack}>
            {backLabel}
          </Button>
          <Button onClick={handleParse} disabled={!canParse}>
            {isUploading ? 'Parsing...' : 'Parse Files'}
          </Button>
        </div>
      )}

      {parseResult && (
        <div className="space-y-4">
          <ParseSummary result={parseResult} />

          <div className="flex justify-between">
            <Button variant="ghost" onClick={onBack}>
              {backLabel}
            </Button>
            <Button onClick={() => onComplete(parseResult)}>
              Continue
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}

interface FilePickZoneProps {
  label: string
  description: string
  fileState: FileState
  onPick: () => void
  hasParseError?: boolean
}

function FilePickZone({
  label,
  description,
  fileState,
  onPick,
  hasParseError = false,
}: FilePickZoneProps) {
  const showError = fileState.error || (fileState.isValid && hasParseError)
  const showSuccess = fileState.isValid && !hasParseError

  return (
    <button
      type="button"
      className={cn(
        'w-full rounded-lg border-2 border-dashed p-6 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-purple-500 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-900',
        showSuccess && 'border-emerald-700 bg-emerald-950',
        showError && 'border-red-500 bg-red-950',
        !showSuccess && !showError && 'border-slate-500 bg-slate-900/40 hover:border-purple-500 hover:bg-slate-800/70',
      )}
      onClick={onPick}
    >
      <div className="flex flex-col items-center text-center space-y-2">
        {showSuccess ? (
          <>
            <CheckCircle2 className="h-8 w-8 text-emerald-500" />
            <div>
              <p className="text-sm font-medium text-slate-100">
                {fileState.file?.name}
              </p>
            </div>
          </>
        ) : showError ? (
          <>
            <AlertCircle className="h-8 w-8 text-red-400" />
            <div>
              <p className="text-sm font-medium text-slate-100">
                {fileState.file?.name || label}
              </p>
              <p className="text-xs text-red-400">
                {fileState.error || 'File could not be parsed'}
              </p>
            </div>
          </>
        ) : (
          <>
            <div className="flex items-center justify-center gap-2">
              <Upload className="h-8 w-8 text-slate-300" />
              <FileText className="h-6 w-6 text-slate-400" />
            </div>
            <div>
              <p className="text-sm font-medium text-slate-100">{label}</p>
              <p className="text-xs text-slate-300">{description}</p>
            </div>
            <p className="text-xs font-medium text-slate-300">
              Click to browse for a CSV file
            </p>
          </>
        )}
      </div>
    </button>
  )
}

interface ParseSummaryProps {
  result: YnabParseResult
}

function ParseSummary({ result }: ParseSummaryProps) {
  const totalTransactions =
    result.transactions.regular.length +
    result.transactions.transfers.length * 2 +
    result.transactions.unmatched_transfers.length +
    result.transactions.starting_balances.length

  const registerErrors = result.errors.register.length
  const planErrors = result.errors.plan.length
  const totalErrors = registerErrors + planErrors

  return (
    <div className="bg-slate-800 rounded-lg p-4 space-y-3">
      <div className="flex items-start space-x-3">
        <CheckCircle2 className="h-5 w-5 text-emerald-500 mt-0.5" />
        <div>
          <p className="text-sm font-medium text-slate-100">Register.csv parsed</p>
          <ul className="text-xs text-slate-400 mt-1 space-y-0.5">
            <li>{totalTransactions.toLocaleString()} transactions</li>
            <li>{result.accounts.length} accounts</li>
            {registerErrors > 0 && (
              <li className="text-amber-400">
                {registerErrors} rows have issues (will review before import)
              </li>
            )}
          </ul>
        </div>
      </div>

      <div className="flex items-start space-x-3">
        <CheckCircle2 className="h-5 w-5 text-emerald-500 mt-0.5" />
        <div>
          <p className="text-sm font-medium text-slate-100">Plan.csv parsed</p>
          <ul className="text-xs text-slate-400 mt-1 space-y-0.5">
            <li>{result.categories.length} categories</li>
            <li>{result.budgets.length.toLocaleString()} budget entries</li>
            {planErrors > 0 && (
              <li className="text-amber-400">
                {planErrors} rows have issues
              </li>
            )}
          </ul>
        </div>
      </div>

      {totalErrors > 0 && (
        <Alert className="bg-amber-950 border-amber-800">
          <AlertCircle className="h-4 w-4 text-amber-500" />
          <AlertDescription className="text-amber-200 text-sm">
            {totalErrors} total issues found. You can review them in the summary step.
          </AlertDescription>
        </Alert>
      )}
    </div>
  )
}
