import { FileCheck2, LockKeyhole, ReceiptText } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { useLedgerFormat } from '@/hooks/useLedgerFormat'
import { useLoanInterestPosting } from '@/hooks/useLoanInterest'
import type { LoanInterestCalculationBreakdown, LoanInterestPosting, LoanInterestProjection } from '@/types'
import { ErrorState, formatDateForLedger, formatMinor, LoadingState, monthLabel, StatusPill, type LoanCurrencyFormat } from './common'
import { LoanInterestBreakdown } from './LoanInterestProjection'

function parseCalculation(posting: LoanInterestPosting): LoanInterestCalculationBreakdown {
  try {
    const parsed: unknown = JSON.parse(posting.calculation_json)
    if (parsed && typeof parsed === 'object' && 'segments' in parsed && Array.isArray((parsed as { segments?: unknown }).segments)) {
      return parsed as LoanInterestCalculationBreakdown
    }
  } catch {
    // A malformed historical payload should remain viewable with the posting fields.
  }

  return {
    year: posting.year,
    month: posting.month,
    period_start: posting.period_start,
    period_end: posting.period_end,
    opening_balance_minor: posting.opening_balance_minor,
    debt_magnitude_minor: Math.abs(posting.opening_balance_minor),
    days_in_period: Math.max(0, Math.round((Date.parse(`${posting.period_end}T00:00:00Z`) - Date.parse(`${posting.period_start}T00:00:00Z`)) / 86_400_000) + 1),
    interest_amount_minor: posting.interest_amount_minor,
    calculation_version: posting.calculation_version,
    segments: [],
  }
}

function asProjection(posting: LoanInterestPosting): LoanInterestProjection {
  return {
    account_id: posting.account_id,
    year: posting.year,
    month: posting.month,
    opening_balance_minor: posting.opening_balance_minor,
    interest_amount_minor: posting.interest_amount_minor,
    calculation: parseCalculation(posting),
  }
}

export interface LoanInterestPostingDetailProps {
  posting: LoanInterestPosting
  onClose?: () => void
  format?: LoanCurrencyFormat
}

export function LoanInterestPostingDetail({ posting, onClose, format: formatProp }: LoanInterestPostingDetailProps) {
  const ledgerFormat = useLedgerFormat()
  const format = formatProp ?? ledgerFormat
  const projection = asProjection(posting)
  return (
    <section className="rounded-lg border border-slate-800 bg-slate-900/70" aria-labelledby={`loan-interest-posting-${posting.id}`}>
      <div className="flex items-start justify-between gap-3 border-b border-slate-800 p-4">
        <div className="flex items-start gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-emerald-800 bg-emerald-950/30 text-emerald-300" aria-hidden="true"><FileCheck2 className="h-4 w-4" /></div>
          <div><h3 id={`loan-interest-posting-${posting.id}`} className="text-sm font-semibold text-slate-100">Generated interest · {monthLabel(posting.year, posting.month)}</h3><p className="mt-1 text-xs text-slate-500">Read-only calculation detail for the posting dated {formatDateForLedger(posting.period_end, format)}.</p></div>
        </div>
        <StatusPill kind="success">Generated</StatusPill>
      </div>
      <div className="space-y-4 p-4">
        <div className="grid gap-3 sm:grid-cols-3">
          <div><span className="block text-xs text-slate-500">Posting amount</span><span className="mt-1 block font-mono tabular-nums text-amber-300">{formatMinor(posting.interest_amount_minor, format)}</span></div>
          <div><span className="block text-xs text-slate-500">Statement period</span><span className="mt-1 block text-sm text-slate-200">{formatDateForLedger(posting.period_start, format)} – {formatDateForLedger(posting.period_end, format)}</span></div>
          <div><span className="block text-xs text-slate-500">Transaction</span><span className="mt-1 block text-sm text-slate-200">{posting.transaction_id ? 'Created in ledger' : 'Not materialized'}</span></div>
        </div>
        <div className="flex items-start gap-2 rounded-md border border-slate-800 bg-slate-950/60 px-3 py-2 text-xs leading-relaxed text-slate-400"><LockKeyhole className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-500" aria-hidden="true" />This generated row is managed by the loan-interest engine. It does not consume budget; edit the loan payment or use a statement match for corrections.</div>
        <LoanInterestBreakdown projection={projection} format={format} />
        {onClose ? <Button type="button" variant="outline" size="sm" onClick={onClose}>Close details</Button> : null}
      </div>
    </section>
  )
}

export interface LoanInterestPostingDetailDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  accountId?: string
  postingId?: string
  posting?: LoanInterestPosting
}

export function LoanInterestPostingDetailDialog({ open, onOpenChange, accountId, postingId, posting: postingProp }: LoanInterestPostingDetailDialogProps) {
  const query = useLoanInterestPosting(accountId, postingId)
  const posting = postingProp ?? query.data
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader><DialogTitle className="flex items-center gap-2"><ReceiptText className="h-4 w-4 text-emerald-300" aria-hidden="true" />Generated posting detail</DialogTitle><DialogDescription>The breakdown is read-only so automatic recalculation can remain safe and idempotent.</DialogDescription></DialogHeader>
        {posting ? <LoanInterestPostingDetail posting={posting} /> : query.isLoading ? <LoadingState label="Loading posting detail" /> : query.error ? <ErrorState message="Unable to load this posting." onRetry={() => void query.refetch()} retrying={query.isFetching} /> : <p className="text-sm text-slate-500">This posting is no longer available.</p>}
        <DialogFooter><Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Done</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
