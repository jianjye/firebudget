import { useLedger } from './useLedgers'
import { useLedgerContext } from './useLedgerContext'
import type { DateFormat, NumberFormat } from '@/types'

export interface LedgerFormat {
  currency: string
  currencySymbol: string
  minorUnit: number
  dateFormat: DateFormat
  numberFormat: NumberFormat
}

const DEFAULTS: LedgerFormat = {
  currency: 'USD',
  currencySymbol: '$',
  minorUnit: 2,
  dateFormat: 'MDY',
  numberFormat: 'comma_dot',
}

export function useLedgerFormat(): LedgerFormat {
  const ledgerId = useLedgerContext()
  const { ledger } = useLedger(ledgerId)

  if (!ledger) return DEFAULTS

  return {
    currency: ledger.currency || DEFAULTS.currency,
    currencySymbol: ledger.currency_symbol || DEFAULTS.currencySymbol,
    minorUnit: ledger.currency_minor_unit ?? DEFAULTS.minorUnit,
    dateFormat: ledger.date_format || DEFAULTS.dateFormat,
    numberFormat: ledger.number_format || DEFAULTS.numberFormat,
  }
}
