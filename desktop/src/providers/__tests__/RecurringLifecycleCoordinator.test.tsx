import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import {
  loanInterestKeys,
  type LoanInterestSweepStatus,
  useLoanInterestSweepStatus,
} from '@/hooks/useLoanInterest'
import { recurringKeys, type RecurringSweepStatus } from '@/hooks/useRecurringTransactions'
import { useAppStore } from '@/stores/appStore'
import { mockInvoke, resetMockInvoke } from '@/test/mockInvoke'
import type {
  LoanInterestMaterializationResult,
  RecurringMaterializationResult,
} from '@/types'
import { RecurringLifecycleCoordinator } from '../RecurringLifecycleCoordinator'

const LEDGER_ID = 'ledger-1'

const emptyResult: RecurringMaterializationResult = {
  generated_occurrence_count: 0,
  created_transaction_count: 0,
  blocked_rules: [],
  failed_rules: [],
  has_more_due: false,
}

const emptyLoanResult: LoanInterestMaterializationResult = {
  generated_posting_count: 0,
  created_transaction_count: 0,
  updated_transaction_count: 0,
  skipped_reconciled_count: 0,
  has_more_due: false,
  failures: [],
  affected_periods: [],
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

function createTestClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: Infinity, staleTime: 30_000 },
      mutations: { retry: false },
    },
  })
}

function renderCoordinator(client: QueryClient, children: ReactNode = <div>Ledger ready</div>) {
  return render(
    <QueryClientProvider client={client}>
      <RecurringLifecycleCoordinator>{children}</RecurringLifecycleCoordinator>
    </QueryClientProvider>,
  )
}

function LoanSweepStatusProbe() {
  const status = useLoanInterestSweepStatus()
  return <div>{status.data?.result ? 'Loan sweep retained' : 'Loan sweep missing'}</div>
}

beforeEach(() => {
  resetMockInvoke()
  vi.clearAllMocks()
  useAppStore.setState({ activeLedgerId: LEDGER_ID })
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value: 'visible',
  })
})

describe('RecurringLifecycleCoordinator', () => {
  it('gates ledger content until the initial sweep completes and records its result', async () => {
    const client = createTestClient()
    const pending = deferred<RecurringMaterializationResult>()
    const sweep = vi.fn(() => pending.promise)
    mockInvoke('recurring_transaction_materialize_due', sweep)
    const loanSweep = vi.fn().mockResolvedValue(emptyLoanResult)
    mockInvoke('loan_interest_materialize_due', loanSweep)

    renderCoordinator(client)

    expect(screen.getByRole('status')).toHaveTextContent('Updating recurring transactions…')
    expect(screen.queryByText('Ledger ready')).not.toBeInTheDocument()
    expect(sweep).toHaveBeenCalledWith({ ledgerId: LEDGER_ID })
    expect(loanSweep).toHaveBeenCalledWith({ ledgerId: LEDGER_ID, asOf: null })

    await act(async () => {
      pending.resolve(emptyResult)
      await pending.promise
    })

    expect(await screen.findByText('Ledger ready')).toBeInTheDocument()
    expect(
      client.getQueryData<RecurringSweepStatus>(recurringKeys.sweepStatus(LEDGER_ID)),
    ).toEqual({ result: emptyResult, error: null })
    expect(
      client.getQueryData<LoanInterestSweepStatus>(loanInterestKeys.sweepStatus(LEDGER_ID)),
    ).toEqual({ result: emptyLoanResult, error: null })
  })

  it('retains sweep status while invalidating loan-interest data queries', async () => {
    const client = createTestClient()
    mockInvoke('recurring_transaction_materialize_due', vi.fn().mockResolvedValue(emptyResult))
    mockInvoke('loan_interest_materialize_due', vi.fn().mockResolvedValue(emptyLoanResult))

    renderCoordinator(client, <LoanSweepStatusProbe />)

    expect(await screen.findByText('Loan sweep retained')).toBeInTheDocument()
  })

  it('deduplicates simultaneous focus and visibility sweeps for the same ledger', async () => {
    const client = createTestClient()
    const resumedSweep = deferred<RecurringMaterializationResult>()
    const loanPending = deferred<LoanInterestMaterializationResult>()
    const sweep = vi
      .fn<() => Promise<RecurringMaterializationResult>>()
      .mockResolvedValueOnce(emptyResult)
      .mockImplementationOnce(() => resumedSweep.promise)
    mockInvoke('recurring_transaction_materialize_due', sweep)
    const loanSweep = vi.fn(() => loanPending.promise)
    mockInvoke('loan_interest_materialize_due', loanSweep)

    renderCoordinator(client)
    await screen.findByText('Ledger ready')
    await waitFor(() => expect(sweep).toHaveBeenCalledTimes(1))

    act(() => {
      window.dispatchEvent(new Event('focus'))
      document.dispatchEvent(new Event('visibilitychange'))
    })

    expect(sweep).toHaveBeenCalledTimes(2)
    expect(loanSweep).toHaveBeenCalledTimes(1)

    await act(async () => {
      resumedSweep.resolve({
        ...emptyResult,
        generated_occurrence_count: 1,
        created_transaction_count: 1,
      })
      await resumedSweep.promise
      loanPending.resolve(emptyLoanResult)
      await loanPending.promise
    })

    expect(
      client.getQueryData<RecurringSweepStatus>(recurringKeys.sweepStatus(LEDGER_ID)),
    ).toEqual({
      result: {
        ...emptyResult,
        generated_occurrence_count: 1,
        created_transaction_count: 1,
      },
      error: null,
    })
  })

  it('unblocks the ledger and exposes sweep errors through the status query', async () => {
    const client = createTestClient()
    mockInvoke('recurring_transaction_materialize_due', () => {
      throw new Error('database unavailable')
    })
    mockInvoke('loan_interest_materialize_due', vi.fn().mockResolvedValue(emptyLoanResult))

    renderCoordinator(client)

    expect(await screen.findByText('Ledger ready')).toBeInTheDocument()
    expect(
      client.getQueryData<RecurringSweepStatus>(recurringKeys.sweepStatus(LEDGER_ID)),
    ).toEqual({ result: null, error: 'database unavailable' })
  })

  it('does not let a loan sweep failure block the recurring gate', async () => {
    const client = createTestClient()
    const pending = deferred<RecurringMaterializationResult>()
    mockInvoke('recurring_transaction_materialize_due', () => pending.promise)
    mockInvoke('loan_interest_materialize_due', () => {
      throw new Error('loan database unavailable')
    })

    renderCoordinator(client)
    expect(screen.getByRole('status')).toHaveTextContent('Updating recurring transactions…')

    await waitFor(() => {
      expect(
        client.getQueryData<LoanInterestSweepStatus>(loanInterestKeys.sweepStatus(LEDGER_ID)),
      ).toEqual({ result: null, error: 'loan database unavailable' })
    })
    expect(screen.queryByText('Ledger ready')).not.toBeInTheDocument()

    await act(async () => {
      pending.resolve(emptyResult)
      await pending.promise
    })

    expect(await screen.findByText('Ledger ready')).toBeInTheDocument()
  })
})
