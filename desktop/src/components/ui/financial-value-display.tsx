import { cn } from "@/lib/utils"
import { formatCurrency, formatAmount } from "@/lib/formatters"
import { useLedgerFormat } from "@/hooks/useLedgerFormat"

interface FinancialValueDisplayProps {
  /** Amount in dollars (can be decimal) */
  value: number
  /** Additional CSS classes */
  className?: string
  /** Whether to show color (green/red) based on sign. Default: true */
  colorize?: boolean
  /** Invert color logic (positive=red, negative=green, e.g., for expenses). Default: false */
  invertColor?: boolean
  /** Whether to show zero as neutral color. Default: true */
  zeroNeutral?: boolean
  /** Whether to show currency symbol ($). Default: true */
  showSymbol?: boolean
}

/**
 * Displays financial values with consistent formatting:
 * - Monospace font with tabular numbers for proper alignment
 * - Automatic color coding (green for positive, red for negative)
 * - Supports color inversion for expense contexts
 * - Respects ledger's currency and number format settings
 */
export function FinancialValueDisplay({
  value,
  className,
  colorize = true,
  invertColor = false,
  zeroNeutral = true,
  showSymbol = true,
}: FinancialValueDisplayProps) {
  const { currency, numberFormat, minorUnit } = useLedgerFormat()

  // Determine color class based on value and props
  const getColorClass = (): string => {
    if (!colorize) return ""

    if (zeroNeutral && value === 0) {
      return "text-slate-400"
    }

    const isPositive = value > 0
    const isNegative = value < 0

    if (invertColor) {
      // Inverted logic: positive=red (bad), negative=green (good)
      if (isPositive) return "text-red-400"
      if (isNegative) return "text-emerald-400"
    } else {
      // Normal logic: positive=green (good), negative=red (bad)
      if (isPositive) return "text-emerald-400"
      if (isNegative) return "text-red-400"
    }

    return ""
  }

  return (
    <span
      className={cn(
        "font-mono tabular-nums",
        getColorClass(),
        className
      )}
    >
      {showSymbol
        ? formatCurrency(value, currency, numberFormat, minorUnit)
        : formatAmount(value, numberFormat, minorUnit)}
    </span>
  )
}
