import { useEffect, useMemo, useState } from 'react'
import { Calculator, ChevronDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useLedgerFormat } from '@/hooks/useLedgerFormat'
import { useLoanInterestMutations } from '@/hooks/useLoanInterest'
import type { LoanInterestConfigurationPreview, LoanInterestDetails } from '@/types'
import {
  formatMinor,
  parseRateInput,
  formatRate,
  parseDateParts,
  monthLabel,
} from './common'
import { LoanInterestMonthPickerField } from './LoanInterestMonthPickerField'

export interface LoanInterestSetupDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  accountId: string
  accountName?: string
  initialRateMicropct?: number
  initialAccrualStartDate?: string
  onConfigured?: (details: LoanInterestDetails) => void
}

const GENERATED_INTEREST_PAYEE = 'Loan interest'

function firstOfCurrentMonth(): string {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`
}

function firstOfMonth(date: string): boolean {
  return parseDateParts(date)?.day === 1
}

function inputSignature(accountId: string, accrualStartDate: string, rate: number | null): string {
  return `${accountId}|${accrualStartDate}|${rate ?? ''}`
}

/** Guided setup flow. The final calculation is performed by the native layer. */
export function LoanInterestSetupDialog({
  open,
  onOpenChange,
  accountId,
  accountName = 'this loan',
  initialRateMicropct,
  initialAccrualStartDate,
  onConfigured,
}: LoanInterestSetupDialogProps) {
  const format = useLedgerFormat()
  const {
    configureLoanInterest,
    configureMutation,
    previewLoanInterestConfiguration,
    configurationPreviewMutation,
  } = useLoanInterestMutations()
  const [rate, setRate] = useState(initialRateMicropct === undefined ? '' : String(initialRateMicropct / 1_000_000))
  const [accrualStartDate, setAccrualStartDate] = useState(initialAccrualStartDate ?? firstOfCurrentMonth())
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [preview, setPreview] = useState<LoanInterestConfigurationPreview | null>(null)
  const [previewSignature, setPreviewSignature] = useState<string | null>(null)
  const [previewError, setPreviewError] = useState<string | null>(null)
  const [calculationOpen, setCalculationOpen] = useState(false)

  useEffect(() => {
    if (!open) return
    setRate(initialRateMicropct === undefined ? '' : String(initialRateMicropct / 1_000_000))
    setAccrualStartDate(initialAccrualStartDate ?? firstOfCurrentMonth())
    setErrorMessage(null)
    setPreview(null)
    setPreviewSignature(null)
    setPreviewError(null)
    setCalculationOpen(false)
  }, [open, initialAccrualStartDate, initialRateMicropct])

  const parsedRate = parseRateInput(rate)
  const currentInputSignature = useMemo(
    () => inputSignature(accountId, accrualStartDate, parsedRate),
    [accountId, accrualStartDate, parsedRate],
  )

  useEffect(() => {
    setPreview(null)
    setPreviewSignature(null)
    setPreviewError(null)
  }, [currentInputSignature])

  const inputsAreValid = parsedRate !== null && firstOfMonth(accrualStartDate)

  useEffect(() => {
    if (!open || !inputsAreValid) return

    let cancelled = false
    const timeoutId = window.setTimeout(async () => {
      try {
        const result = await previewLoanInterestConfiguration({
          account_id: accountId,
          accrual_start_date: accrualStartDate,
          payee: GENERATED_INTEREST_PAYEE,
          initial_rate_micropct: parsedRate as number,
          enabled: true,
        })
        if (cancelled) return
        setPreview(result)
        setPreviewSignature(currentInputSignature)
      } catch (error) {
        if (cancelled) return
        setPreview(null)
        setPreviewSignature(null)
        setPreviewError(error instanceof Error ? error.message : 'Unable to calculate the interest estimate.')
      }
    }, 300)

    return () => {
      cancelled = true
      window.clearTimeout(timeoutId)
    }
  }, [accountId, accrualStartDate, currentInputSignature, inputsAreValid, open, parsedRate, previewLoanInterestConfiguration])

  const validate = (): boolean => {
    if (parsedRate === null) {
      setPreviewError('Enter an annual interest rate between 0% and 100%.')
      return false
    }
    if (!firstOfMonth(accrualStartDate)) {
      setPreviewError('Choose the first day of a month as the accrual start date.')
      return false
    }
    return true
  }

  const submit = async () => {
    if (!validate()) {
      setErrorMessage(null)
      return
    }
    if (!preview || previewSignature !== currentInputSignature) {
      setErrorMessage('Wait for the estimate to finish before turning on interest.')
      return
    }

    setErrorMessage(null)
    try {
      const details = await configureLoanInterest({
        account_id: accountId,
        accrual_start_date: accrualStartDate,
        payee: GENERATED_INTEREST_PAYEE,
        initial_rate_micropct: parsedRate as number,
        enabled: true,
      })
      onConfigured?.(details)
      onOpenChange(false)
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Unable to enable loan-interest automation.')
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><Calculator className="h-4 w-4 text-purple-300" aria-hidden="true" />Set up interest</DialogTitle>
          <DialogDescription>FireBudget will estimate monthly interest for {accountName}.</DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="loan-interest-setup-rate">Annual rate</Label>
              <div className="relative">
                <Input id="loan-interest-setup-rate" inputMode="decimal" value={rate} onChange={(event) => setRate(event.target.value)} className="pr-8 font-mono tabular-nums" />
                <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-sm text-slate-500" aria-hidden="true">%</span>
              </div>
            </div>
            <div className="space-y-2">
              <Label htmlFor="loan-interest-setup-start">Start month</Label>
              <LoanInterestMonthPickerField
                id="loan-interest-setup-start"
                value={accrualStartDate}
                onChange={setAccrualStartDate}
                placeholder="Choose a start month"
              />
            </div>
          </div>

          <div className="overflow-hidden rounded-md border border-slate-800 bg-slate-950/40">
            <button
              type="button"
              className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs font-medium text-slate-400 outline-none hover:bg-slate-900 hover:text-slate-200 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-purple-600"
              aria-expanded={calculationOpen}
              onClick={() => setCalculationOpen((value) => !value)}
            >
              <Calculator className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="flex-1">How interest is calculated</span>
              <ChevronDown className={`h-3.5 w-3.5 transition-transform ${calculationOpen ? 'rotate-180' : ''}`} aria-hidden="true" />
            </button>
            {calculationOpen ? (
              <div className="border-t border-slate-800 px-3 py-2.5">
                <code className="block text-xs leading-relaxed text-slate-300 [overflow-wrap:anywhere]">monthly_interest_amount = opening_loan_balance × annual_interest_rate × days_in_month ÷ 365</code>
              </div>
            ) : null}
          </div>

          <div className="rounded-md border border-slate-800 bg-slate-950/60 p-3 text-sm" aria-live="polite">
            {configurationPreviewMutation.isPending ? <p className="text-slate-400" role="status">Calculating…</p> : preview ? <div className="space-y-1.5"><p className="font-medium text-slate-200">{preview.completed_month_count > 0 ? <>Turning this on will add {preview.completed_month_count} past interest {preview.completed_month_count === 1 ? 'transaction' : 'transactions'} totaling <span className="font-mono tabular-nums text-amber-300">{formatMinor(preview.total_completed_interest_minor, format)}</span>.</> : 'No past months will be added.'}</p><p className="text-slate-400">{monthLabel(preview.current_projection.year, preview.current_projection.month)} estimate · <span className="font-mono tabular-nums text-amber-300">{formatMinor(preview.current_projection.interest_amount_minor, format)}</span></p></div> : <p className="text-slate-500">Enter a rate to see what will be added.</p>}
            {previewError ? <p className="mt-2 text-xs text-red-300" role="alert">{previewError}</p> : null}
          </div>

          {errorMessage ? <div className="rounded-md border border-red-900 bg-red-950/30 px-3 py-2 text-sm text-red-200" role="alert">{errorMessage}</div> : null}
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={configureMutation.isPending}>Cancel</Button>
          <Button type="button" onClick={() => void submit()} disabled={configureMutation.isPending || configurationPreviewMutation.isPending || previewSignature !== currentInputSignature}>
            {configureMutation.isPending ? 'Turning on…' : 'Turn on interest'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function SetupRateSummary({ rateMicropct }: { rateMicropct: number }) {
  return <span className="font-mono tabular-nums text-slate-200">{formatRate(rateMicropct)}</span>
}
