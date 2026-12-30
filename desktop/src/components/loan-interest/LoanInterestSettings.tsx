import { RefreshCw, Settings2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useLedgerFormat } from '@/hooks/useLedgerFormat'
import { useLoanInterestRecalculationPreview } from '@/hooks/useLoanInterest'
import type { LoanInterestDetails, LoanInterestRate } from '@/types'
import { formatDateForLedger, formatRate, localDateIso, StatusPill } from './common'

export interface LoanInterestSettingsOverviewProps {
  details: LoanInterestDetails
  onAddRate?: () => void
  onRecalculate?: () => void
  onMatchStatement?: () => void
  isActionPending?: boolean
}

function currentRate(rates: LoanInterestRate[], today = new Date()): LoanInterestRate | undefined {
  const todayIso = localDateIso(today)
  return rates
    .filter((rate) => rate.effective_date <= todayIso)
    .sort((left, right) => right.effective_date.localeCompare(left.effective_date))[0]
}

function rateTimeline(rates: LoanInterestRate[]): LoanInterestRate[] {
  return [...rates].sort((left, right) => right.effective_date.localeCompare(left.effective_date))
}

export function LoanInterestSettingsOverview({
  details,
  onAddRate,
  onRecalculate,
  onMatchStatement,
  isActionPending = false,
}: LoanInterestSettingsOverviewProps) {
  const format = useLedgerFormat()
  const settings = details.settings
  const activeRate = currentRate(details.rates)
  const timeline = rateTimeline(details.rates)
  const recalculationPreviewQuery = useLoanInterestRecalculationPreview(
    settings?.account_id,
    Boolean(settings?.enabled),
  )

  if (!settings) return null

  return (
    <>
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          <h3 className="flex items-center gap-2 text-base font-semibold text-slate-100"><Settings2 className="h-4 w-4 text-purple-300" aria-hidden="true" />Interest</h3>
          <StatusPill kind={settings.enabled ? 'success' : 'neutral'}>{settings.enabled ? 'On' : 'Paused'}</StatusPill>
        </div>
        {activeRate ? (
          <p className="mt-1 text-sm text-slate-500">Accrues from {formatDateForLedger(settings.accrual_start_date, format)}</p>
        ) : (
          <p className="mt-1 text-sm text-amber-300">No rate is effective today.</p>
        )}
      </div>

      {settings.enabled && recalculationPreviewQuery.data?.has_changes ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-amber-900/80 bg-amber-950/30 px-3 py-2 text-sm text-amber-200" role="status">
            <div><p className="font-medium">Loan interest needs refresh</p><p className="mt-1 text-xs text-amber-200/80">A payment, rate, or balance change affects one or more generated months. Review the affected periods before applying the update.</p></div>
            {onRecalculate ? <Button type="button" size="sm" onClick={onRecalculate} disabled={isActionPending}><RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />Review refresh</Button> : null}
          </div>
        ) : null}

      <div className="space-y-2">
        <h4 className="text-sm font-medium text-slate-300">Rate history ({timeline.length})</h4>

        {timeline.length === 0 ? (
          <div className="rounded-md border border-dashed border-slate-700 px-3 py-4 text-center text-sm text-slate-500">No rate history has been saved yet.</div>
        ) : (
          <div className="overflow-hidden rounded-md border border-slate-800">
            <table className="w-full text-sm">
              <caption className="sr-only">Interest-rate timeline</caption>
              <thead className="bg-slate-950/70 text-xs text-slate-500">
                <tr><th scope="col" className="px-3 py-2 text-left font-medium">Effective date</th><th scope="col" className="px-3 py-2 text-right font-medium">Annual rate</th></tr>
              </thead>
              <tbody>
                {timeline.map((rate) => {
                  const isCurrent = activeRate?.effective_date === rate.effective_date
                  const isFuture = rate.effective_date > localDateIso()
                  return (
                    <tr key={`${rate.account_id}-${rate.effective_date}`} className="border-t border-slate-800">
                      <td className="px-3 py-2 text-slate-300">
                        <span className="flex items-center gap-2">
                          {formatDateForLedger(rate.effective_date, format)}
                          {isCurrent ? <StatusPill kind="success">Current</StatusPill> : isFuture ? <StatusPill kind="warning">Upcoming</StatusPill> : null}
                        </span>
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-100">{formatRate(rate.annual_rate_micropct)}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="flex justify-end gap-2">
        {onAddRate ? <Button type="button" variant="outline" size="sm" onClick={onAddRate} disabled={isActionPending}>Add rate change</Button> : null}
        {onMatchStatement ? <Button type="button" variant="outline" size="sm" onClick={onMatchStatement} disabled={isActionPending}>Match statement</Button> : null}
      </div>
    </>
  )
}
