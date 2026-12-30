import { useEffect, useMemo, useState } from 'react'
import { AlertTriangle, CheckCircle2, Loader2, RefreshCw, RotateCcw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { useLedgerFormat } from '@/hooks/useLedgerFormat'
import { useLoanInterestMutations } from '@/hooks/useLoanInterest'
import type { LoanInterestMaterializationAccountResult, LoanInterestRecalculationPreview } from '@/types'
import { ErrorState, formatMinor, monthLabel, StatusPill } from './common'

export interface LoanInterestRecalculationDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  accountId: string
  asOf?: string
  preview?: LoanInterestRecalculationPreview
  onApplied?: (result: LoanInterestMaterializationAccountResult) => void
}

function blockedLabel(reason: string | null): string {
  if (!reason) return 'Locked'
  const normalized = reason.toLowerCase()
  if (normalized.includes('reconcil')) return 'Reconciled · skipped'
  if (normalized.includes('lock')) return 'Locked · skipped'
  return 'Skipped'
}

export function LoanInterestRecalculationDialog({
  open,
  onOpenChange,
  accountId,
  asOf,
  preview: previewProp,
  onApplied,
}: LoanInterestRecalculationDialogProps) {
  const format = useLedgerFormat()
  const { previewLoanInterestRecalculation, recalculateLoanInterest, recalculationPreviewMutation, recalculateMutation } = useLoanInterestMutations()
  const [preview, setPreview] = useState<LoanInterestRecalculationPreview | null>(previewProp ?? null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)

  const loadPreview = async () => {
    setErrorMessage(null)
    try {
      const result = await previewLoanInterestRecalculation({ accountId, asOf })
      setPreview(result)
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Unable to preview the recalculation.')
    }
  }

  useEffect(() => {
    setPreview(previewProp ?? null)
    if (open && !previewProp) void loadPreview()
    if (!open) setErrorMessage(null)
    // The dialog intentionally loads once for an account/open cycle.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, accountId, asOf, previewProp])

  const summary = useMemo(() => {
    const items = preview?.items ?? []
    return {
      refresh: items.filter((item) => item.mutable && item.old_interest_amount_minor !== null).length,
      create: items.filter((item) => item.mutable && item.old_interest_amount_minor === null).length,
      skipped: items.filter((item) => !item.mutable).length,
    }
  }, [preview])

  const apply = async () => {
    if (!preview?.has_changes) {
      onOpenChange(false)
      return
    }
    setErrorMessage(null)
    try {
      const result = await recalculateLoanInterest({ accountId, asOf })
      onApplied?.(result)
      onOpenChange(false)
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Unable to refresh loan interest.')
    }
  }

  const isPending = recalculationPreviewMutation.isPending || recalculateMutation.isPending

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><RotateCcw className="h-4 w-4 text-purple-300" aria-hidden="true" />Refresh loan interest</DialogTitle>
          <DialogDescription>Review changes caused by edited payments, rate history, or statement corrections before updating generated rows.</DialogDescription>
        </DialogHeader>

        {recalculationPreviewMutation.isPending && !preview ? <div className="py-5"><div className="flex items-center justify-center gap-2 text-sm text-slate-400" role="status"><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />Calculating affected months…</div></div> : errorMessage && !preview ? <ErrorState message={errorMessage} onRetry={() => void loadPreview()} retrying={recalculationPreviewMutation.isPending} /> : preview ? (
          <div className="space-y-4">
            {preview.has_changes ? <div className="flex items-start gap-2 rounded-md border border-amber-900/80 bg-amber-950/30 p-3 text-sm text-amber-200" role="alert"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" aria-hidden="true" /><div><p className="font-medium">Some generated periods need refresh.</p><p className="mt-1 text-xs text-amber-200/80">Reconciled and locked periods are shown for transparency and will not be changed.</p></div></div> : <div className="flex items-start gap-2 rounded-md border border-emerald-900/70 bg-emerald-950/20 p-3 text-sm text-emerald-200"><CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" /><div><p className="font-medium">Everything is up to date.</p><p className="mt-1 text-xs text-emerald-200/80">No mutable generated rows need recalculation.</p></div></div>}

            <div className="grid gap-2 sm:grid-cols-3">
              <div className="rounded-md border border-slate-800 bg-slate-950/50 px-3 py-2"><span className="block text-xs text-slate-500">Needs refresh</span><span className="font-mono tabular-nums text-amber-300">{summary.refresh}</span></div>
              <div className="rounded-md border border-slate-800 bg-slate-950/50 px-3 py-2"><span className="block text-xs text-slate-500">New postings</span><span className="font-mono tabular-nums text-emerald-300">{summary.create}</span></div>
              <div className="rounded-md border border-slate-800 bg-slate-950/50 px-3 py-2"><span className="block text-xs text-slate-500">Locked / skipped</span><span className="font-mono tabular-nums text-slate-300">{summary.skipped}</span></div>
            </div>

            {preview.items.length > 0 ? <div className="overflow-hidden rounded-md border border-slate-800"><table className="w-full text-sm"><caption className="sr-only">Loan-interest recalculation preview</caption><thead className="bg-slate-950/70 text-xs text-slate-500"><tr><th scope="col" className="px-3 py-2 text-left font-medium">Month</th><th scope="col" className="px-3 py-2 text-right font-medium">Old interest</th><th scope="col" className="px-3 py-2 text-right font-medium">New interest</th><th scope="col" className="px-3 py-2 text-right font-medium">Status</th></tr></thead><tbody>{preview.items.map((item) => <tr key={`${item.year}-${item.month}`} className="border-t border-slate-800"><td className="px-3 py-2 text-slate-300">{monthLabel(item.year, item.month)}</td><td className="px-3 py-2 text-right font-mono tabular-nums text-slate-400">{item.old_interest_amount_minor === null ? '—' : formatMinor(item.old_interest_amount_minor, format)}</td><td className="px-3 py-2 text-right font-mono tabular-nums text-slate-200">{formatMinor(item.new_interest_amount_minor, format)}</td><td className="px-3 py-2 text-right">{item.mutable ? <StatusPill kind={item.old_interest_amount_minor === null ? 'success' : 'warning'}>{item.old_interest_amount_minor === null ? 'New posting' : 'Needs refresh'}</StatusPill> : <StatusPill kind="neutral">{blockedLabel(item.blocked_reason)}</StatusPill>}</td></tr>)}</tbody></table></div> : <p className="rounded-md border border-dashed border-slate-700 px-3 py-4 text-center text-sm text-slate-500">No affected periods were found.</p>}
            {errorMessage ? <div className="rounded-md border border-red-900 bg-red-950/30 px-3 py-2 text-sm text-red-200" role="alert">{errorMessage}</div> : null}
          </div>
        ) : <p className="py-5 text-center text-sm text-slate-500">No recalculation preview is available.</p>}

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={recalculateMutation.isPending}>Cancel</Button>
          {preview && preview.has_changes ? <Button type="button" onClick={() => void apply()} disabled={isPending}>{recalculateMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <RefreshCw className="h-4 w-4" aria-hidden="true" />}{recalculateMutation.isPending ? 'Refreshing…' : 'Apply refresh'}</Button> : <Button type="button" onClick={() => onOpenChange(false)}>Done</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
