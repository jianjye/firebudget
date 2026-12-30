import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, renderHook, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { useState, type ReactNode } from 'react'
import { mockInvoke } from '@/test/mockInvoke'
import { useAppStore } from '@/stores/appStore'
import type { Transaction } from '@/types'
import { useAccountTransactions, useTransactionMutations, useTransactions } from '../useTransactions'

function createTestClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0, staleTime: 0 },
      mutations: { retry: false },
    },
  })
}

function TransactionsProvider({
  client,
  children,
}: {
  client: QueryClient
  children: ReactNode
}) {
  return (
    <QueryClientProvider client={client}>
      {children}
    </QueryClientProvider>
  )
}

const transferTransaction: Transaction = {
  id: 'transfer-outflow-1',
  ledger_id: 'ledger-1',
  account_id: 'account-1',
  category_id: 'transfer-category',
  category_has_value: true,
  payee: 'Transfer: Savings',
  memo: 'Original transfer memo',
  amount_minor: -500,
  date: '2024-06-15',
  transfer_pair_id: 'transfer-pair-1',
  transfer_account_id: 'account-2',
  transfer_type: 'regular_transfer',
  budget_impact: false,
  running_balance_minor: -500,
  import_id: null,
  recurring_occurrence_id: null,
  cleared_at: null,
  reconciled_at: null,
  created_at: '2024-06-15T00:00:00Z',
  updated_at: '2024-06-15T00:00:00Z',
}

const regularTransaction: Transaction = {
  ...transferTransaction,
  id: 'regular-1',
  category_id: 'dining-category',
  category_has_value: true,
  payee: 'Coffee Shop',
  memo: 'Original purchase',
  transfer_pair_id: null,
  transfer_account_id: null,
  transfer_type: null,
  budget_impact: true,
}

const ledger = {
  id: 'ledger-1',
  name: 'Main',
  description: null,
  currency: 'USD',
  currency_name: 'US Dollar',
  currency_symbol: '$',
  currency_minor_unit: 2,
  date_format: 'MDY',
  number_format: 'comma_dot',
  setup_status: 'ready',
  demo: false,
  shared: false,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
}

function mockLedger() {
  mockInvoke('ledger_get', () => ledger)
}

function ConvertTransferProbe({ source }: { source: Transaction }) {
  const { updateTransaction } = useTransactionMutations()
  const [status, setStatus] = useState('idle')

  return (
    <>
      <button
        type="button"
        onClick={async () => {
          await updateTransaction(
            source.id,
            {
              account_id: 'account-1',
              category_id: 'dining-category',
              payee: 'Coffee Shop',
              memo: 'Actual purchase',
              amount_minor: -725,
              date: '2024-06-20',
              to_account_id: undefined,
              convert_to_regular: true,
            },
            source,
          )
          setStatus('done')
        }}
      >
        Convert
      </button>
      <div data-testid="status">{status}</div>
    </>
  )
}

function ConvertRegularProbe({ source }: { source: Transaction }) {
  const { updateTransaction } = useTransactionMutations()
  const [status, setStatus] = useState('idle')

  return (
    <>
      <button
        type="button"
        onClick={async () => {
          await updateTransaction(
            source.id,
            {
              account_id: 'account-1',
              category_id: 'transfer-category',
              payee: 'Transfer: Savings',
              memo: 'Actual transfer',
              amount_minor: -500,
              date: '2024-06-20',
              to_account_id: 'account-2',
            },
            source,
          )
          setStatus('done')
        }}
      >
        Convert
      </button>
      <div data-testid="status">{status}</div>
    </>
  )
}

describe('useTransactions queries', () => {
  it('requests the full ledger transaction list without a page-size cap', async () => {
    const client = createTestClient()
    useAppStore.setState({ activeLedgerId: 'ledger-1' })
    mockLedger()

    const transactionList = vi.fn(() => ({
      transactions: [],
      pagination: {
        current_page: 1,
        total_pages: 1,
        total_count: 0,
        per_page: 1,
      },
    }))
    mockInvoke('transaction_list', transactionList)

    const { result } = renderHook(() => useTransactions(), {
      wrapper: ({ children }) => (
        <TransactionsProvider client={client}>{children}</TransactionsProvider>
      ),
    })

    await waitFor(() => expect(result.current.isSuccess).toBe(true))
    expect(transactionList).toHaveBeenCalledWith({
      ledgerId: 'ledger-1',
      accountId: undefined,
      categoryId: undefined,
      search: undefined,
      page: undefined,
      perPage: undefined,
    })
  })

  it('requests the full account transaction list without a page-size cap', async () => {
    const client = createTestClient()
    useAppStore.setState({ activeLedgerId: 'ledger-1' })
    mockLedger()

    const transactionList = vi.fn(() => ({
      transactions: [],
      pagination: {
        current_page: 1,
        total_pages: 1,
        total_count: 0,
        per_page: 1,
      },
    }))
    mockInvoke('transaction_list', transactionList)

    const { result } = renderHook(() => useAccountTransactions('account-1'), {
      wrapper: ({ children }) => (
        <TransactionsProvider client={client}>{children}</TransactionsProvider>
      ),
    })

    await waitFor(() => expect(result.current.isSuccess).toBe(true))
    expect(transactionList).toHaveBeenCalledWith({
      ledgerId: 'ledger-1',
      accountId: 'account-1',
      categoryId: undefined,
      search: undefined,
      page: undefined,
      perPage: undefined,
    })
  })
})

describe('useTransactionMutations', () => {
  it('only sends syncable fields when updating an existing transfer', async () => {
    const user = userEvent.setup()
    const client = createTestClient()
    useAppStore.setState({ activeLedgerId: 'ledger-1' })

    const updateTransfer = vi.fn((args: Record<string, unknown>) => ({
      transaction: {
        ...transferTransaction,
        memo: (args.input as Record<string, unknown>).memo,
        amount_minor: (args.input as Record<string, unknown>).amount_minor,
        date: (args.input as Record<string, unknown>).date,
      },
      paired_transaction: null,
    }))
    mockInvoke('transaction_update_transfer', updateTransfer)

    function UpdateTransferProbe() {
      const { updateTransaction } = useTransactionMutations()
      const [status, setStatus] = useState('idle')

      return (
        <>
          <button
            type="button"
            onClick={async () => {
              await updateTransaction(
                transferTransaction.id,
                {
                  account_id: 'account-1',
                  category_id: 'transfer-category',
                  payee: 'Transfer: Other Savings',
                  memo: 'Updated transfer memo',
                  amount_minor: -800,
                  date: '2024-06-20',
                  to_account_id: 'account-2',
                },
                transferTransaction,
              )
              setStatus('done')
            }}
          >
            Update
          </button>
          <div data-testid="status">{status}</div>
        </>
      )
    }

    render(
      <TransactionsProvider client={client}>
        <UpdateTransferProbe />
      </TransactionsProvider>,
    )

    await user.click(screen.getByRole('button', { name: /update/i }))

    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('done'))
    expect(updateTransfer).toHaveBeenCalledWith({
      ledgerId: 'ledger-1',
      id: 'transfer-outflow-1',
      input: {
        memo: 'Updated transfer memo',
        amount_minor: -800,
        date: '2024-06-20',
      },
    })
  })

  it('sends the full transfer payload when converting a regular transaction to a transfer', async () => {
    const user = userEvent.setup()
    const client = createTestClient()
    useAppStore.setState({ activeLedgerId: 'ledger-1' })

    const convertToTransfer = vi.fn((args: Record<string, unknown>) => {
      const input = args.input as Record<string, unknown>

      return {
        outflow_transaction: {
          ...regularTransaction,
          id: 'transfer-outflow-1',
          account_id: String(input.from_account_id),
          payee: 'Transfer: Savings',
          memo: String(input.memo),
          amount_minor: -Number(input.amount_minor),
          date: String(input.date),
          transfer_pair_id: 'transfer-pair-1',
          transfer_account_id: String(input.to_account_id),
          transfer_type: 'regular_transfer',
          budget_impact: false,
        },
        inflow_transaction: {
          ...regularTransaction,
          id: 'transfer-inflow-1',
          account_id: String(input.to_account_id),
          payee: 'Transfer: Checking',
          memo: String(input.memo),
          amount_minor: Number(input.amount_minor),
          date: String(input.date),
          transfer_pair_id: 'transfer-pair-1',
          transfer_account_id: String(input.from_account_id),
          transfer_type: 'regular_transfer',
          budget_impact: false,
        },
        transfer_pair_id: 'transfer-pair-1',
        transfer_type: 'regular_transfer',
      }
    })
    const updateRegular = vi.fn()
    mockInvoke('transaction_convert_to_transfer', convertToTransfer)
    mockInvoke('transaction_update_regular', updateRegular)

    render(
      <TransactionsProvider client={client}>
        <ConvertRegularProbe source={regularTransaction} />
      </TransactionsProvider>,
    )

    await user.click(screen.getByRole('button', { name: /convert/i }))

    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('done'))
    expect(convertToTransfer).toHaveBeenCalledTimes(1)
    expect(convertToTransfer).toHaveBeenCalledWith({
      ledgerId: 'ledger-1',
      id: 'regular-1',
      input: {
        from_account_id: 'account-1',
        to_account_id: 'account-2',
        amount_minor: 500,
        date: '2024-06-20',
        memo: 'Actual transfer',
      },
    })
    expect(updateRegular).not.toHaveBeenCalled()
  })

  it('sends the full edit payload when converting a transfer to a regular transaction', async () => {
    const user = userEvent.setup()
    const client = createTestClient()
    useAppStore.setState({ activeLedgerId: 'ledger-1' })

    const convertToRegular = vi.fn((args: Record<string, unknown>) => {
      const input = args.input as Record<string, unknown>

      return {
        ...transferTransaction,
        id: 'regular-1',
        ledger_id: String(args.ledgerId),
        account_id: String(input.account_id),
        category_id: String(input.category_id),
        payee: String(input.payee),
        memo: String(input.memo),
        amount_minor: Number(input.amount_minor),
        date: String(input.date),
        transfer_pair_id: null,
        transfer_account_id: null,
        transfer_type: null,
        budget_impact: true,
        updated_at: '2024-06-20T00:00:00Z',
      }
    })
    const updateRegular = vi.fn()
    mockInvoke('transaction_convert_to_regular', convertToRegular)
    mockInvoke('transaction_update_regular', updateRegular)

    render(
      <TransactionsProvider client={client}>
        <ConvertTransferProbe source={transferTransaction} />
      </TransactionsProvider>,
    )

    await user.click(screen.getByRole('button', { name: /convert/i }))

    await waitFor(() => expect(screen.getByTestId('status')).toHaveTextContent('done'))
    expect(convertToRegular).toHaveBeenCalledTimes(1)
    expect(convertToRegular).toHaveBeenCalledWith({
      ledgerId: 'ledger-1',
      id: 'transfer-outflow-1',
      input: {
        account_id: 'account-1',
        category_id: 'dining-category',
        payee: 'Coffee Shop',
        memo: 'Actual purchase',
        amount_minor: -725,
        date: '2024-06-20',
      },
    })
    expect(updateRegular).not.toHaveBeenCalled()
  })
})
