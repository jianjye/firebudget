import { fireEvent, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { render } from '@testing-library/react'
import type { LoanInterestConfigurationPreview, LoanInterestDetails, LoanInterestRateChangePreview } from '@/types'
import { LoanInterestMonthPickerField } from '../LoanInterestMonthPickerField'
import { statementOwedToSignedBalanceMinor } from '../LoanInterestMatchStatementDialog'
import { LoanInterestRateChangeDialog } from '../LoanInterestRateDialog'
import { LoanInterestSettingsOverview } from '../LoanInterestSettings'
import { LoanInterestSetupDialog } from '../LoanInterestSetup'

const previewActivation = vi.fn()
const configure = vi.fn()
const previewRecalculation = vi.fn()
const previewRateChange = vi.fn()
const addRate = vi.fn()

function pickOctoberInRateDialog() {
  fireEvent.click(screen.getByLabelText('Effective date'))
  fireEvent.click(screen.getByRole('button', { name: 'Oct' }))
}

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
  useLoanInterestMutations: () => ({
    previewLoanInterestConfiguration: previewActivation,
    configurationPreviewMutation: { isPending: false },
    configureLoanInterest: configure,
    configureMutation: { isPending: false },
    previewLoanInterestRateChange: previewRateChange,
    ratePreviewMutation: { isPending: false },
    addLoanInterestRate: addRate,
    addRateMutation: { isPending: false },
    matchLoanStatement: vi.fn(),
    matchStatementMutation: { isPending: false },
    useLoanInterestRecalculationPreview: previewRecalculation,
  }),
  useLoanInterestRecalculationPreview: (...args: unknown[]) => previewRecalculation(...args),
  useLoanInterestProjection: () => ({ data: undefined, isLoading: false, error: null, isFetching: false, refetch: vi.fn() }),
}))

const ACTIVATION_PREVIEW: LoanInterestConfigurationPreview = {
  account_id: 'loan-1',
  ledger_id: 'ledger-1',
  method: 'monthly_opening_actual_365',
  accrual_start_date: '2026-01-01',
  annual_rate_micropct: 4_850_000,
  projections: [{
    account_id: 'loan-1', year: 2026, month: 1, opening_balance_minor: -100_000,
    interest_amount_minor: 1_000,
    calculation: {
      year: 2026, month: 1, period_start: '2026-01-01', period_end: '2026-01-31',
      opening_balance_minor: -100_000, debt_magnitude_minor: 100_000, days_in_period: 31,
      interest_amount_minor: 1_000, calculation_version: 1, segments: [],
    },
  }],
  completed_month_count: 1,
  total_completed_interest_minor: 1_000,
  first_opening_balance_minor: -100_000,
  current_projection: {
    account_id: 'loan-1', year: 2026, month: 8, opening_balance_minor: -99_000,
    interest_amount_minor: 900,
    calculation: {
      year: 2026, month: 8, period_start: '2026-08-01', period_end: '2026-08-31',
      opening_balance_minor: -99_000, debt_magnitude_minor: 99_000, days_in_period: 31,
      interest_amount_minor: 900, calculation_version: 1, segments: [],
    },
  },
}

const DETAILS: LoanInterestDetails = {
  settings: {
    account_id: 'loan-1', ledger_id: 'ledger-1', method: 'monthly_opening_actual_365',
    accrual_start_date: '2026-01-01', payee: 'Loan interest', enabled: true,
    created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
  },
  rates: [{ account_id: 'loan-1', effective_date: '2026-01-01', annual_rate_micropct: 4_850_000, created_at: '', updated_at: '' }],
  postings: [],
}

const RATE_CHANGE_PREVIEW: LoanInterestRateChangePreview = {
  account_id: 'loan-1',
  effective_date: '2026-08-18',
  annual_rate_micropct: 5_350_000,
  affected_periods: [],
  current_projection: {
    account_id: 'loan-1', year: 2026, month: 8, opening_balance_minor: -100_000,
    interest_amount_minor: 431,
    calculation: {
      year: 2026, month: 8, period_start: '2026-08-01', period_end: '2026-08-31',
      opening_balance_minor: -100_000, debt_magnitude_minor: 100_000, days_in_period: 31,
      interest_amount_minor: 431, calculation_version: 1,
      segments: [
        { period_start: '2026-08-01', period_end: '2026-08-17', days: 17, annual_rate_micropct: 4_850_000 },
        { period_start: '2026-08-18', period_end: '2026-08-31', days: 14, annual_rate_micropct: 5_350_000 },
      ],
    },
  },
  recalculates_through: null,
  reconciled_period_count: 0,
}

describe('loan-interest dialog contracts', () => {
  it('automatically previews the ledger impact before turning on interest', async () => {
    previewActivation.mockResolvedValue(ACTIVATION_PREVIEW)
    configure.mockResolvedValue(DETAILS)
    render(<LoanInterestSetupDialog open onOpenChange={vi.fn()} accountId="loan-1" initialRateMicropct={4_850_000} initialAccrualStartDate="2026-01-01" />)

    expect(await screen.findByText(/Turning this on will add 1 past interest transaction/)).toBeInTheDocument()
    expect(screen.getByText(/August 2026 estimate/)).toBeInTheDocument()
    expect(previewActivation).toHaveBeenCalledWith(expect.objectContaining({ account_id: 'loan-1', accrual_start_date: '2026-01-01', initial_rate_micropct: 4_850_000 }))

    fireEvent.click(screen.getByRole('button', { name: /turn on interest/i }))
    await waitFor(() => expect(configure).toHaveBeenCalledOnce())
  })

  it('converts positive statement owed amounts to signed loan balances', () => {
    expect(statementOwedToSignedBalanceMinor(123_45)).toBe(-123_45)
    expect(statementOwedToSignedBalanceMinor(0)).toBe(0)
    expect(statementOwedToSignedBalanceMinor(-123_45)).toBe(-123_45)
  })

  it('shows a persistent refresh action only when the non-mutating check is stale', () => {
    previewRecalculation.mockReturnValue({ data: { account_id: 'loan-1', items: [], has_changes: true }, isLoading: false })
    const onRecalculate = vi.fn()
    render(<LoanInterestSettingsOverview details={DETAILS} onRecalculate={onRecalculate} />)
    expect(screen.getByText('Loan interest needs refresh')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /review refresh/i })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /review refresh/i }))
    expect(onRecalculate).toHaveBeenCalledOnce()
  })

  it('automatically previews the current-month rate split before saving', async () => {
    previewRateChange.mockResolvedValue(RATE_CHANGE_PREVIEW)
    render(<LoanInterestRateChangeDialog open onOpenChange={vi.fn()} accountId="loan-1" />)

    pickOctoberInRateDialog()
    fireEvent.change(screen.getByLabelText('New annual rate'), { target: { value: '5.35' } })

    expect(await screen.findByText('Current-month projection')).toBeInTheDocument()
    expect(screen.getByText('17 days at 4.85%')).toBeInTheDocument()
    expect(screen.getByText('14 days at 5.35%')).toBeInTheDocument()
    expect(screen.getByText('No posted months need changing.')).toBeInTheDocument()
    expect(addRate).not.toHaveBeenCalled()
  })

  it('explains when the new rate starts after the current month', async () => {
    previewRateChange.mockResolvedValue({
      ...RATE_CHANGE_PREVIEW,
      effective_date: '2026-09-01',
      current_projection: {
        ...RATE_CHANGE_PREVIEW.current_projection!,
        calculation: {
          ...RATE_CHANGE_PREVIEW.current_projection!.calculation,
          segments: [{ period_start: '2026-08-01', period_end: '2026-08-31', days: 31, annual_rate_micropct: 4_850_000 }],
        },
      },
    })
    render(<LoanInterestRateChangeDialog open onOpenChange={vi.fn()} accountId="loan-1" />)

    fireEvent.change(screen.getByLabelText('New annual rate'), { target: { value: '5.35' } })

    expect(await screen.findByText(/This rate starts after the current month/)).toBeInTheDocument()
  })

  it('uses a month-only picker and stores the selected month on its first day', () => {
    const onChange = vi.fn()
    render(
      <LoanInterestMonthPickerField
        id="month-start"
        value="2026-09-01"
        onChange={onChange}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: '2026-09-01' }))
    expect(screen.getByRole('group', { name: 'Choose a month in 2026' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /September 2/i })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Oct' }))
    expect(onChange).toHaveBeenCalledWith('2026-10-01')
  })
})
