import { describe, expect, it } from 'vitest'
import { createMockNativeApi } from '@/native/mock'
import { fixtureAccounts, fixtureLedger } from '@/native/fixtures'
import type {
  LoanInterestDetails,
  LoanInterestConfigurationPreview,
  LoanInterestMaterializationResult,
  LoanInterestProjection,
  LoanInterestRateChangePreview,
  Transaction,
} from '@/types'

const loanId = 'codex-account-student-loan'
const ledgerId = 'codex-ledger-1'

function transaction(id: string, amountMinor: number, date: string): Transaction {
  return {
    id,
    ledger_id: fixtureLedger.id,
    account_id: loanId,
    category_id: null,
    category_has_value: false,
    payee: 'Loan movement',
    memo: null,
    amount_minor: amountMinor,
    date,
    transfer_pair_id: null,
    transfer_account_id: null,
    transfer_type: null,
    budget_impact: false,
    running_balance_minor: 0,
    import_id: null,
    recurring_occurrence_id: null,
    cleared_at: null,
    reconciled_at: null,
    created_at: '2026-06-18T00:00:00Z',
    updated_at: '2026-06-18T00:00:00Z',
  }
}

function seededLoanApi(transactions: Transaction[], currentBalanceMinor: number) {
  const account = fixtureAccounts.find((candidate) => candidate.id === loanId)
  if (!account) throw new Error('Loan fixture missing')
  return createMockNativeApi(undefined, {
    accounts: [{ ...account, current_balance_minor: currentBalanceMinor, opening_balance_minor: -100_000 }],
    transactions,
  })
}

describe('loan-interest native mock', () => {
  it('uses the local current month when activation preview has no as-of date', async () => {
    const api = createMockNativeApi()
    const today = new Date()
    const startDate = `${String(today.getFullYear()).padStart(4, '0')}-${String(today.getMonth() + 1).padStart(2, '0')}-01`
    const preview = await api.invoke<LoanInterestConfigurationPreview>('loan_interest_configuration_preview', {
      ledgerId,
      input: {
        account_id: loanId,
        accrual_start_date: startDate,
        payee: 'Loan interest',
        initial_rate_micropct: 4_850_000,
      },
    })

    expect(preview.current_projection.year).toBe(today.getFullYear())
    expect(preview.current_projection.month).toBe(today.getMonth() + 1)
  })

  it('previews activation backfill without creating settings or postings', async () => {
    const api = createMockNativeApi()
    const preview = await api.invoke<LoanInterestConfigurationPreview>('loan_interest_configuration_preview', {
      ledgerId,
      asOf: '2026-06-18',
      input: {
        account_id: loanId,
        accrual_start_date: '2026-01-01',
        payee: 'Loan interest',
        initial_rate_micropct: 4_850_000,
      },
    })

    expect(preview.projections).toHaveLength(6)
    expect(preview.completed_month_count).toBe(5)
    expect(preview.current_projection.year).toBe(2026)
    expect(preview.current_projection.month).toBe(6)
    expect(preview.first_opening_balance_minor).toBe(-978_200)
    expect(preview.total_completed_interest_minor).toBeGreaterThan(0)
    const details = await api.invoke<LoanInterestDetails>('loan_interest_get', { accountId: loanId })
    expect(details.settings).toBeNull()
    expect(details.postings).toHaveLength(0)
  })

  it('calculates monthly opening Actual/365 interest and splits a mid-month rate change', async () => {
    const api = createMockNativeApi()
    await api.invoke('loan_interest_configure', {
      ledgerId,
      input: {
        account_id: loanId,
        accrual_start_date: '2025-06-01',
        payee: 'Loan interest',
        initial_rate_micropct: 5_350_000,
      },
    })

    const preview = await api.invoke<LoanInterestRateChangePreview>('loan_interest_add_rate_preview', {
      asOf: '2026-06-18',
      input: {
        account_id: loanId,
        effective_date: '2025-09-18',
        annual_rate_micropct: 4_850_000,
      },
    })
    const september = preview.affected_periods.find((period) => period.year === 2025 && period.month === 9)
    expect(september).toBeDefined()
    expect(september?.calculation.segments).toEqual([
      {
        period_start: '2025-09-01',
        period_end: '2025-09-17',
        days: 17,
        annual_rate_micropct: 5_350_000,
      },
      {
        period_start: '2025-09-18',
        period_end: '2025-09-30',
        days: 13,
        annual_rate_micropct: 4_850_000,
      },
    ])
    // The fixture's synthetic loan balance opening for September is RM9,782.00.
    const expected = Math.round(
      (978_200 * 5_350_000 * 17 + 978_200 * 4_850_000 * 13) / 36_500_000_000,
    )
    expect(september?.interest_amount_minor).toBe(expected)

    const beforeApply = await api.invoke<LoanInterestDetails>('loan_interest_get', { accountId: loanId })
    expect(beforeApply.rates).toHaveLength(1)
    await api.invoke('loan_interest_add_rate', {
      input: {
        account_id: loanId,
        effective_date: '2025-09-18',
        annual_rate_micropct: 4_850_000,
      },
    })
    const afterApply = await api.invoke<LoanInterestDetails>('loan_interest_get', { accountId: loanId })
    expect(afterApply.rates.map((rate) => rate.annual_rate_micropct)).toEqual([5_350_000, 4_850_000])

    const projection = await api.invoke<LoanInterestProjection>('loan_interest_get_projection', {
      accountId: loanId,
      year: 2025,
      month: 9,
    })
    expect(projection.interest_amount_minor).toBe(expected)
  })

  it('includes a hypothetical current-month split when no completed posting is affected', async () => {
    const api = seededLoanApi([
      transaction('opening', -100_000, '2025-12-31'),
    ], -100_000)
    await api.invoke('loan_interest_configure', {
      ledgerId,
      input: {
        account_id: loanId,
        accrual_start_date: '2026-01-01',
        payee: 'Loan interest',
        initial_rate_micropct: 4_850_000,
      },
    })

    const preview = await api.invoke<LoanInterestRateChangePreview>('loan_interest_add_rate_preview', {
      asOf: '2026-08-20',
      input: {
        account_id: loanId,
        effective_date: '2026-08-18',
        annual_rate_micropct: 5_350_000,
      },
    })

    expect(preview.affected_periods.some((period) => period.year === 2026 && period.month === 8)).toBe(false)
    expect(preview.current_projection?.opening_balance_minor).toBe(-100_000)
    expect(preview.current_projection?.interest_amount_minor).toBe(431)
    expect(preview.current_projection?.calculation.segments).toEqual([
      {
        period_start: '2026-08-01',
        period_end: '2026-08-17',
        days: 17,
        annual_rate_micropct: 4_850_000,
      },
      {
        period_start: '2026-08-18',
        period_end: '2026-08-31',
        days: 14,
        annual_rate_micropct: 5_350_000,
      },
    ])
  })

  it('materializes completed months oldest-first and is idempotent', async () => {
    const api = createMockNativeApi()
    await api.invoke('loan_interest_configure', {
      ledgerId,
      input: {
        account_id: loanId,
        accrual_start_date: '2026-01-01',
        payee: 'Loan interest',
        initial_rate_micropct: 4_850_000,
      },
    })

    const first = await api.invoke<{ generated_posting_count: number; created_transaction_count: number; affected_periods: Array<{ year: number; month: number }> }>('loan_interest_materialize_due', { ledgerId, asOf: '2026-06-18' })
    expect(first.generated_posting_count).toBe(5)
    expect(first.created_transaction_count).toBe(5)
    expect(first.affected_periods.map((period) => `${period.year}-${period.month}`)).toEqual([
      '2026-1', '2026-2', '2026-3', '2026-4', '2026-5',
    ])

    const details = await api.invoke<LoanInterestDetails>('loan_interest_get', { accountId: loanId })
    expect(details.postings).toHaveLength(5)
    expect(details.postings.every((posting) => posting.transaction_id !== null)).toBe(true)

    const second = await api.invoke<{ generated_posting_count: number; created_transaction_count: number; updated_transaction_count: number }>('loan_interest_materialize_due', { ledgerId, asOf: '2026-06-18' })
    expect(second.generated_posting_count).toBe(0)
    expect(second.created_transaction_count).toBe(0)
    expect(second.updated_transaction_count).toBe(0)
    expect((await api.invoke<LoanInterestDetails>('loan_interest_get', { accountId: loanId })).postings).toHaveLength(5)
  })

  it('creates a plain statement adjustment transaction and disables automation on close', async () => {
    const api = createMockNativeApi()
    await api.invoke('loan_interest_configure', {
      ledgerId,
      input: {
        account_id: loanId,
        accrual_start_date: '2026-01-01',
        payee: 'Loan interest',
        initial_rate_micropct: 4_850_000,
      },
    })

    const result = await api.invoke<{ transaction: { amount_minor: number } | null }>('loan_interest_match_statement', {
      input: {
        account_id: loanId,
        statement_date: '2026-05-31',
        target_balance_minor: -1_000_000,
      },
    })
    expect(result.transaction?.amount_minor).toBe(-21_800)

    await api.invoke('account_close', { id: loanId })
    const details = await api.invoke<LoanInterestDetails>('loan_interest_get', { accountId: loanId })
    expect(details.settings?.enabled).toBe(false)
  })

  it('excludes a payment on day one from the current month opening', async () => {
    const api = seededLoanApi([
      transaction('opening', -100_000, '2024-12-31'),
      transaction('payment-on-first', 10_000, '2025-01-01'),
    ], -90_000)
    await api.invoke('loan_interest_configure', {
      ledgerId,
      input: {
        account_id: loanId,
        accrual_start_date: '2025-01-01',
        payee: 'Loan interest',
        initial_rate_micropct: 4_850_000,
      },
    })

    const january = await api.invoke<LoanInterestProjection>('loan_interest_get_projection', { accountId: loanId, year: 2025, month: 1 })
    const february = await api.invoke<LoanInterestProjection>('loan_interest_get_projection', { accountId: loanId, year: 2025, month: 2 })
    expect(january.opening_balance_minor).toBe(-100_000)
    expect(february.opening_balance_minor).toBe(-90_000)
  })

  it('adds a second adjustment row on a repeat statement match', async () => {
    const api = seededLoanApi([
      transaction('opening', -100_000, '2024-12-31'),
      transaction('payment', 10_000, '2025-01-10'),
      transaction('historical-mutation', 5_000, '2025-01-20'),
    ], -85_000)
    await api.invoke('loan_interest_configure', {
      ledgerId,
      input: {
        account_id: loanId,
        accrual_start_date: '2025-01-01',
        payee: 'Loan interest',
        initial_rate_micropct: 4_850_000,
      },
    })

    const first = await api.invoke<{ transaction: Transaction; adjustment_amount_minor: number }>('loan_interest_match_statement', {
      input: { account_id: loanId, statement_date: '2025-01-31', target_balance_minor: -88_000 },
    })
    expect(first.adjustment_amount_minor).toBe(-3_000)
    expect(first.transaction.amount_minor).toBe(-3_000)

    // Future interest accrues from the corrected running balance.
    const february = await api.invoke<LoanInterestProjection>('loan_interest_get_projection', { accountId: loanId, year: 2025, month: 2 })
    expect(february.opening_balance_minor).toBe(-88_000)

    // A second match simply adds another plain transaction.
    const second = await api.invoke<{ transaction: Transaction | null; adjustment_amount_minor: number }>('loan_interest_match_statement', {
      input: { account_id: loanId, statement_date: '2025-01-31', target_balance_minor: -85_000 },
    })
    expect(second.adjustment_amount_minor).toBe(3_000)
    expect(second.transaction?.id).not.toBe(first.transaction.id)

    // Matching an already-correct balance creates nothing.
    const none = await api.invoke<{ transaction: Transaction | null; adjustment_amount_minor: number }>('loan_interest_match_statement', {
      input: { account_id: loanId, statement_date: '2025-01-31', target_balance_minor: -85_000 },
    })
    expect(none.transaction).toBeNull()
    expect(none.adjustment_amount_minor).toBe(0)
  })

  it('continues materializing subsequent months after a statement match', async () => {
    const api = seededLoanApi([
      transaction('opening', -100_000, '2024-12-31'),
    ], -100_000)
    await api.invoke('loan_interest_configure', {
      ledgerId,
      input: {
        account_id: loanId,
        accrual_start_date: '2025-01-01',
        payee: 'Loan interest',
        initial_rate_micropct: 4_850_000,
      },
    })
    await api.invoke('loan_interest_materialize_due', { ledgerId, asOf: '2025-03-15' })
    await api.invoke('loan_interest_match_statement', {
      input: { account_id: loanId, statement_date: '2025-01-31', target_balance_minor: -100_000 },
    })

    await api.invoke('loan_interest_materialize_due', { ledgerId, asOf: '2025-04-15' })
    const details = await api.invoke<LoanInterestDetails>('loan_interest_get', { accountId: loanId })

    expect(details.postings.map((posting) => `${posting.year}-${posting.month}`)).toEqual([
      '2025-1', '2025-2', '2025-3',
    ])
    expect(details.postings.find((posting) => posting.month === 3)?.transaction_id).not.toBeNull()
  })

  it('reports per-loan materialization failures without treating them as backlog', async () => {
    const account = fixtureAccounts.find((candidate) => candidate.id === loanId)
    if (!account) throw new Error('Loan fixture missing')
    const api = createMockNativeApi(undefined, {
      accounts: [{ ...account, current_balance_minor: -100_000 }],
      transactions: [transaction('opening', -100_000, '2024-12-31')],
      loanInterestSettings: [{
        account_id: loanId,
        ledger_id: ledgerId,
        method: 'monthly_opening_actual_365',
        accrual_start_date: '2025-01-01',
        payee: 'Loan interest',
        enabled: true,
        created_at: '2025-01-01T00:00:00Z',
        updated_at: '2025-01-01T00:00:00Z',
      }],
      loanInterestRates: [],
    })

    const result = await api.invoke<LoanInterestMaterializationResult>(
      'loan_interest_materialize_due',
      { ledgerId, asOf: '2025-02-15' },
    )

    expect(result.has_more_due).toBe(false)
    expect(result.failures).toEqual([{
      account_id: loanId,
      message: 'Loan interest rate coverage is missing for 2025-01-01 through 2025-01-31.',
    }])
  })

  it('rejects duplicate rate dates and changes to the configured accrual start', async () => {
    const api = createMockNativeApi()
    await api.invoke('loan_interest_configure', {
      ledgerId,
      input: {
        account_id: loanId,
        accrual_start_date: '2026-01-01',
        payee: 'Loan interest',
        initial_rate_micropct: 4_850_000,
      },
    })

    const duplicateInput = {
      account_id: loanId,
      effective_date: '2026-01-01',
      annual_rate_micropct: 5_350_000,
    }
    await expect(api.invoke('loan_interest_add_rate_preview', {
      input: duplicateInput,
    })).rejects.toThrow('already exists')
    await expect(api.invoke('loan_interest_add_rate', {
      input: {
        ...duplicateInput,
      },
    })).rejects.toThrow('already exists')
    await expect(api.invoke('loan_interest_update_settings', {
      accountId: loanId,
      input: { accrual_start_date: '2026-02-01' },
    })).rejects.toThrow('cannot be changed')
  })
})
