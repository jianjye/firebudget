import { useEffect, useState } from 'react'
import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/utils'
import { parseDateParts } from './common'

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const

export interface LoanInterestMonthPickerFieldProps {
  id: string
  value: string
  onChange: (value: string) => void
  placeholder?: string
  disabled?: boolean
  invalid?: boolean
  describedBy?: string
}

function yearFromValue(value: string): number {
  return parseDateParts(value)?.year ?? new Date().getFullYear()
}

/** Month-only control for domain dates that are always stored on the first. */
export function LoanInterestMonthPickerField({
  id,
  value,
  onChange,
  placeholder = 'Choose a month',
  disabled = false,
  invalid = false,
  describedBy,
}: LoanInterestMonthPickerFieldProps) {
  const [open, setOpen] = useState(false)
  const [displayYear, setDisplayYear] = useState(() => yearFromValue(value))
  const selected = parseDateParts(value)

  useEffect(() => {
    if (open) setDisplayYear(yearFromValue(value))
  }, [open, value])

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          id={id}
          type="button"
          variant="outline"
          disabled={disabled}
          aria-invalid={invalid}
          aria-describedby={describedBy}
          className={cn(
            'h-10 w-full justify-between border-slate-700 bg-slate-950 px-3 font-normal text-slate-100 hover:bg-slate-900 hover:text-slate-100',
            !value && 'text-slate-400',
            invalid && 'border-red-500',
          )}
        >
          <span className="flex min-w-0 items-center gap-2">
            <CalendarDays className="h-4 w-4 shrink-0 text-slate-500" aria-hidden="true" />
            <span className="truncate font-mono tabular-nums">{value || placeholder}</span>
          </span>
          <ChevronDown className="h-4 w-4 shrink-0 text-slate-500" aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-72 border border-slate-700 bg-slate-900 p-3" align="start">
        <div className="mb-3 flex items-center justify-between">
          <Button type="button" size="icon" variant="ghost" aria-label="Previous year" onClick={() => setDisplayYear((year) => year - 1)}><ChevronLeft className="h-4 w-4" aria-hidden="true" /></Button>
          <span className="font-mono text-sm font-semibold tabular-nums text-slate-100">{displayYear}</span>
          <Button type="button" size="icon" variant="ghost" aria-label="Next year" onClick={() => setDisplayYear((year) => year + 1)}><ChevronRight className="h-4 w-4" aria-hidden="true" /></Button>
        </div>
        <div className="grid grid-cols-3 gap-2" role="group" aria-label={`Choose a month in ${displayYear}`}>
          {MONTHS.map((month, index) => {
            const monthNumber = index + 1
            const isSelected = selected?.year === displayYear && selected.month === monthNumber
            return (
              <Button
                key={month}
                type="button"
                size="sm"
                variant={isSelected ? 'default' : 'ghost'}
                aria-pressed={isSelected}
                onClick={() => {
                  onChange(`${displayYear}-${String(monthNumber).padStart(2, '0')}-01`)
                  setOpen(false)
                }}
              >
                {month}
              </Button>
            )
          })}
        </div>
      </PopoverContent>
    </Popover>
  )
}
