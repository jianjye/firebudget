import { useCallback, useRef, useState } from 'react'
import { CurrencyInput } from '@/components/ui/currency-input'
import { TEXT_ASSIST_OFF } from '@/lib/textAssist'

interface AmountCellEditableProps {
  mode: 'inflow' | 'outflow'
  value: number
  onChange: (value: number) => void
  error?: string
  disabled?: boolean
  onEnterSave?: () => void
  onEscapeCancel?: () => void
}

export function AmountCellEditable({
  mode,
  value,
  onChange,
  error,
  disabled = false,
  onEnterSave,
  onEscapeCancel,
}: AmountCellEditableProps) {
  const [inputValue, setInputValue] = useState('')
  const [isEditing, setIsEditing] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  void inputRef

  const displayedAmount = mode === 'inflow'
    ? Math.max(value, 0)
    : value < 0
      ? Math.abs(value)
      : 0

  const startEditing = useCallback(() => {
    if (!isEditing) {
      setIsEditing(true)
      setInputValue(displayedAmount > 0 ? displayedAmount.toString() : '')
    }
  }, [displayedAmount, isEditing])

  const handleValueChange = useCallback((val: string) => {
    setInputValue(val)
    const cleanValue = val.replace(/[,\s]/g, '').trim()
    const numericValue = parseFloat(cleanValue)

    if (!cleanValue || Number.isNaN(numericValue)) {
      onChange(0)
      return
    }

    const absoluteValue = Math.abs(numericValue)
    onChange(mode === 'outflow' ? -absoluteValue : absoluteValue)
  }, [mode, onChange])

  const handleKeyDown = useCallback((event: React.KeyboardEvent) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      event.stopPropagation()
      onEnterSave?.()
      return
    }

    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      onEscapeCancel?.()
    }
  }, [onEnterSave, onEscapeCancel])

  const displayValue = isEditing
    ? inputValue
    : displayedAmount > 0
      ? displayedAmount.toString()
      : ''

  return (
    <div className="w-full min-w-0 space-y-1">
      <CurrencyInput
        ref={inputRef}
        {...TEXT_ASSIST_OFF}
        value={displayValue}
        onValueChange={handleValueChange}
        onFocus={startEditing}
        onBlur={() => setIsEditing(false)}
        onKeyDown={handleKeyDown}
        placeholder="0.00"
        aria-label={mode === 'outflow' ? 'Outflow' : 'Inflow'}
        className={`text-sm h-8 w-full px-1.5 text-right font-mono tabular-nums focus-visible:ring-offset-0 ${
          error ? 'border-red-500 bg-red-950 text-red-400' : ''
        }`}
        disabled={disabled}
        maxLength={12}
      />
      {error && <div className="text-xs text-red-400 text-right">{error}</div>}
    </div>
  )
}
