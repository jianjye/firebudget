import { useEffect, useMemo, useState } from 'react'
import { AlertTriangle, Check, Loader2, Scale } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { CurrencyInput } from '@/components/ui/currency-input'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { useLedgerFormat } from '@/hooks/useLedgerFormat'
import { useLoanInterestMutations } from '@/hooks/useLoanInterest'
import { amountToMinor } from '@/lib/formatters'
import type { LoanInterestMatchStatementResult } from '@/types'
import { DifferenceValue, formatDateForLedger, formatMinor, isMonthEnd, lastDayOfMonth } from './common'
import { LoanInterestMonthPickerField } from './LoanInterestMonthPickerField'

export interface LoanInterestMatchStatementDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  accountId: string
  currentBalanceMinor?: number
  defaultStatementDate?: string
  onMatched?: (result: LoanInterestMatchStatementResult) => void
}

function defaultDate(): string {
  const now = new Date()
  const date = new Date(Date.UTC(now.getFullYear(), now.getMonth() + 1, 0))
  return date.toISOString().slice(0, 10)
}

/** Statement users enter a positive amount owed; the ledger stores loan debt as a negative balance. */
export function statementOwedToSignedBalanceMinor(owedMinor: number): number {
  return owedMinor === 0 ? 0 : -Math.abs(owedMinor)
}

export function LoanInterestMatchStatementDialog({
  open,
  onOpenChange,
  accountId,
  currentBalanceMinor = 0,
  defaultStatementDate,
  onMatched,
}: LoanInterestMatchStatementDialogProps) {
  const format = useLedgerFormat()
  const { matchLoanStatement, matchStatementMutation } = useLoanInterestMutations()
  const [statementDate, setStatementDate] = useState(defaultStatementDate ?? defaultDate())
  const [targetInput, setTargetInput] = useState('')
  const [showConfirmation, setShowConfirmation] = useState(false)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    setStatementDate(defaultStatementDate ?? defaultDate())
    setTargetInput('')
    setShowConfirmation(false)
    setErrorMessage(null)
  }, [open, defaultStatementDate])

  const targetOwedMinor = targetInput.trim() === '' ? null : amountToMinor(Number(targetInput), format.minorUnit)
  const targetBalanceMinor = targetOwedMinor === null ? null : statementOwedToSignedBalanceMinor(targetOwedMinor)
  const adjustmentMinor = targetBalanceMinor === null ? null : targetBalanceMinor - currentBalanceMinor
  const validDate = isMonthEnd(statementDate)
  const dateError = statementDate && !validDate ? `Use the final day of the month (${lastDayOfMonth(statementDate) || 'YYYY-MM-DD'}).` : null

  const summaryLabel = useMemo(() => {
    if (adjustmentMinor === null) return 'Enter the statement balance to calculate the adjustment.'
    if (adjustmentMinor === 0) return 'The ledger already matches this statement balance.'
    return adjustmentMinor < 0 ? 'This adjustment increases the amount owed.' : 'This adjustment decreases the amount owed.'
  }, [adjustmentMinor])

  const review = () => {
    if (!validDate) {
      setErrorMessage(dateError ?? 'Enter a month-end statement date.')
      return
    }
    if (targetOwedMinor === null || !Number.isFinite(targetOwedMinor) || targetOwedMinor < 0) {
      setErrorMessage('Enter a positive amount owed as shown on the statement. Zero is allowed when the loan is paid off.')
      return
    }
    setErrorMessage(null)
    setShowConfirmation(true)
  }

  const confirm = async () => {
    if (targetBalanceMinor === null || adjustmentMinor === null) return
    setErrorMessage(null)
    try {
      const result = await matchLoanStatement({ account_id: accountId, statement_date: statementDate, target_balance_minor: targetBalanceMinor })
      onMatched?.({ transaction: result.transaction, adjustment_amount_minor: result.adjustment_amount_minor })
      onOpenChange(false)
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Unable to match this statement balance.')
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><Scale className="h-4 w-4 text-purple-300" aria-hidden="true" />Match statement balance</DialogTitle>
          <DialogDescription>Enter the balance your bank reports. FireBudget adds an adjustment transaction so future interest accrues from the corrected balance.</DialogDescription>
        </DialogHeader>

        {!showConfirmation ? <div className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2"><Label htmlFor="loan-interest-statement-date">Statement date</Label><LoanInterestMonthPickerField id="loan-interest-statement-date" value={statementDate} onChange={(value) => { setStatementDate(lastDayOfMonth(value)); setShowConfirmation(false) }} /></div>
            <div className="space-y-2"><Label htmlFor="loan-interest-statement-amount">Amount owed on statement</Label><CurrencyInput id="loan-interest-statement-amount" value={targetInput} onValueChange={(value) => { setTargetInput(value); setShowConfirmation(false) }} numberFormat={format.numberFormat} minorUnit={format.minorUnit} placeholder="0.00" /></div>
          </div>
          <div className="grid gap-2 rounded-md border border-slate-800 bg-slate-950/50 p-3 text-sm sm:grid-cols-2"><div><span className="block text-xs text-slate-500">FireBudget estimate</span><span className="font-mono tabular-nums text-slate-200">{formatMinor(Math.max(0, -currentBalanceMinor), format)}</span></div><div><span className="block text-xs text-slate-500">Adjustment</span>{adjustmentMinor === null ? <span className="font-mono tabular-nums text-slate-500">—</span> : <DifferenceValue valueMinor={adjustmentMinor} format={format} />}</div></div>
          <p className="text-xs text-slate-500">{summaryLabel}</p>
          {errorMessage ? <div className="rounded-md border border-red-900 bg-red-950/30 px-3 py-2 text-sm text-red-200" role="alert">{errorMessage}</div> : null}
        </div> : <div className="space-y-4">
          <div className="flex items-start gap-2 rounded-md border border-amber-900/80 bg-amber-950/30 p-3 text-sm text-amber-200" role="alert"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" aria-hidden="true" /><div><p className="font-medium">Add a balance adjustment?</p><p className="mt-1 text-xs leading-relaxed text-amber-200/80">This adds a transaction dated {formatDateForLedger(statementDate, format)} that sets the balance to {formatMinor(targetOwedMinor ?? 0, format)} owed. It is a plain transaction you can edit or delete later; future interest accrues from the corrected balance.</p></div></div>
          <div className="rounded-md border border-slate-800 bg-slate-950/50 p-3 text-sm"><div className="flex items-center justify-between gap-3"><span className="text-slate-400">Adjustment</span><DifferenceValue valueMinor={adjustmentMinor ?? 0} format={format} /></div></div>
          {errorMessage ? <div className="rounded-md border border-red-900 bg-red-950/30 px-3 py-2 text-sm text-red-200" role="alert">{errorMessage}</div> : null}
        </div>}

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => showConfirmation ? setShowConfirmation(false) : onOpenChange(false)} disabled={matchStatementMutation.isPending}>{showConfirmation ? 'Back' : 'Cancel'}</Button>
          {!showConfirmation ? <Button type="button" onClick={review}>Review adjustment</Button> : <Button type="button" onClick={() => void confirm()} disabled={matchStatementMutation.isPending}>{matchStatementMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Check className="h-4 w-4" aria-hidden="true" />}{matchStatementMutation.isPending ? 'Saving…' : 'Add adjustment'}</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
