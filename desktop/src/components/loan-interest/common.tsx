import { AlertCircle, CheckCircle2, History, Loader2, RefreshCw } from 'lucide-react'
import type { ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { formatCurrencyFromMinor, formatDateLong } from '@/lib/formatters'
import { cn } from '@/lib/utils'
import type { DateFormat, LoanInterestProjection, NumberFormat } from '@/types'

export const LOAN_INTEREST_METHOD_LABEL = 'Monthly reducing balance · Actual/365'

export interface LoanCurrencyFormat {
  currency: string
  numberFormat: NumberFormat
  minorUnit: number
  dateFormat?: DateFormat
}

export function formatMinor(
  valueMinor: number,
  format: LoanCurrencyFormat,
): string {
  return formatCurrencyFromMinor(
    valueMinor,
    format.currency,
    format.numberFormat,
    format.minorUnit,
  )
}

export function formatRate(annualRateMicropct: number): string {
  return `${(annualRateMicropct / 1_000_000).toFixed(2)}%`
}

export function rateInputValue(annualRateMicropct: number): string {
  return (annualRateMicropct / 1_000_000).toFixed(2)
}

export function parseRateInput(value: string): number | null {
  const normalized = value.trim().replace(',', '.')
  if (!normalized) return null
  const parsed = Number(normalized)
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100) return null
  return Math.round(parsed * 1_000_000)
}

export function monthLabel(year: number, month: number): string {
  return new Intl.DateTimeFormat('en-US', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(Date.UTC(year, month - 1, 1)))
}

export function monthKey(year: number, month: number): string {
  return `${year}-${String(month).padStart(2, '0')}`
}

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate()
}

export function localDateIso(date = new Date()): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

export function lastDayOfMonth(date: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date)
  if (!match) return ''
  const year = Number(match[1])
  const month = Number(match[2])
  if (!Number.isInteger(year) || month < 1 || month > 12) return ''
  return `${match[1]}-${match[2]}-${String(daysInMonth(year, month)).padStart(2, '0')}`
}

export function isMonthEnd(date: string): boolean {
  return Boolean(date) && date === lastDayOfMonth(date)
}

export function parseDateParts(date: string): { year: number; month: number; day: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date)
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return null
  return { year, month, day }
}

export function formatDateForLedger(date: string, format: LoanCurrencyFormat): string {
  return formatDateLong(date, format.dateFormat ?? 'MDY')
}

export function projectionMonth(projection: LoanInterestProjection): string {
  return monthLabel(projection.year, projection.month)
}

export function LoadingState({ label = 'Loading loan interest' }: { label?: string }) {
  return (
    <div className="flex items-center gap-2 rounded-md border border-slate-800 bg-slate-950/60 px-3 py-3 text-sm text-slate-400" role="status" aria-live="polite">
      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
      <span>{label}…</span>
    </div>
  )
}

export function ErrorState({
  message = 'Unable to load loan interest.',
  onRetry,
  retrying = false,
}: {
  message?: string
  onRetry?: () => void
  retrying?: boolean
}) {
  return (
    <div className="flex items-start gap-3 rounded-md border border-red-900/80 bg-red-950/30 px-3 py-3 text-sm text-red-200" role="alert">
      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <p>{message}</p>
        {onRetry ? (
          <Button type="button" variant="outline" size="sm" className="mt-2" onClick={onRetry} disabled={retrying}>
            <RefreshCw className={cn('h-3.5 w-3.5', retrying && 'animate-spin')} aria-hidden="true" />
            Retry
          </Button>
        ) : null}
      </div>
    </div>
  )
}

export function EmptyState({
  title,
  description,
}: {
  title: string
  description: string
}) {
  return (
    <div className="rounded-md border border-dashed border-slate-700 bg-slate-950/40 px-4 py-5 text-center">
      <p className="text-sm font-medium text-slate-200">{title}</p>
      <p className="mt-1 text-xs leading-relaxed text-slate-500">{description}</p>
    </div>
  )
}

export function StatusPill({
  kind,
  children,
}: {
  kind: 'success' | 'warning' | 'neutral' | 'danger'
  children: ReactNode
}) {
  const classes = {
    success: 'border-emerald-800 bg-emerald-950/40 text-emerald-300',
    warning: 'border-amber-800 bg-amber-950/40 text-amber-300',
    neutral: 'border-slate-700 bg-slate-900 text-slate-300',
    danger: 'border-red-800 bg-red-950/40 text-red-300',
  }[kind]

  return (
    <span className={cn('inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium', classes)}>
      {kind === 'success' ? <CheckCircle2 className="h-3 w-3" aria-hidden="true" /> : null}
      {children}
    </span>
  )
}

export function DifferenceValue({
  valueMinor,
  format,
}: {
  valueMinor: number
  format: LoanCurrencyFormat
}) {
  const label = valueMinor === 0 ? 'No difference' : valueMinor > 0 ? 'Increase' : 'Decrease'
  return (
    <span className={cn('font-mono tabular-nums', valueMinor > 0 ? 'text-amber-300' : valueMinor < 0 ? 'text-emerald-300' : 'text-slate-300')}>
      <span className="sr-only">{label}: </span>
      {valueMinor > 0 ? '+' : ''}{formatMinor(valueMinor, format)}
    </span>
  )
}

export function ProjectionAmount({
  projection,
  format,
}: {
  projection: LoanInterestProjection
  format: LoanCurrencyFormat
}) {
  return <span className="font-mono tabular-nums text-amber-300">{formatMinor(projection.interest_amount_minor, format)}</span>
}

/**
 * Renders the calculation engine's effective-date segments. Keeping this
 * presentation shared means historical and current-month previews describe
 * the same Actual/365 breakdown without reimplementing any formula in UI.
 */
export function ProjectionSegmentBreakdown({
  projection,
  format,
  heading = 'Mid-month rate split',
}: {
  projection: LoanInterestProjection
  format: LoanCurrencyFormat
  heading?: string
}) {
  if (projection.calculation.segments.length <= 1) return null

  return (
    <div className="rounded-md border border-purple-900/60 bg-purple-950/20 p-3">
      <p className="flex items-center gap-2 text-sm font-medium text-slate-200">
        <History className="h-4 w-4 text-purple-300" aria-hidden="true" />
        {heading}
      </p>
      <p className="mt-1 text-xs leading-relaxed text-slate-400">
        The month keeps one opening balance while days are split between effective rates. Payments during a month affect the following month’s interest.
      </p>
      <div className="mt-3 space-y-2">
        {projection.calculation.segments.map((segment, index) => (
          <div
            key={`${projection.year}-${projection.month}-${segment.period_start}-${index}`}
            className="flex flex-wrap items-center justify-between gap-2 rounded border border-slate-800 bg-slate-950/50 px-2.5 py-2 text-xs"
          >
            <span className="text-slate-300">
              {formatDateForLedger(segment.period_start, format)} – {formatDateForLedger(segment.period_end, format)}
            </span>
            <span className="font-mono tabular-nums text-slate-400">
              {segment.days} days at {formatRate(segment.annual_rate_micropct)}
            </span>
          </div>
        ))}
      </div>
    </div>
  )
}
