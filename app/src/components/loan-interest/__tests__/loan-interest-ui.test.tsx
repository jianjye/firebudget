import { fireEvent, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { render } from '@testing-library/react'
import type { LoanInterestProjection } from '@/types'
import { LoanInterestProjectionSummary } from '../index'
import { daysInMonth, isMonthEnd, parseRateInput } from '../common'

vi.mock('@/hooks/useLedgerFormat', () => ({
  useLedgerFormat: () => ({
    currency: 'MYR',
    currencySymbol: 'RM',
    minorUnit: 2,
    dateFormat: 'YMD',
    numberFormat: 'comma_dot',
  }),
}))

vi.mock('@/hooks/useLoanInterest', () => ({
  useLoanInterestProjection: () => ({
    data: undefined,
    isLoading: false,
    isFetching: false,
    error: null,
    refetch: vi.fn(),
  }),
}))

const PROJECTION: LoanInterestProjection = {
  account_id: 'loan-1',
  year: 2026,
  month: 9,
  opening_balance_minor: -2500000,
  interest_amount_minor: 10548,
  calculation: {
    year: 2026,
    month: 9,
    period_start: '2026-09-01',
    period_end: '2026-09-30',
    opening_balance_minor: -2500000,
    debt_magnitude_minor: 2500000,
    days_in_period: 30,
    interest_amount_minor: 10548,
    calculation_version: 1,
    segments: [
      { period_start: '2026-09-01', period_end: '2026-09-17', days: 17, annual_rate_micropct: 5350000 },
      { period_start: '2026-09-18', period_end: '2026-09-30', days: 13, annual_rate_micropct: 4850000 },
    ],
  },
}

describe('loan-interest UI contracts', () => {
  it('parses percentage input into precise micropct values', () => {
    expect(parseRateInput('4.85')).toBe(4_850_000)
    expect(parseRateInput('4,85')).toBe(4_850_000)
    expect(parseRateInput('101')).toBeNull()
    expect(parseRateInput('')).toBeNull()
  })

  it('handles calendar month lengths and month-end checkpoints', () => {
    expect(daysInMonth(2024, 2)).toBe(29)
    expect(daysInMonth(2026, 6)).toBe(30)
    expect(daysInMonth(2026, 7)).toBe(31)
    expect(isMonthEnd('2026-02-28')).toBe(true)
    expect(isMonthEnd('2024-02-28')).toBe(false)
  })

  it('keeps the payment-timing rule visible and expands a mid-month breakdown', () => {
    render(<LoanInterestProjectionSummary projection={PROJECTION} />)

    expect(screen.queryByText(/payments during this month affect the following month/i)).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /show september 2026 calculation/i }))
    expect(screen.getByText(/payments during this month affect the following month/i)).toBeInTheDocument()
    expect(screen.getByText('5.35%')).toBeInTheDocument()
    expect(screen.getByText('4.85%')).toBeInTheDocument()
    expect(screen.getByText('17')).toBeInTheDocument()
    expect(screen.getByText('13')).toBeInTheDocument()
  })
})

