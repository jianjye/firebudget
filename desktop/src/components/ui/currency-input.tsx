import React from 'react'
import { NumericFormat } from 'react-number-format'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import { getNumberFormatSeparators } from '@/lib/formatters'
import type { NumberFormat } from '@/types'

interface CurrencyInputProps {
  id?: string
  value?: number | string
  onValueChange?: (value: string) => void
  placeholder?: string
  className?: string
  disabled?: boolean
  autoFocus?: boolean
  onKeyDown?: (e: React.KeyboardEvent) => void
  onBlur?: () => void
  onFocus?: () => void
  maxLength?: number
  minorUnit?: number
  numberFormat?: NumberFormat
}

const CurrencyInput = React.forwardRef<HTMLInputElement, CurrencyInputProps>(
  (
    {
      value = '',
      onValueChange,
      placeholder = '0.00',
      className,
      disabled = false,
      autoFocus = false,
      onKeyDown,
      onBlur,
      onFocus,
      maxLength = 12,
      minorUnit = 2,
      numberFormat = 'comma_dot',
      ...props
    },
    ref
  ) => {
    const separators = getNumberFormatSeparators(numberFormat)

    const handleValueChange = (values: { value: string }) => {
      if (onValueChange) {
        onValueChange(values.value ?? '')
      }
    }

    return (
      <NumericFormat
        customInput={Input}
        getInputRef={ref}
        value={value}
        onValueChange={handleValueChange}
        thousandSeparator={separators.thousandSeparator}
        decimalSeparator={separators.decimalSeparator}
        decimalScale={minorUnit}
        fixedDecimalScale={false}
        allowNegative={true}
        placeholder={placeholder}
        className={cn(
          "text-right font-mono tabular-nums",
          className
        )}
        disabled={disabled}
        autoFocus={autoFocus}
        onKeyDown={onKeyDown}
        onBlur={onBlur}
        onFocus={onFocus}
        maxLength={maxLength}
        {...props}
      />
    )
  }
)

CurrencyInput.displayName = 'CurrencyInput'

export { CurrencyInput }
