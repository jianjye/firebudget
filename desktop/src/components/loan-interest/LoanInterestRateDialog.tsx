import { useEffect, useState } from 'react'
import { AlertTriangle, Loader2, Percent, Save } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useLedgerFormat } from '@/hooks/useLedgerFormat'
import { useLoanInterestMutations } from '@/hooks/useLoanInterest'
import type { LoanInterestRateChangePreview, LoanInterestRefreshResult } from '@/types'
import { formatDateForLedger, formatMinor, formatRate, monthKey, monthLabel, parseRateInput, ProjectionSegmentBreakdown, rateInputValue, type LoanCurrencyFormat } from './common'
import { LoanInterestMonthPickerField } from './LoanInterestMonthPickerField'

export interface LoanInterestRateChangeDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  accountId: string
  currentRateMicropct?: number
  onSaved?: (result: LoanInterestRefreshResult) => void
}

function rateChangeKey(date: string, rate: string): string {
  return `${date}|${rate}`
}

function firstOfCurrentMonth(): string {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`
}

function RateImpact({ preview, format }: { preview: LoanInterestRateChangePreview; format: LoanCurrencyFormat }) {
  const hasHistoricalImpact = preview.affected_periods.length > 0 || preview.reconciled_period_count > 0
  const currentProjection = preview.current_projection
  const effectiveMonth = preview.effective_date.slice(0, 7)
  const currentMonth = currentProjection ? monthKey(currentProjection.year, currentProjection.month) : null
  const startsAfterCurrentMonth = Boolean(currentMonth && effectiveMonth > currentMonth)
  return (
    <div className="space-y-3">
      {hasHistoricalImpact ? (
        <div className="flex items-start gap-2 rounded-md border border-amber-900/80 bg-amber-950/30 p-3 text-sm text-amber-200" role="alert">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" aria-hidden="true" />
          <div><p className="font-medium">This rate may recalculate generated months.</p><p className="mt-1 text-xs leading-relaxed text-amber-200/80">Only mutable, automatically generated interest is updated. Statement-matched or reconciled months remain locked.</p></div>
        </div>
      ) : (
        <div className="rounded-md border border-emerald-900/70 bg-emerald-950/20 p-3 text-sm text-emerald-200"><p className="font-medium">No posted months need changing.</p><p className="mt-1 text-xs text-emerald-200/80">The new rate will apply to future projections.</p></div>
      )}

      <div className="rounded-md border border-slate-800 bg-slate-950/50 p-3">
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm"><span className="text-slate-400">Effective date</span><span className="font-medium text-slate-100">{formatDateForLedger(preview.effective_date, format)}</span></div>
        <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-sm"><span className="text-slate-400">New annual rate</span><span className="font-mono tabular-nums text-slate-100">{formatRate(preview.annual_rate_micropct)}</span></div>
        {preview.recalculates_through ? <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-sm"><span className="text-slate-400">Recalculates through</span><span className="font-medium text-slate-200">{formatDateForLedger(preview.recalculates_through, format)}</span></div> : null}
      </div>

      {preview.affected_periods.length > 0 ? (
        <div className="overflow-hidden rounded-md border border-slate-800">
          <table className="w-full text-sm">
            <caption className="sr-only">Affected loan-interest periods</caption>
            <thead className="bg-slate-950/70 text-xs text-slate-500"><tr><th scope="col" className="px-3 py-2 text-left font-medium">Month</th><th scope="col" className="px-3 py-2 text-right font-medium">Opening balance</th><th scope="col" className="px-3 py-2 text-right font-medium">Estimated interest</th></tr></thead>
            <tbody>{preview.affected_periods.map((period) => <tr key={`${period.year}-${period.month}`} className="border-t border-slate-800"><td className="px-3 py-2 text-slate-300">{monthLabel(period.year, period.month)}</td><td className="px-3 py-2 text-right font-mono tabular-nums text-slate-300">{formatMinor(period.opening_balance_minor, format)}</td><td className="px-3 py-2 text-right font-mono tabular-nums text-amber-300">{formatMinor(period.interest_amount_minor, format)}</td></tr>)}</tbody>
          </table>
        </div>
      ) : null}

      {preview.affected_periods.map((period) => (
        <ProjectionSegmentBreakdown
          key={`${period.year}-${period.month}`}
          projection={period}
          format={format}
        />
      ))}

      {currentProjection ? (
        <div className="space-y-3 rounded-md border border-slate-800 bg-slate-950/50 p-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="text-sm font-medium text-slate-200">Current-month projection</p>
              <p className="mt-1 text-xs text-slate-400">{monthLabel(currentProjection.year, currentProjection.month)} · opening balance {formatMinor(currentProjection.opening_balance_minor, format)}</p>
            </div>
            <span className="font-mono tabular-nums text-amber-300">{formatMinor(currentProjection.interest_amount_minor, format)} interest</span>
          </div>
          {startsAfterCurrentMonth ? (
            <p className="rounded border border-slate-700 bg-slate-950/60 px-2.5 py-2 text-xs leading-relaxed text-slate-400">
              This rate starts after the current month, so this projection uses the existing rate. It will apply from {formatDateForLedger(preview.effective_date, format)}.
            </p>
          ) : null}
          <ProjectionSegmentBreakdown
            projection={currentProjection}
            format={format}
            heading="Current-month rate split"
          />
        </div>
      ) : null}
      {preview.reconciled_period_count > 0 ? <p className="text-xs text-amber-300">{preview.reconciled_period_count} reconciled {preview.reconciled_period_count === 1 ? 'month is' : 'months are'} locked and will be skipped.</p> : null}
    </div>
  )
}

export function LoanInterestRateChangeDialog({
  open,
  onOpenChange,
  accountId,
  currentRateMicropct,
  onSaved,
}: LoanInterestRateChangeDialogProps) {
  const format = useLedgerFormat()
  const { previewLoanInterestRateChange, addLoanInterestRate, ratePreviewMutation, addRateMutation } = useLoanInterestMutations()
  const [effectiveDate, setEffectiveDate] = useState('')
  const [rate, setRate] = useState('')
  const [preview, setPreview] = useState<LoanInterestRateChangePreview | null>(null)
  const [previewKey, setPreviewKey] = useState<string | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    setEffectiveDate(firstOfCurrentMonth())
    setRate('')
    setPreview(null)
    setPreviewKey(null)
    setErrorMessage(null)
  }, [open])

  const parsedRate = parseRateInput(rate)
  const currentKey = rateChangeKey(effectiveDate, rate)
  const previewReady = preview !== null && previewKey === currentKey

  // Mirrors the setup dialog: preview automatically follows the inputs, and
  // saving stays gated on a preview that matches the current date and rate.
  useEffect(() => {
    if (!open || !effectiveDate || parsedRate === null) return
    let cancelled = false
    const timeoutId = window.setTimeout(async () => {
      try {
        const result = await previewLoanInterestRateChange({ account_id: accountId, effective_date: effectiveDate, annual_rate_micropct: parsedRate })
        if (cancelled) return
        setPreview(result)
        setPreviewKey(rateChangeKey(effectiveDate, rate))
      } catch (error) {
        if (cancelled) return
        setPreview(null)
        setPreviewKey(null)
        setErrorMessage(error instanceof Error ? error.message : 'Unable to preview this rate change.')
      }
    }, 300)
    return () => {
      cancelled = true
      window.clearTimeout(timeoutId)
    }
  }, [open, accountId, effectiveDate, rate, parsedRate, previewLoanInterestRateChange])

  const save = async () => {
    if (!previewReady || parsedRate === null || !effectiveDate) {
      setErrorMessage('Preview the rate change before saving it.')
      return
    }
    setErrorMessage(null)
    try {
      const result = await addLoanInterestRate({ account_id: accountId, effective_date: effectiveDate, annual_rate_micropct: parsedRate })
      onSaved?.(result)
      onOpenChange(false)
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Unable to save this rate change.')
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><Percent className="h-4 w-4 text-purple-300" aria-hidden="true" />Add interest-rate change</DialogTitle>
          <DialogDescription>Record the annual rate your lender applies and the month it takes effect.</DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="loan-interest-rate-effective-date">Effective date</Label>
              <LoanInterestMonthPickerField
                id="loan-interest-rate-effective-date"
                value={effectiveDate}
                onChange={(value) => { setEffectiveDate(value); setPreview(null) }}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="loan-interest-new-rate">New annual rate</Label>
              <div className="relative"><Input id="loan-interest-new-rate" inputMode="decimal" value={rate} onChange={(event) => { setRate(event.target.value); setPreview(null) }} placeholder={currentRateMicropct === undefined ? '4.85' : rateInputValue(currentRateMicropct)} className="pr-8 font-mono tabular-nums" /><span className="pointer-events-none absolute right-3 top-3 text-sm text-slate-500" aria-hidden="true">%</span></div>
            </div>
          </div>

          <div aria-live="polite">
            {previewReady && preview ? (
              <RateImpact preview={preview} format={format} />
            ) : ratePreviewMutation.isPending ? (
              <div className="flex items-center gap-2 rounded-md border border-slate-800 bg-slate-950/60 p-3 text-sm text-slate-400" role="status"><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />Calculating…</div>
            ) : (
              <div className="rounded-md border border-slate-800 bg-slate-950/60 p-3 text-sm text-slate-500">Enter the new rate to see the impact.</div>
            )}
          </div>
          {errorMessage ? <div className="rounded-md border border-red-900 bg-red-950/30 px-3 py-2 text-sm text-red-200" role="alert">{errorMessage}</div> : null}
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={addRateMutation.isPending}>Cancel</Button>
          <Button type="button" onClick={() => void save()} disabled={!previewReady || addRateMutation.isPending}>
            {addRateMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Save className="h-4 w-4" aria-hidden="true" />}
            {addRateMutation.isPending ? 'Saving…' : 'Save rate change'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
