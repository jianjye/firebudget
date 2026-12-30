import { useEffect, useState } from 'react'
import { CalendarClock, X } from 'lucide-react'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { useLedgerFormat } from '@/hooks/useLedgerFormat'
import { useRecurrencePreview } from '@/hooks/useRecurringTransactions'
import { formatDate, getDatePlaceholder, parseDateInput } from '@/lib/formatters'
import { TEXT_ASSIST_OFF } from '@/lib/textAssist'
import type { RecurrenceIntervalUnit } from '@/types'

export interface RecurrenceEditorValue {
  enabled: boolean
  interval_count: number
  interval_unit: RecurrenceIntervalUnit
  /**
   * Last date an occurrence may fall on (inclusive), as YYYY-MM-DD; null never ends.
   * Holds the typed text while it is not a valid date, so saving reports it.
   */
  end_date: string | null
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

/** A real calendar date with a four-digit year, as YYYY-MM-DD, or null. */
function toEndDate(text: string, dateFormat: Parameters<typeof parseDateInput>[1]): string | null {
  const iso = parseDateInput(text, dateFormat)
  if (!iso || !ISO_DATE.test(iso) || Number(iso.slice(0, 4)) < 1900) return null
  const [year, month, day] = iso.split('-').map(Number)
  const date = new Date(Date.UTC(year, month - 1, day))
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? iso : null
}

interface RecurrenceFieldsProps {
  date: string
  value: RecurrenceEditorValue
  onChange: (value: RecurrenceEditorValue) => void
  disabled?: boolean
  canDisable?: boolean
  showToggleHint?: boolean
}

// Mirrors MAX_INTERVAL_COUNT in src-tauri/src/domain/recurring.rs.
const MAX_INTERVAL_COUNT = 999

const unitLabels: Record<RecurrenceIntervalUnit, { singular: string; plural: string }> = {
  day: { singular: 'day', plural: 'days' },
  week: { singular: 'week', plural: 'weeks' },
  month: { singular: 'month', plural: 'months' },
  year: { singular: 'year', plural: 'years' },
}

export function RecurrenceFields({
  date,
  value,
  onChange,
  disabled = false,
  canDisable = true,
  showToggleHint = false,
}: RecurrenceFieldsProps) {
  const { dateFormat } = useLedgerFormat()
  const [endText, setEndText] = useState(() => (value.end_date ? formatDate(value.end_date, dateFormat) : ''))
  // Follow outside changes (another rule opened, format switched) without fighting typing.
  useEffect(() => {
    setEndText((current) => {
      const typed = toEndDate(current, dateFormat)
      if (value.end_date === null) return current.trim() ? '' : current
      if (typed === value.end_date || current === value.end_date) return current
      return ISO_DATE.test(value.end_date) ? formatDate(value.end_date, dateFormat) : current
    })
  }, [dateFormat, value.end_date])

  const endDateValid = value.end_date === null || ISO_DATE.test(value.end_date)
  const endsBeforeStart = Boolean(endDateValid && value.end_date && date && value.end_date < date)
  const preview = useRecurrencePreview(
    value.enabled && date && endDateValid && !endsBeforeStart
      ? {
          start_date: date,
          interval_count: value.interval_count,
          interval_unit: value.interval_unit,
          count: 3,
          end_date: value.end_date,
        }
      : null,
  )
  const labels = unitLabels[value.interval_unit]
  // The first preview date is the transaction date itself, so show the ones after it.
  const nextDates = preview.data?.dates.slice(1) ?? []

  const changeEndText = (text: string) => {
    setEndText(text)
    const trimmed = text.trim()
    onChange({
      ...value,
      end_date: trimmed ? toEndDate(trimmed, dateFormat) ?? trimmed : null,
    })
  }

  return (
    <div className="border-t border-slate-700 px-3 py-3">
      <div className="flex cursor-pointer items-center justify-between gap-4">
        <label htmlFor="transaction-recurring-toggle" className="flex cursor-pointer items-center gap-2 text-sm text-slate-200">
          <CalendarClock className="h-4 w-4 text-purple-400" />
          Recurring
          {showToggleHint && !disabled && (canDisable || !value.enabled) && (
            <kbd className="rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 text-[11px] font-normal leading-none text-slate-400">R</kbd>
          )}
        </label>
        <Switch
          id="transaction-recurring-toggle"
          checked={value.enabled}
          onCheckedChange={(enabled) => onChange({ ...value, enabled })}
          disabled={disabled || !canDisable}
          className="data-[state=unchecked]:border-slate-600 data-[state=unchecked]:bg-slate-800 [&>span]:bg-slate-200"
          aria-label="Make this transaction recurring"
        />
      </div>

      {value.enabled && (
        <div className="mt-3 space-y-2.5">
          <div className="flex items-center gap-2 text-xs text-slate-300">
            <span>Every</span>
            <Input
              type="number"
              min={1}
              max={MAX_INTERVAL_COUNT}
              value={value.interval_count}
              onChange={(event) => {
                const interval = Number.parseInt(event.target.value, 10)
                // Ignore keystrokes past the cap instead of silently rewriting the number.
                if (interval > MAX_INTERVAL_COUNT) return
                onChange({
                  ...value,
                  interval_count: Number.isFinite(interval) ? Math.max(1, interval) : 1,
                })
              }}
              disabled={disabled}
              className="h-8 w-16 px-2 text-center text-xs"
              aria-label="Repeat interval"
            />
            <Select
              value={value.interval_unit}
              onValueChange={(interval_unit) => onChange({
                ...value,
                interval_unit: interval_unit as RecurrenceIntervalUnit,
              })}
              disabled={disabled}
            >
              <SelectTrigger className="h-8 flex-1 text-xs" aria-label="Repeat unit">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {(Object.keys(unitLabels) as RecurrenceIntervalUnit[]).map((unit) => (
                  <SelectItem key={unit} value={unit}>
                    {value.interval_count === 1 ? unitLabels[unit].singular : unitLabels[unit].plural}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="flex items-center gap-2 text-xs text-slate-300">
            <label htmlFor="transaction-recurring-end" className="w-9 shrink-0">Ends</label>
            <div className="relative flex-1">
              <Input
                id="transaction-recurring-end"
                {...TEXT_ASSIST_OFF}
                type="text"
                value={endText}
                onChange={(event) => changeEndText(event.target.value)}
                onBlur={() => {
                  if (value.end_date && ISO_DATE.test(value.end_date)) {
                    setEndText(formatDate(value.end_date, dateFormat))
                  }
                }}
                disabled={disabled}
                placeholder="Never"
                aria-label="End date"
                aria-invalid={!endDateValid || endsBeforeStart}
                title={`Last date, inclusive (${getDatePlaceholder(dateFormat)})`}
                className={`h-8 pr-7 font-mono text-xs ${!endDateValid || endsBeforeStart ? 'border-red-500 text-red-300' : ''}`}
              />
              {endText && !disabled && (
                <button
                  type="button"
                  className="absolute right-1 top-1/2 -translate-y-1/2 cursor-pointer rounded p-1 text-slate-500 hover:bg-slate-800 hover:text-slate-200"
                  onClick={() => changeEndText('')}
                  aria-label="Clear end date"
                  tabIndex={-1}
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
          </div>

          {/* Fixed one-line height: the popover is vertically centered, so any height change makes the calendar jump. */}
          <div
            className={`h-5 truncate text-[11px] leading-5 ${!endDateValid || endsBeforeStart ? 'text-red-400' : 'text-slate-400'}`}
            aria-live="polite"
          >
            {!endDateValid && `Enter the end date as ${getDatePlaceholder(dateFormat)}.`}
            {endsBeforeStart && 'The end date is before this date.'}
            {endDateValid && !endsBeforeStart && (
              <>
                {preview.isLoading && 'Calculating next dates…'}
                {preview.isError && 'Next dates are unavailable.'}
                {preview.data && (nextDates.length
                  ? `Next: ${nextDates.map((nextDate) => formatDate(nextDate, dateFormat)).join(' · ')}`
                  : 'No more dates after this one.')}
              </>
            )}
          </div>
          <p className="text-[10px] text-slate-500">
            Repeats every {value.interval_count} {value.interval_count === 1 ? labels.singular : labels.plural}
            {value.end_date && endDateValid && !endsBeforeStart
              ? `, last on or before ${formatDate(value.end_date, dateFormat)}.`
              : '.'}
          </p>
        </div>
      )}
    </div>
  )
}
