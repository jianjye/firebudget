import type { DateFormat, NumberFormat } from '@/types'

const NUMBER_FORMAT_LOCALES: Record<NumberFormat, string> = {
  comma_dot: 'en-US',
  dot_comma: 'de-DE',
  space_comma: 'fr-FR',
}

const formatterCache = new Map<string, Intl.NumberFormat>()

export function normalizeCurrency(currency: string): string {
  const value = currency.trim().toUpperCase()
  return /^[A-Z]{3}$/.test(value) ? value : 'USD'
}

export function getDefaultCurrencyMinorUnit(currency: string): number {
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: normalizeCurrency(currency),
    }).resolvedOptions().maximumFractionDigits ?? 2
  } catch {
    return 2
  }
}

export function getMinorUnitFactor(minorUnit: number): number {
  return 10 ** Math.max(0, minorUnit)
}

export function minorToAmount(valueMinor: number | null | undefined, minorUnit: number): number {
  return (valueMinor ?? 0) / getMinorUnitFactor(minorUnit)
}

export function amountToMinor(value: number, minorUnit: number): number {
  const normalized = value.toFixed(Math.max(0, minorUnit))
  return parseNormalizedAmountToMinor(normalized, minorUnit) ?? Math.round(value * getMinorUnitFactor(minorUnit))
}

export function getNumberFormatSeparators(numberFormat: NumberFormat): {
  thousandSeparator: string
  decimalSeparator: string
} {
  switch (numberFormat) {
    case 'dot_comma':
      return { thousandSeparator: '.', decimalSeparator: ',' }
    case 'space_comma':
      return { thousandSeparator: ' ', decimalSeparator: ',' }
    case 'comma_dot':
    default:
      return { thousandSeparator: ',', decimalSeparator: '.' }
  }
}

function getNumberFormatter(
  currency: string,
  numberFormat: NumberFormat,
  style: 'currency' | 'decimal',
  minorUnit = getDefaultCurrencyMinorUnit(currency),
): Intl.NumberFormat {
  const key = `${style}:${currency}:${numberFormat}:${minorUnit}`
  let formatter = formatterCache.get(key)

  if (!formatter) {
    const locale = NUMBER_FORMAT_LOCALES[numberFormat]
    const options: Intl.NumberFormatOptions = {
      minimumFractionDigits: minorUnit,
      maximumFractionDigits: minorUnit,
    }

    if (style === 'currency') {
      options.style = 'currency'
      options.currency = normalizeCurrency(currency)
    }

    formatter = new Intl.NumberFormat(locale, options)
    formatterCache.set(key, formatter)
  }

  return formatter
}

export function formatCurrency(
  amount: number,
  currency: string,
  numberFormat: NumberFormat,
  minorUnit = getDefaultCurrencyMinorUnit(currency),
): string {
  return getNumberFormatter(currency, numberFormat, 'currency', minorUnit).format(amount)
}

export function formatCurrencyFromMinor(
  valueMinor: number,
  currency: string,
  numberFormat: NumberFormat,
  minorUnit = getDefaultCurrencyMinorUnit(currency),
): string {
  return formatCurrency(minorToAmount(valueMinor, minorUnit), currency, numberFormat, minorUnit)
}

export function formatAmount(
  amount: number,
  numberFormat: NumberFormat,
  minorUnit = 2,
): string {
  return getNumberFormatter('USD', numberFormat, 'decimal', minorUnit).format(amount)
}

export function formatAmountFromMinor(
  valueMinor: number,
  numberFormat: NumberFormat,
  minorUnit: number,
): string {
  return formatAmount(minorToAmount(valueMinor, minorUnit), numberFormat, minorUnit)
}

export function getCurrencySymbol(currency: string): string {
  try {
    const parts = new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: normalizeCurrency(currency),
      currencyDisplay: 'narrowSymbol',
    }).formatToParts(0)
    return parts.find((part) => part.type === 'currency')?.value || currency
  } catch {
    return currency
  }
}

export function formatCurrencyCompact(
  amount: number,
  currency: string,
  numberFormat: NumberFormat,
): string {
  const key = `compact:${currency}:${numberFormat}`
  let formatter = formatterCache.get(key)

  if (!formatter) {
    const locale = NUMBER_FORMAT_LOCALES[numberFormat]
    formatter = new Intl.NumberFormat(locale, {
      style: 'currency',
      currency: normalizeCurrency(currency),
      minimumFractionDigits: 0,
      maximumFractionDigits: 0,
    })
    formatterCache.set(key, formatter)
  }

  return formatter.format(amount)
}

const DATE_FORMAT_PATTERNS: Record<DateFormat, string> = {
  MDY: 'MM/DD/YYYY',
  DMY: 'DD/MM/YYYY',
  YMD: 'YYYY-MM-DD',
}

export function formatDate(dateStr: string, dateFormat: DateFormat): string {
  if (!dateStr) return ''

  const parts = dateStr.split('T')[0].split('-')
  if (parts.length < 3) return dateStr

  const [year, month, day] = parts

  switch (dateFormat) {
    case 'MDY':
      return `${month}/${day}/${year}`
    case 'DMY':
      return `${day}/${month}/${year}`
    case 'YMD':
      return `${year}-${month}-${day}`
    default:
      return dateStr
  }
}

export function formatDateLong(dateStr: string, dateFormat: DateFormat): string {
  if (!dateStr) return ''

  const date = new Date(dateStr)
  if (Number.isNaN(date.getTime())) return dateStr

  const day = date.getUTCDate()
  const month = date.toLocaleDateString('en-US', { month: 'long', timeZone: 'UTC' })
  const year = date.getUTCFullYear()

  switch (dateFormat) {
    case 'DMY':
      return `${day} ${month} ${year}`
    case 'YMD':
      return `${year} ${month} ${day}`
    case 'MDY':
    default:
      return `${month} ${day}, ${year}`
  }
}

export function getDatePlaceholder(dateFormat: DateFormat): string {
  return DATE_FORMAT_PATTERNS[dateFormat]
}

export function parseDateInput(input: string, dateFormat: DateFormat): string | null {
  if (!input) return null

  const trimmed = input.trim()
  const separator = dateFormat === 'YMD' ? '-' : '/'
  const parts = trimmed.split(separator)
  if (parts.length !== 3) return null

  let year: string
  let month: string
  let day: string

  switch (dateFormat) {
    case 'MDY':
      ;[month, day, year] = parts
      break
    case 'DMY':
      ;[day, month, year] = parts
      break
    case 'YMD':
      ;[year, month, day] = parts
      break
    default:
      return null
  }

  const y = parseInt(year, 10)
  const m = parseInt(month, 10)
  const d = parseInt(day, 10)
  if (Number.isNaN(y) || Number.isNaN(m) || Number.isNaN(d)) return null
  if (m < 1 || m > 12 || d < 1 || d > 31) return null

  return `${year.padStart(4, '0')}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`
}

export function formatCurrencyForCSV(
  amount: number,
  numberFormat: NumberFormat,
  minorUnit = 2,
): string {
  const formatted = amount.toFixed(Math.max(0, minorUnit))
  switch (numberFormat) {
    case 'dot_comma':
    case 'space_comma':
      return formatted.replace('.', ',')
    case 'comma_dot':
    default:
      return formatted
  }
}

export function formatMinorForInput(valueMinor: number, minorUnit: number): string {
  if (!valueMinor) return ''
  return minorToAmount(valueMinor, minorUnit).toFixed(Math.max(0, minorUnit))
}

export function normalizeEnteredAmount(raw: string, numberFormat: NumberFormat): string {
  const trimmed = raw.trim()
  if (!trimmed) return ''

  switch (numberFormat) {
    case 'dot_comma':
      return trimmed.replace(/\./g, '').replace(/[ \u00A0]/g, '').replace(',', '.')
    case 'space_comma':
      return trimmed.replace(/[ \u00A0]/g, '').replace(',', '.')
    case 'comma_dot':
    default:
      return trimmed.replace(/,/g, '').replace(/[ \u00A0]/g, '')
  }
}

export function parseNormalizedAmountToMinor(raw: string, minorUnit: number): number | null {
  const trimmed = raw.trim()
  if (!trimmed) return 0

  const negative = trimmed.startsWith('-')
  const unsigned = negative || trimmed.startsWith('+') ? trimmed.slice(1) : trimmed
  const parts = unsigned.split('.')
  if (parts.length > 2) return null

  const [whole = '', fraction = ''] = parts
  if (!whole && !fraction) return null
  if (!/^\d*$/.test(whole) || !/^\d*$/.test(fraction)) return null
  if (fraction.length > minorUnit) return null

  const factor = getMinorUnitFactor(minorUnit)
  const wholeValue = whole ? Number.parseInt(whole, 10) : 0
  if (!Number.isSafeInteger(wholeValue)) return null

  const paddedFraction = fraction.padEnd(minorUnit, '0')
  const fractionValue = paddedFraction ? Number.parseInt(paddedFraction, 10) : 0
  if (!Number.isSafeInteger(fractionValue)) return null

  const total = wholeValue * factor + fractionValue
  return negative ? -total : total
}

export function parseAmountToMinor(
  raw: string,
  minorUnit: number,
  numberFormat: NumberFormat,
): number | null {
  return parseNormalizedAmountToMinor(normalizeEnteredAmount(raw, numberFormat), minorUnit)
}
