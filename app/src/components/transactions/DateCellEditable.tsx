import { useCallback, useEffect, useRef, useState } from 'react'
import { addDays, addMonths, isValid, parse } from 'date-fns'
import { Calendar } from '@/components/ui/calendar'
import { Input } from '@/components/ui/input'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { useLedgerFormat } from '@/hooks/useLedgerFormat'
import { cn } from '@/lib/utils'
import { FOCUSABLE_SELECTOR, focusAdjacentRowField } from '@/lib/rowFocus'
import { formatDate, getDatePlaceholder, parseDateInput } from '@/lib/formatters'
import { Button } from '@/components/ui/button'
import { RecurrenceFields, type RecurrenceEditorValue } from './RecurrenceFields'
import { TEXT_ASSIST_OFF } from '@/lib/textAssist'

interface DateCellEditableProps {
  value: string
  onChange: (value: string) => void
  error?: string
  disabled?: boolean
  recurrence?: RecurrenceEditorValue
  onRecurrenceChange?: (value: RecurrenceEditorValue) => void
  recurrenceCanDisable?: boolean
  autoFocus?: boolean
}

const DATE_STEP_KEYS: Record<string, (date: Date) => Date> = {
  ArrowLeft: (date) => addDays(date, -1),
  ArrowRight: (date) => addDays(date, 1),
  ArrowUp: (date) => addDays(date, -7),
  ArrowDown: (date) => addDays(date, 7),
  PageUp: (date) => addMonths(date, -1),
  PageDown: (date) => addMonths(date, 1),
}

export function DateCellEditable({
  value,
  onChange,
  error,
  disabled = false,
  recurrence,
  onRecurrenceChange,
  recurrenceCanDisable = true,
  autoFocus = false,
}: DateCellEditableProps) {
  const { dateFormat } = useLedgerFormat()
  const inputRef = useRef<HTMLInputElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const [isPopoverOpen, setIsPopoverOpen] = useState(false)
  const [inputValue, setInputValue] = useState(() => (value ? formatDate(value, dateFormat) : ''))
  const [displayMonth, setDisplayMonth] = useState<Date | undefined>(undefined)

  useEffect(() => {
    if (autoFocus) inputRef.current?.focus()
  }, [autoFocus])

  const parseDate = useCallback((dateString: string): Date | null => {
    if (!dateString) return null

    const isoDate = parseDateInput(dateString, dateFormat)
    if (isoDate) {
      const parsed = parse(isoDate, 'yyyy-MM-dd', new Date())
      if (isValid(parsed)) return parsed
    }

    const parsedDate = parse(dateString, 'yyyy-MM-dd', new Date())
    if (isValid(parsedDate)) {
      return parsedDate
    }

    return null
  }, [dateFormat])

  const formatDateForApi = useCallback((date: Date): string => {
    const year = date.getFullYear()
    const month = String(date.getMonth() + 1).padStart(2, '0')
    const day = String(date.getDate()).padStart(2, '0')
    return `${year}-${month}-${day}`
  }, [])

  const handleDateSelect = useCallback((date: Date | undefined) => {
    if (!date) return
    const isoDate = formatDateForApi(date)
    setInputValue(formatDate(isoDate, dateFormat))
    onChange(isoDate)
    if (!recurrence?.enabled) {
      setIsPopoverOpen(false)
      if (inputRef.current) focusAdjacentRowField(inputRef.current)
    }
  }, [dateFormat, formatDateForApi, onChange, recurrence?.enabled])

  const handleInputChange = useCallback((event: React.ChangeEvent<HTMLInputElement>) => {
    const newValue = event.target.value
    setInputValue(newValue)

    const parsedDate = parseDate(newValue)
    if (parsedDate) {
      setDisplayMonth(parsedDate)
      onChange(formatDateForApi(parsedDate))
    } else {
      onChange(newValue)
    }
  }, [formatDateForApi, onChange, parseDate])

  const handleInputBlur = useCallback(() => {
    const formatted = value ? formatDate(value, dateFormat) : ''
    if (inputValue !== formatted) {
      setInputValue(formatted)
    }
  }, [dateFormat, inputValue, value])

  const currentDate = parseDate(value)
  const canToggleRecurrence = Boolean(recurrence && onRecurrenceChange && !disabled && (recurrenceCanDisable || !recurrence.enabled))

  const getRecurrenceFields = useCallback(
    () => Array.from(contentRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR) ?? []),
    [],
  )

  const focusIntervalField = useCallback(() => {
    const intervalField = contentRef.current?.querySelector<HTMLInputElement>('input:not([disabled])')
    if (!intervalField) return false
    intervalField.focus()
    intervalField.select()
    return true
  }, [])

  // Turning recurrence on (by R or the switch) jumps straight to the frequency so it can be typed.
  const wasRecurring = useRef(recurrence?.enabled)
  useEffect(() => {
    const enabled = recurrence?.enabled
    if (enabled && !wasRecurring.current && isPopoverOpen) focusIntervalField()
    wasRecurring.current = enabled
  }, [focusIntervalField, isPopoverOpen, recurrence?.enabled])

  const closeAndMoveOn = useCallback(() => {
    setIsPopoverOpen(false)
    if (inputRef.current) focusAdjacentRowField(inputRef.current)
  }, [])

  const handleInputKeyDown = useCallback((event: React.KeyboardEvent<HTMLInputElement>) => {
    if (!isPopoverOpen) return

    const step = DATE_STEP_KEYS[event.key]
    if (step && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
      event.preventDefault()
      const nextDate = step(currentDate ?? new Date())
      const isoDate = formatDateForApi(nextDate)
      setInputValue(formatDate(isoDate, dateFormat))
      setDisplayMonth(nextDate)
      onChange(isoDate)
      return
    }

    if (event.key === 'Enter' && !event.shiftKey) {
      // Confirm the date and move on instead of saving the whole row.
      event.preventDefault()
      event.stopPropagation()
      closeAndMoveOn()
      return
    }

    // R can't appear in a typed date, so it's free to toggle recurrence.
    if (event.key.toLowerCase() === 'r' && !event.metaKey && !event.ctrlKey && !event.altKey) {
      event.preventDefault()
      if (canToggleRecurrence && recurrence && onRecurrenceChange) {
        onRecurrenceChange({ ...recurrence, enabled: !recurrence.enabled })
      }
      return
    }

    // With recurrence on, Tab walks into its settings before moving on to the next field.
    if (event.key === 'Tab' && !event.shiftKey && recurrence?.enabled) {
      if (focusIntervalField()) event.preventDefault()
    }
  }, [canToggleRecurrence, closeAndMoveOn, currentDate, dateFormat, focusIntervalField, formatDateForApi, isPopoverOpen, onChange, onRecurrenceChange, recurrence])

  const handleContentKeyDown = useCallback((event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Enter') {
      // Keep Enter inside the calendar from saving the row.
      event.stopPropagation()
      if (event.target instanceof HTMLInputElement) {
        event.preventDefault()
        closeAndMoveOn()
      }
      return
    }

    // R from the frequency field turns recurrence back off and returns to the date.
    if (
      event.key.toLowerCase() === 'r' && !event.metaKey && !event.ctrlKey && !event.altKey
      && event.target instanceof HTMLInputElement && canToggleRecurrence && recurrence && onRecurrenceChange
    ) {
      event.preventDefault()
      onRecurrenceChange({ ...recurrence, enabled: false })
      inputRef.current?.focus()
      return
    }

    if (event.key !== 'Tab') return
    const fields = getRecurrenceFields()
    const index = fields.indexOf(event.target as HTMLElement)
    if (index === -1) return

    if (!event.shiftKey && index === fields.length - 1) {
      event.preventDefault()
      closeAndMoveOn()
    } else if (event.shiftKey && index === 0) {
      event.preventDefault()
      inputRef.current?.focus()
    }
  }, [canToggleRecurrence, closeAndMoveOn, getRecurrenceFields, onRecurrenceChange, recurrence])


  const openPopover = useCallback(() => {
    if (disabled) return
    setDisplayMonth(currentDate ?? undefined)
    setIsPopoverOpen(true)
  }, [currentDate, disabled])

  return (
    <div className="w-full min-w-0 space-y-1">
      <Popover open={isPopoverOpen} onOpenChange={setIsPopoverOpen}>
        <PopoverAnchor asChild>
          <Input
            ref={inputRef}
            {...TEXT_ASSIST_OFF}
            type="text"
            value={inputValue}
            onChange={handleInputChange}
            onBlur={handleInputBlur}
            onFocus={openPopover}
            onClick={openPopover}
            onKeyDown={handleInputKeyDown}
            aria-label="Date"
            placeholder={getDatePlaceholder(dateFormat)}
            className={cn(
              'h-8 w-full cursor-pointer px-1.5 text-center font-mono text-xs focus-visible:ring-offset-0 md:text-xs',
              error ? 'border-red-500 bg-red-950 text-red-400' : '',
            )}
            disabled={disabled}
          />
        </PopoverAnchor>
        <PopoverContent
          className="w-[250px] p-0 bg-slate-900 border-slate-700"
          side="right"
          align="center"
          collisionPadding={12}
          // Keep typing and arrow keys in the date input while the calendar is open.
          ref={contentRef}
          onKeyDown={handleContentKeyDown}
          onOpenAutoFocus={(event) => event.preventDefault()}
          onEscapeKeyDown={(event) => {
            // From the recurrence settings, Escape goes back to the date with the calendar still open.
            if (contentRef.current?.contains(document.activeElement)) {
              event.preventDefault()
              inputRef.current?.focus()
            }
          }}
          onCloseAutoFocus={(event) => event.preventDefault()}
          onInteractOutside={(event) => {
            if (event.target === inputRef.current) event.preventDefault()
          }}
        >
          <Calendar
            mode="single"
            fixedWeeks
            month={displayMonth ?? currentDate ?? undefined}
            onMonthChange={setDisplayMonth}
            selected={currentDate || undefined}
            onSelect={handleDateSelect}
            className="w-full rounded-none border-0 bg-slate-900"
            classNames={{
              root: 'w-full',
              month: 'w-full',
              table: 'w-full border-collapse',
            }}
          />
          {recurrence && onRecurrenceChange && (
            <RecurrenceFields
              date={value}
              value={recurrence}
              onChange={onRecurrenceChange}
              disabled={disabled}
              canDisable={recurrenceCanDisable}
              showToggleHint
            />
          )}
          {recurrence?.enabled && (
            <div className="flex justify-end border-t border-slate-700 px-3 py-2">
              <Button
                type="button"
                size="sm"
                className="h-7 px-3 text-xs"
                onClick={closeAndMoveOn}
              >
                Done
              </Button>
            </div>
          )}
        </PopoverContent>
      </Popover>
      {error && <div className="text-xs text-red-400">{error}</div>}
    </div>
  )
}
