import { useState } from 'react'
import { ChevronDown, ChevronUp, Clock3, Info, ReceiptText } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useLedgerFormat } from '@/hooks/useLedgerFormat'
import { useLoanInterestProjection } from '@/hooks/useLoanInterest'
import type { LoanInterestProjection } from '@/types'
import { ErrorState, formatDateForLedger, formatMinor, formatRate, LoadingState, monthLabel, ProjectionAmount, StatusPill, type LoanCurrencyFormat } from './common'

export interface LoanInterestBreakdownProps {
  projection: LoanInterestProjection
  format?: LoanCurrencyFormat
}

/** Auditable period and rate segments for a generated or projected month. */
export function LoanInterestBreakdown({ projection, format: formatProp }: LoanInterestBreakdownProps) {
  const ledgerFormat = useLedgerFormat()
  const format = formatProp ?? ledgerFormat
  const calculation = projection.calculation

  return (
    <div className="space-y-3 border-t border-slate-800 pt-3" data-testid="loan-interest-breakdown">
      <div className="grid gap-2 text-xs sm:grid-cols-3">
        <div><span className="block text-slate-400">Opening balance</span><span className="font-mono tabular-nums text-slate-200">{formatMinor(calculation.opening_balance_minor, format)}</span></div>
        <div><span className="block text-slate-400">Calendar days</span><span className="font-mono tabular-nums text-slate-200">{calculation.days_in_period}</span></div>
        <div><span className="block text-slate-400">Interest</span><ProjectionAmount projection={projection} format={format} /></div>
      </div>
      <div className="overflow-hidden rounded-md border border-slate-800">
        <table className="w-full text-xs">
          <caption className="sr-only">Interest calculation segments for {monthLabel(projection.year, projection.month)}</caption>
          <thead className="bg-slate-950/70 text-slate-400"><tr><th scope="col" className="px-3 py-2 text-left font-medium">Period</th><th scope="col" className="px-3 py-2 text-right font-medium">Days</th><th scope="col" className="px-3 py-2 text-right font-medium">Annual rate</th></tr></thead>
          <tbody>{calculation.segments.map((segment) => <tr key={`${segment.period_start}-${segment.period_end}`} className="border-t border-slate-800"><td className="px-3 py-2 text-slate-300">{formatDateForLedger(segment.period_start, format)} – {formatDateForLedger(segment.period_end, format)}</td><td className="px-3 py-2 text-right font-mono tabular-nums text-slate-300">{segment.days}</td><td className="px-3 py-2 text-right font-mono tabular-nums text-slate-200">{formatRate(segment.annual_rate_micropct)}</td></tr>)}</tbody>
        </table>
      </div>
      <p className="flex items-start gap-2 text-xs leading-relaxed text-slate-400"><Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden="true" />Payments during this month affect the following month’s interest base. This estimate uses the month’s opening balance for every segment.</p>
    </div>
  )
}

export interface LoanInterestProjectionSummaryProps {
  accountId?: string
  year?: number
  month?: number
  projection?: LoanInterestProjection
  title?: string
  description?: string
  defaultExpanded?: boolean
  isPosted?: boolean
  onViewDetails?: () => void
}

/** Compact projection row with an expandable, auditable calculation breakdown. */
export function LoanInterestProjectionSummary({
  accountId,
  year,
  month,
  projection: projectionProp,
  title,
  description = 'Estimated; it will not change the balance until the month closes.',
  defaultExpanded = false,
  isPosted = false,
  onViewDetails,
}: LoanInterestProjectionSummaryProps) {
  const format = useLedgerFormat()
  const query = useLoanInterestProjection(accountId, year, month)
  const [expanded, setExpanded] = useState(defaultExpanded)
  const projection = projectionProp ?? query.data

  if (!projection && query.isLoading) return <LoadingState label="Loading projected interest" />
  if (!projection && query.error) return <ErrorState message="Unable to load projected interest." onRetry={() => void query.refetch()} retrying={query.isFetching} />
  if (!projection) return null

  const heading = title ?? monthLabel(projection.year, projection.month)
  return (
    <section className="rounded-lg border border-slate-800 bg-slate-900/70" aria-labelledby={`loan-interest-projection-${projection.year}-${projection.month}`}>
      <div className="flex items-center gap-3 px-3 py-3 sm:px-4">
        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-amber-800/70 bg-amber-950/30 text-amber-300" aria-hidden="true"><Clock3 className="h-4 w-4" /></div>
        <div className="min-w-0 flex-1">
          <h3 id={`loan-interest-projection-${projection.year}-${projection.month}`} className="truncate text-sm font-medium text-slate-100">{heading}</h3>
          <p className="mt-0.5 truncate text-xs text-slate-400">{isPosted ? 'Generated interest posting' : description}</p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {isPosted ? <StatusPill kind="success">Posted</StatusPill> : <StatusPill kind="warning">Projected</StatusPill>}
          <span className="font-mono tabular-nums text-sm text-amber-300"><span className="sr-only">Interest amount: </span><ProjectionAmount projection={projection} format={format} /></span>
          <Button type="button" variant="ghost" size="icon" onClick={() => setExpanded((current) => !current)} aria-expanded={expanded} aria-controls={`loan-interest-breakdown-${projection.year}-${projection.month}`} aria-label={`${expanded ? 'Hide' : 'Show'} ${heading} calculation`}>
            {expanded ? <ChevronUp className="h-4 w-4" aria-hidden="true" /> : <ChevronDown className="h-4 w-4" aria-hidden="true" />}
          </Button>
        </div>
      </div>
      {expanded ? <div id={`loan-interest-breakdown-${projection.year}-${projection.month}`} className="px-3 pb-3 sm:px-4"><LoanInterestBreakdown projection={projection} format={format} />{onViewDetails ? <Button type="button" variant="link" size="sm" className="mt-2 px-0" onClick={onViewDetails}><ReceiptText className="h-3.5 w-3.5" aria-hidden="true" />View posting details</Button> : null}</div> : null}
    </section>
  )
}

export interface LoanInterestProjectionSummaryRowProps {
  projection: LoanInterestProjection
  isCurrentMonth?: boolean
  onViewDetails?: () => void
}

export function LoanInterestProjectionSummaryRow({ projection, isCurrentMonth = true, onViewDetails }: LoanInterestProjectionSummaryRowProps) {
  return <LoanInterestProjectionSummary projection={projection} title={isCurrentMonth ? `Projected interest · ${monthLabel(projection.year, projection.month)}` : monthLabel(projection.year, projection.month)} description={isCurrentMonth ? 'Current-month estimate; payments during the month affect the following month.' : undefined} onViewDetails={onViewDetails} />
}
