import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { renderWithQuery } from '@/test/renderWithProviders'
import { mockInvoke } from '@/test/mockInvoke'
import { useAppStore } from '@/stores/appStore'
import { TransactionList } from '../TransactionList'

vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    getVirtualItems: () =>
      Array.from({ length: count }, (_, index) => ({
        index,
        key: index,
        start: index * 50,
      })),
    getTotalSize: () => count * 50,
    measureElement: () => undefined,
  }),
}))

const LEDGER_ID = 'led-1'

const ledger = {
  id: LEDGER_ID,
  name: 'Household',
  description: '',
  currency: 'USD',
  date_format: 'MDY' as const,
  number_format: 'comma_dot' as const,
  setup_status: 'ready' as const,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
}

const account = {
  id: 'acc-1',
  ledger_id: LEDGER_ID,
  name: 'Checking',
  account_type: 'cash' as const,
  closed_at: null,
  transfer_category_id: null,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  current_balance_minor: 385000,
  current_balance: 3850,
  opening_balance_minor: 0,
  is_closed: false,
}

const baseTransaction = {
  ledger_id: LEDGER_ID,
  account_id: account.id,
  category_id: null,
  category_has_value: false,
  memo: null,
  transfer_pair_id: null,
  transfer_account_id: null,
  transfer_type: null,
  budget_impact: true,
  running_balance_minor: 0,
  import_id: null,
  recurring_occurrence_id: null,
  created_at: '2026-01-10T12:00:00Z',
  updated_at: '2026-01-10T12:00:00Z',
  account_name: account.name,
  category_display: 'Uncategorized',
}

// Previously reconciled paycheck plus one newly cleared row. The UI must not
// derive the cleared balance from these; it comes from the summary command.
const transactions = [
  {
    ...baseTransaction,
    id: 'txn-paycheck',
    payee: 'Paycheck',
    amount_minor: 500000,
    date: '2026-01-01',
    cleared_at: '2026-01-02T00:00:00Z',
    reconciled_at: '2026-01-03T00:00:00Z',
  },
  {
    ...baseTransaction,
    id: 'txn-rent',
    payee: 'Rent',
    amount_minor: -150000,
    date: '2026-01-05',
    cleared_at: '2026-01-06T00:00:00Z',
    reconciled_at: null,
  },
  {
    ...baseTransaction,
    id: 'txn-pending',
    payee: 'Pending',
    amount_minor: 35000,
    date: '2026-01-07',
    cleared_at: null,
    reconciled_at: null,
  },
]

beforeEach(() => {
  useAppStore.setState({ activeLedgerId: LEDGER_ID })
  mockInvoke('ledger_get', () => ledger)
  mockInvoke('account_list', () => [account])
  mockInvoke('account_get', () => account)
  mockInvoke('account_balance_details', () => ({ balance_minor: account.current_balance_minor }))
  mockInvoke('category_group_list', () => [])
  mockInvoke('category_list', () => [])
  mockInvoke('transaction_list', () => ({
    transactions,
    pagination: { page: 1, per_page: transactions.length, total: transactions.length, total_pages: 1 },
  }))
  mockInvoke('transaction_reconciliation_summary', () => ({
    cleared_balance_minor: 350000,
    ready_to_lock_minor: -150000,
    ready_to_lock_count: 1,
  }))
  mockInvoke('recurring_transaction_list', () => [])
  mockInvoke('recurring_transaction_sweep_status', () => ({ status: 'idle', result: null }))
  mockInvoke('loan_interest_sweep_status', () => ({ status: 'idle', result: null }))
})

describe('TransactionList reconcile dialog', () => {
  it('shows the total cleared balance (matching the header) and the lock count', async () => {
    const user = userEvent.setup()
    renderWithQuery(<TransactionList accountId={account.id} />)

    const reconcileButton = await screen.findByRole('button', { name: /Reconcile/ })
    // Header: cleared $3,500.00 + uncleared $350.00 = $3,850.00
    expect(await screen.findByText('$3,500.00')).toBeInTheDocument()
    expect(screen.getByText('$350.00')).toBeInTheDocument()

    await user.click(reconcileButton)

    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('Cleared Balance')).toBeInTheDocument()
    // Total cleared balance, not the -$1,500.00 net activity since last reconcile.
    expect(within(dialog).getByTestId('reconcile-cleared-balance')).toHaveTextContent('$3,500.00')
    expect(within(dialog).queryByText('-$1,500.00')).not.toBeInTheDocument()
    expect(within(dialog).getByText(/1 transaction will be locked/)).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: 'Reconcile' })).toBeEnabled()
  })

  it('disables reconciling when nothing is ready to lock', async () => {
    mockInvoke('transaction_reconciliation_summary', () => ({
      cleared_balance_minor: 500000,
      ready_to_lock_minor: 0,
      ready_to_lock_count: 0,
    }))
    renderWithQuery(<TransactionList accountId={account.id} />)

    expect(await screen.findByText('$5,000.00')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Reconcile/ })).toBeDisabled()
  })
})
