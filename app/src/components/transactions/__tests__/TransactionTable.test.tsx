import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ColumnFiltersState } from '@tanstack/react-table'
import { renderWithQuery } from '@/test/renderWithProviders'
import { mockInvoke } from '@/test/mockInvoke'
import { useAppStore } from '@/stores/appStore'
import { TransactionTable } from '../TransactionTable'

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
  current_balance_minor: 100000,
  current_balance: 1000,
  opening_balance_minor: 100000,
  is_closed: false,
}

const savingsAccount = {
  ...account,
  id: 'acc-2',
  name: 'Savings',
  current_balance_minor: 250000,
  current_balance: 2500,
  opening_balance_minor: 250000,
}

const group = {
  id: 'grp-1',
  ledger_id: LEDGER_ID,
  name: 'Monthly',
  sort_order: 1,
  is_hidden: false,
  is_system_category_group: false,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
}

const category = {
  id: 'cat-1',
  ledger_id: LEDGER_ID,
  group_id: group.id,
  name: 'Groceries',
  sort_order: 1,
  is_hidden: false,
  is_system_category: false,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
}

const transaction = {
  id: 'txn-1',
  ledger_id: LEDGER_ID,
  account_id: account.id,
  category_id: category.id,
  category_has_value: true,
  payee: 'Grocer',
  memo: 'Milk',
  amount: -25.5,
  amount_minor: -2550,
  date: '2026-01-10',
  transfer_pair_id: null,
  transfer_account_id: null,
  transfer_type: null,
  budget_impact: true,
  running_balance_minor: 97450,
  import_id: null,
  recurring_occurrence_id: null,
  cleared_at: null,
  reconciled_at: null,
  created_at: '2026-01-10T12:00:00Z',
  updated_at: '2026-01-10T12:00:00Z',
  account_name: account.name,
  category_display: category.name,
  is_transfer: false,
  account_is_closed: false,
  transfer_account_name: '',
  transfer_account_is_closed: false,
}

const olderTransaction = {
  ...transaction,
  id: 'txn-2',
  payee: 'Older Grocer',
  memo: 'Older milk',
  amount: -12.5,
  amount_minor: -1250,
  date: '2025-12-15',
  created_at: '2025-12-15T12:00:00Z',
  updated_at: '2025-12-15T12:00:00Z',
  running_balance_minor: 98750,
}

const uncategorizedTransaction = {
  ...transaction,
  id: 'txn-3',
  payee: 'No Category',
  memo: 'Needs review',
  category_id: null,
  category_has_value: false,
  category_display: 'Uncategorized',
  date: '2026-01-11',
  created_at: '2026-01-11T12:00:00Z',
  updated_at: '2026-01-11T12:00:00Z',
}

const transferTransaction = {
  ...transaction,
  id: 'txn-4',
  payee: 'Transfer: Savings',
  display_payee: 'Transfer: Savings',
  transfer_pair_id: 'pair-1',
  transfer_account_id: savingsAccount.id,
  transfer_account_name: savingsAccount.name,
  transfer_type: 'regular_transfer',
  is_transfer: true,
  transfer_account_is_closed: false,
}

beforeEach(() => {
  useAppStore.setState({ activeLedgerId: LEDGER_ID })
  mockInvoke('ledger_get', () => ledger)
  mockInvoke('account_list', () => [account])
  mockInvoke('account_balance_details', () => ({ balance_minor: account.current_balance_minor }))
  mockInvoke('category_group_list', () => [group])
  mockInvoke('category_list', () => [category])
  mockInvoke('transaction_payee_suggestions', (args) => {
    const search = String(args.search ?? '').toLowerCase()
    return [
      { payee: 'Bank Interest', last_used_on: '2026-05-28', transaction_count: 2 },
      { payee: 'Starting Balance', last_used_on: '2026-05-01', transaction_count: 1 },
      { payee: 'Coffee Shop', last_used_on: '2026-04-15', transaction_count: 3 },
    ].filter((suggestion) => !search || suggestion.payee.toLowerCase().includes(search))
  })
  mockInvoke('transaction_payee_last_category', (args) => {
    const lastCategories: Record<string, string> = {
      'coffee shop': category.id,
      'corner market': category.id,
      'bank interest': 'cat-deleted',
    }
    return lastCategories[String(args.payee)] ?? null
  })
  mockInvoke('recurring_transaction_preview', (args) => {
    const input = args.input as { start_date: string }
    return { dates: [input.start_date, '2026-02-10', '2026-03-10'] }
  })
})

describe('TransactionTable', () => {
  it('uses refreshed reconciliation status for an existing selection', async () => {
    const user = userEvent.setup()
    const onBulkCategorize = vi.fn(async () => {})
    const props = { transactions: [transaction], allTransactions: [transaction], accounts: [account], onBulkCategorize }
    const view = renderWithQuery(<TransactionTable {...props} />)
    await user.click(screen.getByRole('checkbox', { name: 'Select row' }))
    const reconciled = { ...transaction, reconciled_at: '2026-01-10T12:45:00Z' }
    view.rerender(<TransactionTable {...props} transactions={[reconciled]} allTransactions={[reconciled]} />)
    await user.click(screen.getByRole('button', { name: 'Categorize' }))
    await user.click(await screen.findByRole('button', { name: 'Groceries' }))
    expect(await screen.findByText('Edit reconciled transactions?')).toBeInTheDocument()
    expect(onBulkCategorize).not.toHaveBeenCalled()
  })

  it.each([
    ['Categorize', 'Groceries', category.id],
    ['Move to Account', 'Savings', 'acc-2'],
    ['Make Transfer', 'Savings', 'acc-2'],
  ])('warns before %s and leaves reconciled rows untouched on cancel', async (action, target, targetId) => {
    const user = userEvent.setup()
    const onBulkEdit = vi.fn(async () => {})
    mockInvoke('account_list', () => [account, { ...account, id: 'acc-2', name: 'Savings' }])
    const reconciled = { ...transaction, reconciled_at: '2026-01-10T12:45:00Z' }
    renderWithQuery(<TransactionTable transactions={[reconciled]} allTransactions={[reconciled]}
      accounts={[account, { ...account, id: 'acc-2', name: 'Savings' }]}
      onBulkCategorize={onBulkEdit} onBulkMoveAccount={onBulkEdit} onBulkMakeTransfer={onBulkEdit} />)
    await user.click(screen.getByRole('checkbox', { name: 'Select row' }))
    await user.click(screen.getByRole('button', { name: action }))
    await user.click(await screen.findByRole('button', { name: target }))
    expect(await screen.findByText('Edit reconciled transactions?')).toBeInTheDocument()
    expect(onBulkEdit).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onBulkEdit).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: action }))
    await user.click(await screen.findByRole('button', { name: target }))
    await user.click(await screen.findByRole('button', { name: 'Save Changes' }))
    await waitFor(() => expect(onBulkEdit).toHaveBeenCalledWith([transaction.id], targetId))
  })

  it.each([
    { label: 'reconciled rows', reconciled_at: '2026-01-10T12:45:00Z', is_transfer: false },
    { label: 'transfers whose counterpart may be reconciled', reconciled_at: null, is_transfer: true },
  ])('includes reconciliation consequences when deleting $label', async ({ reconciled_at, is_transfer }) => {
    const user = userEvent.setup()
    const onBulkDelete = vi.fn(async () => {})
    const reconciled = { ...transaction, reconciled_at, is_transfer }
    renderWithQuery(<TransactionTable transactions={[reconciled]} allTransactions={[reconciled]}
      accounts={[account]} onBulkDelete={onBulkDelete} />)
    await user.click(screen.getByRole('checkbox', { name: 'Select row' }))
    await user.click(screen.getByRole('button', { name: 'Delete 1 transaction' }))
    expect(screen.getByText(/reconciled balance may no longer match your statement/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onBulkDelete).not.toHaveBeenCalled()
  })

  it('opens the inline edit row when an existing transaction is clicked', async () => {
    const user = userEvent.setup()

    renderWithQuery(
      <TransactionTable
        transactions={[transaction]}
        allTransactions={[transaction]}
        accounts={[account]}
        onSaveTransaction={vi.fn(async () => {})}
        onCreateTransaction={vi.fn(async () => {})}
      />,
    )

    await user.click(screen.getByText('Grocer'))

    expect(screen.getByRole('button', { name: 'In' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Out' })).toBeInTheDocument()
    expect(screen.queryByRole('columnheader', { name: 'Amount' })).not.toBeInTheDocument()
    expect(await screen.findByRole('button', { name: 'Save' })).toBeInTheDocument()
    expect(screen.getByDisplayValue('Grocer')).toBeInTheDocument()
    expect(screen.getAllByPlaceholderText('0.00')).toHaveLength(2)
    expect(screen.queryByRole('button', { name: 'Save and add another' })).not.toBeInTheDocument()
  })

  it('toggles the cleared control beside the balance column', async () => {
    const user = userEvent.setup()
    const onToggleCleared = vi.fn()

    renderWithQuery(
      <TransactionTable
        transactions={[transaction]}
        allTransactions={[transaction]}
        accounts={[account]}
        onSaveTransaction={vi.fn(async () => {})}
        onCreateTransaction={vi.fn(async () => {})}
        onToggleCleared={onToggleCleared}
      />,
    )

    await user.click(screen.getByRole('button', { name: 'Mark transaction cleared' }))

    expect(onToggleCleared).toHaveBeenCalledWith(transaction.id, true)
  })

  it('toggles cleared without opening edit mode when the cleared cell area is clicked', async () => {
    const user = userEvent.setup()
    const onToggleCleared = vi.fn()

    renderWithQuery(
      <TransactionTable
        transactions={[transaction]}
        allTransactions={[transaction]}
        accounts={[account]}
        onSaveTransaction={vi.fn(async () => {})}
        onCreateTransaction={vi.fn(async () => {})}
        onToggleCleared={onToggleCleared}
      />,
    )

    const clearedCell = screen
      .getByRole('button', { name: 'Mark transaction cleared' })
      .closest('[role="cell"]')

    expect(clearedCell).not.toBeNull()
    await user.click(clearedCell!)

    expect(onToggleCleared).toHaveBeenCalledWith(transaction.id, true)
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument()
  })

  it('disables the cleared control for reconciled transactions', () => {
    const reconciledTransaction = {
      ...transaction,
      cleared_at: '2026-01-10T12:30:00Z',
      reconciled_at: '2026-01-10T12:45:00Z',
    }

    renderWithQuery(
      <TransactionTable
        transactions={[reconciledTransaction]}
        allTransactions={[reconciledTransaction]}
        accounts={[account]}
        onSaveTransaction={vi.fn(async () => {})}
        onCreateTransaction={vi.fn(async () => {})}
      />,
    )

    expect(screen.getByRole('button', { name: 'Transaction reconciled and locked' })).toBeDisabled()
  })

  it('warns before saving edits to reconciled transactions', async () => {
    const user = userEvent.setup()
    const onSaveTransaction = vi.fn(async () => {})
    const reconciledTransaction = {
      ...transaction,
      cleared_at: '2026-01-10T12:30:00Z',
      reconciled_at: '2026-01-10T12:45:00Z',
    }

    renderWithQuery(
      <TransactionTable
        transactions={[reconciledTransaction]}
        allTransactions={[reconciledTransaction]}
        accounts={[account]}
        onSaveTransaction={onSaveTransaction}
        onCreateTransaction={vi.fn(async () => {})}
      />,
    )

    await user.click(screen.getByText('Grocer'))
    await user.click(await screen.findByRole('button', { name: 'Save' }))

    expect(await screen.findByText('Edit reconciled transaction?')).toBeInTheDocument()
    expect(onSaveTransaction).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'Save Changes' }))

    expect(onSaveTransaction).toHaveBeenCalledTimes(1)
  })

  it('keeps generated interest rows read-only and opens their posting detail', async () => {
    const user = userEvent.setup()
    const onViewGeneratedPosting = vi.fn()
    const generatedTransaction = {
      ...transaction,
      loan_interest_posting_id: 'posting-1',
    }

    renderWithQuery(
      <TransactionTable
        transactions={[generatedTransaction]}
        allTransactions={[generatedTransaction]}
        accounts={[account]}
        generatedPostingIds={{ [generatedTransaction.id]: 'posting-1' }}
        onViewGeneratedPosting={onViewGeneratedPosting}
        onSaveTransaction={vi.fn(async () => {})}
        onCreateTransaction={vi.fn(async () => {})}
      />,
    )

    expect(screen.getByText('Auto')).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: 'Automatically generated transaction (read-only)' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Automatically generated transaction (read-only)' })).toBeDisabled()

    await user.click(screen.getByText('Grocer'))

    expect(onViewGeneratedPosting).toHaveBeenCalledWith('posting-1')
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument()
  })

  it('opens the inline add row when triggerAddNew is set', async () => {
    const onAddNewTriggered = vi.fn()

    const { rerender } = renderWithQuery(
      <TransactionTable
        transactions={[]}
        allTransactions={[]}
        accounts={[account]}
        currentAccountId={account.id}
        onSaveTransaction={vi.fn(async () => {})}
        onCreateTransaction={vi.fn(async () => {})}
        onAddNewTriggered={onAddNewTriggered}
      />,
    )

    rerender(
      <TransactionTable
        transactions={[]}
        allTransactions={[]}
        accounts={[account]}
        currentAccountId={account.id}
        onSaveTransaction={vi.fn(async () => {})}
        onCreateTransaction={vi.fn(async () => {})}
        triggerAddNew
        onAddNewTriggered={onAddNewTriggered}
      />,
    )

    expect(await screen.findByRole('button', { name: 'Save' })).toBeInTheDocument()
    expect(screen.getByPlaceholderText('Type name or select transfer below')).toBeInTheDocument()
    expect(screen.getAllByPlaceholderText('0.00')).toHaveLength(2)
    expect(onAddNewTriggered).toHaveBeenCalledTimes(1)
  })

  it('shows recurrence controls inside the add-row date picker', async () => {
    const user = userEvent.setup()
    const props = {
      transactions: [],
      allTransactions: [],
      accounts: [account],
      currentAccountId: account.id,
      onSaveTransaction: vi.fn(async () => {}),
      onCreateTransaction: vi.fn(async () => {}),
      onAddNewTriggered: vi.fn(),
    }

    const { rerender } = renderWithQuery(<TransactionTable {...props} />)
    rerender(<TransactionTable {...props} triggerAddNew />)

    await user.click(await screen.findByPlaceholderText('MM/DD/YYYY'))
    const recurringSwitch = screen.getByRole('switch', { name: 'Make this transaction recurring' })
    await user.click(recurringSwitch)

    expect(recurringSwitch).toBeChecked()
    expect(screen.getByRole('spinbutton', { name: 'Repeat interval' })).toHaveValue(1)
    expect(screen.getByRole('combobox', { name: 'Repeat unit' })).toHaveTextContent('month')
    expect(await screen.findByText(/Next:/)).toBeInTheDocument()
  })

  it('does not offer a new schedule from an already generated transaction', async () => {
    const user = userEvent.setup()
    const generatedTransaction = {
      ...transaction,
      recurring_occurrence_id: 'occurrence-1',
    }

    renderWithQuery(
      <TransactionTable
        transactions={[generatedTransaction]}
        allTransactions={[generatedTransaction]}
        accounts={[account]}
        onSaveTransaction={vi.fn(async () => {})}
        onCreateTransaction={vi.fn(async () => {})}
      />,
    )

    await user.click(screen.getByText('Grocer'))
    await user.click(screen.getByDisplayValue('01/10/2026'))

    expect(screen.queryByRole('switch', { name: 'Make this transaction recurring' })).not.toBeInTheDocument()
  })

  it('locks payee, category, and recurrence on Starting Balance while keeping the date editable', async () => {
    const user = userEvent.setup()
    const onSaveTransaction = vi.fn(async () => {})
    const startingBalance = {
      ...transaction,
      id: 'txn-starting',
      payee: 'Starting Balance',
      memo: 'Initial account balance',
      category_display: 'Ready to Assign',
    }

    renderWithQuery(
      <TransactionTable
        transactions={[startingBalance]}
        allTransactions={[startingBalance]}
        accounts={[account]}
        onSaveTransaction={onSaveTransaction}
        onCreateTransaction={vi.fn(async () => {})}
      />,
    )

    await user.click(screen.getByText('Starting Balance'))

    expect(screen.queryByDisplayValue('Starting Balance')).not.toBeInTheDocument()
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument()
    // Account, payee, and category render as read-only values.
    expect(screen.getAllByTitle(/Starting Balance keeps its payee, category, and account/)).toHaveLength(3)

    await user.click(screen.getByDisplayValue('01/10/2026'))
    expect(screen.queryByRole('switch', { name: 'Make this transaction recurring' })).not.toBeInTheDocument()

    await user.click(await screen.findByRole('button', { name: 'Save' }))
    expect(onSaveTransaction).toHaveBeenCalledWith(
      expect.objectContaining({ payee: 'Starting Balance', category_id: category.id, account_id: account.id }),
      expect.anything(),
    )
  })

  it('updates visible rows when the date filter changes', () => {
    const january2026Filter: ColumnFiltersState = [
      {
        id: 'date',
        value: {
          type: 'custom',
          customRange: {
            from: new Date('2026-01-01T00:00:00Z'),
            to: new Date('2026-01-31T00:00:00Z'),
          },
        },
      },
    ]

    const transactions = [transaction, olderTransaction]

    const { rerender } = renderWithQuery(
      <TransactionTable
        transactions={transactions}
        allTransactions={transactions}
        accounts={[account]}
        onSaveTransaction={vi.fn(async () => {})}
        onCreateTransaction={vi.fn(async () => {})}
      />,
    )

    expect(screen.getByText('Grocer')).toBeInTheDocument()
    expect(screen.getByText('Older Grocer')).toBeInTheDocument()
    expect(screen.getByText('01/10/2026')).toBeInTheDocument()
    expect(screen.getByRole('separator', { name: 'Resize date column' })).toBeInTheDocument()

    rerender(
      <TransactionTable
        transactions={transactions}
        allTransactions={transactions}
        accounts={[account]}
        onSaveTransaction={vi.fn(async () => {})}
        onCreateTransaction={vi.fn(async () => {})}
        columnFilters={january2026Filter}
      />,
    )

    expect(screen.getByText('Grocer')).toBeInTheDocument()
    expect(screen.queryByText('Older Grocer')).not.toBeInTheDocument()
  })

  it('matches uncategorized rows when the filter is applied', () => {
    const uncategorizedFilter: ColumnFiltersState = [{ id: 'category_id', value: null }]
    const transactions = [transaction, uncategorizedTransaction]

    renderWithQuery(
      <TransactionTable
        transactions={transactions}
        allTransactions={transactions}
        accounts={[account]}
        onSaveTransaction={vi.fn(async () => {})}
        onCreateTransaction={vi.fn(async () => {})}
        columnFilters={uncategorizedFilter}
      />,
    )

    expect(screen.getByText('No Category')).toBeInTheDocument()
    expect(screen.queryByText('Grocer')).not.toBeInTheDocument()
  })

  it('shows recent payees and opens transfer accounts in a flyout', async () => {
    const user = userEvent.setup()
    mockInvoke('account_list', () => [account, savingsAccount])
    const transactions = [transaction, olderTransaction]

    renderWithQuery(
      <TransactionTable
        transactions={transactions}
        allTransactions={transactions}
        accounts={[account, savingsAccount]}
        onSaveTransaction={vi.fn(async () => {})}
        onCreateTransaction={vi.fn(async () => {})}
      />,
    )

    await user.click(screen.getByText('Grocer'))
    await user.click(screen.getByDisplayValue('Grocer'))

    expect(await screen.findByText('Recent payees')).toBeInTheDocument()
    expect(screen.getByRole('option', { name: 'Coffee Shop' })).toBeInTheDocument()

    const transferMenuItem = screen.getByRole('option', { name: /Transfer to account/i })
    expect(screen.queryByRole('option', { name: 'Savings' })).not.toBeInTheDocument()

    await user.hover(transferMenuItem)

    expect(await screen.findByRole('option', { name: 'Savings' })).toBeInTheDocument()
  })

  it('exposes a shortcut to convert transfer payees back to regular transactions', async () => {
    const user = userEvent.setup()
    mockInvoke('account_list', () => [account, savingsAccount])

    renderWithQuery(
      <TransactionTable
        transactions={[transferTransaction]}
        allTransactions={[transaction, olderTransaction, transferTransaction]}
        accounts={[account, savingsAccount]}
        onSaveTransaction={vi.fn(async () => {})}
        onCreateTransaction={vi.fn(async () => {})}
      />,
    )

    await user.click(screen.getByText('Transfer: Savings'))
    const transferInput = screen.getByDisplayValue('Transfer: Savings')

    expect(screen.getByRole('button', { name: 'Convert transfer to regular transaction' })).toBeInTheDocument()

    await user.click(transferInput)
    expect(screen.getByRole('option', { name: 'Not a transfer' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Convert transfer to regular transaction' }))

    expect(transferInput).toHaveValue('')
  })

  it('keeps an in-progress new row when add-new is triggered again', async () => {
    const user = userEvent.setup()
    const props = {
      transactions: [transaction],
      allTransactions: [transaction],
      accounts: [account],
      currentAccountId: account.id,
      isAccountView: true,
      onSaveTransaction: vi.fn(async () => {}),
      onCreateTransaction: vi.fn(async () => {}),
      onAddNewTriggered: vi.fn(),
    }

    const { rerender } = renderWithQuery(<TransactionTable {...props} />)
    rerender(<TransactionTable {...props} triggerAddNew />)
    await user.type(await screen.findByPlaceholderText('Type name or select transfer below'), 'Draft payee')

    rerender(<TransactionTable {...props} triggerAddNew={false} />)
    rerender(<TransactionTable {...props} triggerAddNew />)

    expect(screen.getByDisplayValue('Draft payee')).toBeInTheDocument()
    expect(props.onAddNewTriggered).toHaveBeenCalledTimes(2)
  })

  describe('new row date keyboard entry', () => {
    const renderNewRow = async (onCreateTransaction = vi.fn(async () => {})) => {
      const props = {
        transactions: [transaction],
        allTransactions: [transaction],
        accounts: [account],
        currentAccountId: account.id,
        isAccountView: true,
        onSaveTransaction: vi.fn(async () => {}),
        onCreateTransaction,
      }
      const { rerender } = renderWithQuery(<TransactionTable {...props} />)
      rerender(<TransactionTable {...props} triggerAddNew />)
      const dateInput = await screen.findByRole('textbox', { name: 'Date' })
      return { dateInput, onCreateTransaction }
    }

    it('turns off browser typing aids on every row field so their popups cannot steal arrow keys', async () => {
      await renderNewRow()
      const fields = [
        screen.getByRole('textbox', { name: 'Date' }),
        screen.getByPlaceholderText('Type name or select transfer below'),
        screen.getByPlaceholderText('Add memo (optional)'),
        ...screen.getAllByPlaceholderText('0.00'),
      ]

      for (const field of fields) {
        expect(field).toHaveAttribute('autocomplete', 'off')
        expect(field).toHaveAttribute('autocorrect', 'off')
        expect(field).toHaveAttribute('autocapitalize', 'off')
        expect(field).toHaveAttribute('spellcheck', 'false')
        expect(field).toHaveAttribute('writingsuggestions', 'false')
      }
    })

    it('focuses the date and opens the calendar', async () => {
      const { dateInput } = await renderNewRow()

      await waitFor(() => expect(dateInput).toHaveFocus())
      expect(await screen.findByRole('dialog')).toBeInTheDocument()
    })

    it('steps the date with arrow and page keys', async () => {
      const user = userEvent.setup()
      const { dateInput } = await renderNewRow()
      await waitFor(() => expect(dateInput).toHaveFocus())

      await user.clear(dateInput)
      await user.type(dateInput, '03/10/2026')
      await user.keyboard('{ArrowRight}')
      expect(dateInput).toHaveValue('03/11/2026')
      await user.keyboard('{ArrowDown}')
      expect(dateInput).toHaveValue('03/18/2026')
      await user.keyboard('{ArrowUp}{ArrowLeft}')
      expect(dateInput).toHaveValue('03/10/2026')
      await user.keyboard('{PageUp}')
      expect(dateInput).toHaveValue('02/10/2026')
      await user.keyboard('{PageDown}{PageDown}')
      expect(dateInput).toHaveValue('04/10/2026')
    })

    it('confirms the date with Enter and moves to payee without saving', async () => {
      const user = userEvent.setup()
      const { dateInput, onCreateTransaction } = await renderNewRow()
      await waitFor(() => expect(dateInput).toHaveFocus())

      await user.keyboard('{Enter}')

      expect(onCreateTransaction).not.toHaveBeenCalled()
      expect(screen.getByPlaceholderText('Type name or select transfer below')).toHaveFocus()
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    })

    it('toggles recurring with R, focuses the frequency, and tabs through its settings to payee', async () => {
      const user = userEvent.setup()
      const { dateInput, onCreateTransaction } = await renderNewRow()
      await waitFor(() => expect(dateInput).toHaveFocus())
      const toggle = await screen.findByRole('switch', { name: 'Make this transaction recurring' })

      await user.keyboard('r')
      expect(toggle).toBeChecked()
      expect(dateInput).not.toHaveValue(expect.stringContaining('r'))

      const interval = screen.getByRole('spinbutton', { name: 'Repeat interval' })
      await waitFor(() => expect(interval).toHaveFocus())
      await user.keyboard('2')
      expect(interval).toHaveValue(2)

      await user.tab()
      expect(screen.getByRole('combobox', { name: 'Repeat unit' })).toHaveFocus()
      await user.tab()
      expect(screen.getByRole('textbox', { name: 'End date' })).toHaveFocus()
      await user.tab()
      expect(screen.getByRole('button', { name: 'Done' })).toHaveFocus()
      await user.tab()

      expect(screen.getByPlaceholderText('Type name or select transfer below')).toHaveFocus()
      expect(onCreateTransaction).not.toHaveBeenCalled()
    })

    it('turns recurring back off with R from the frequency field and returns to the date', async () => {
      const user = userEvent.setup()
      const { dateInput } = await renderNewRow()
      await waitFor(() => expect(dateInput).toHaveFocus())
      const toggle = await screen.findByRole('switch', { name: 'Make this transaction recurring' })

      await user.keyboard('r')
      await waitFor(() => expect(screen.getByRole('spinbutton', { name: 'Repeat interval' })).toHaveFocus())
      await user.keyboard('r')

      expect(toggle).not.toBeChecked()
      expect(dateInput).toHaveFocus()
    })

    it('keeps Enter and Escape in the recurrence settings from saving or cancelling the row', async () => {
      const user = userEvent.setup()
      const { dateInput, onCreateTransaction } = await renderNewRow()
      await waitFor(() => expect(dateInput).toHaveFocus())
      await user.keyboard('r')
      await waitFor(() => expect(screen.getByRole('spinbutton', { name: 'Repeat interval' })).toHaveFocus())

      await user.keyboard('{Escape}')
      expect(dateInput).toHaveFocus()
      expect(screen.getByRole('dialog')).toBeInTheDocument()

      await user.tab()
      await user.keyboard('{Enter}')
      expect(onCreateTransaction).not.toHaveBeenCalled()
      expect(screen.getByPlaceholderText('Type name or select transfer below')).toHaveFocus()
    })

    it('closes the payee menu and opens the category list when tabbing from payee', async () => {
      const user = userEvent.setup()
      const { dateInput } = await renderNewRow()
      await waitFor(() => expect(dateInput).toHaveFocus())

      await user.tab()
      await user.keyboard('New Bakery')
      expect(await screen.findByText('Use typed payee:')).toBeInTheDocument()

      await user.tab()

      expect(screen.queryByText('Use typed payee:')).not.toBeInTheDocument()
      expect(await screen.findByRole('listbox')).toBeInTheDocument()
    })

    it('picks a category with Enter and moves to memo without saving', async () => {
      const user = userEvent.setup()
      const { dateInput, onCreateTransaction } = await renderNewRow()
      await waitFor(() => expect(dateInput).toHaveFocus())
      await user.tab()
      await user.keyboard('New Bakery')
      await user.tab()
      await screen.findByRole('listbox')

      await user.keyboard('{Enter}')

      expect(onCreateTransaction).not.toHaveBeenCalled()
      await waitFor(() => expect(screen.getByPlaceholderText('Add memo (optional)')).toHaveFocus())
      expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
      expect(screen.getAllByRole('combobox').some((element) => element.textContent?.includes('Groceries'))).toBe(true)
    })

    it('tabs out of an open category list in either direction', async () => {
      const user = userEvent.setup()
      const { dateInput } = await renderNewRow()
      await waitFor(() => expect(dateInput).toHaveFocus())
      await user.tab()
      await user.tab()
      await screen.findByRole('listbox')

      await user.tab()
      await waitFor(() => expect(screen.getByPlaceholderText('Add memo (optional)')).toHaveFocus())
      expect(screen.queryByRole('listbox')).not.toBeInTheDocument()

      await user.tab({ shift: true })
      await screen.findByRole('listbox')
      await user.tab({ shift: true })
      await waitFor(() => expect(screen.getByPlaceholderText('Type name or select transfer below')).toHaveFocus())
    })

    it('picks a recent payee with the arrow keys and Enter, then opens categories', async () => {
      const user = userEvent.setup()
      const { dateInput, onCreateTransaction } = await renderNewRow()
      await waitFor(() => expect(dateInput).toHaveFocus())
      await user.keyboard('{Enter}')
      const payeeInput = screen.getByPlaceholderText('Type name or select transfer below')
      await screen.findByRole('option', { name: 'Coffee Shop' })

      await user.keyboard('{ArrowDown}{ArrowDown}')
      expect(screen.getByRole('option', { name: 'Starting Balance' })).toHaveAttribute('aria-selected', 'true')
      await user.keyboard('{ArrowUp}')
      expect(screen.getByRole('option', { name: 'Bank Interest' })).toHaveAttribute('aria-selected', 'true')

      await user.keyboard('{Enter}')

      expect(payeeInput).toHaveValue('Bank Interest')
      expect(onCreateTransaction).not.toHaveBeenCalled()
      expect(await screen.findByRole('option', { name: 'Groceries' })).toBeInTheDocument()
    })

    it('pre-fills the last category of a typed known payee and keeps focus on the category', async () => {
      const user = userEvent.setup()
      const { dateInput } = await renderNewRow()
      await waitFor(() => expect(dateInput).toHaveFocus())
      await user.keyboard('{Enter}')
      await user.keyboard('coffee shop')
      await screen.findByRole('option', { name: 'Coffee Shop' })

      await user.tab()

      // The category list opens with the pre-filled category; Tab accepts it and moves to memo.
      expect(await screen.findByRole('option', { name: 'Groceries', selected: true })).toBeInTheDocument()
      await user.tab()
      await waitFor(() => expect(screen.getByPlaceholderText('Add memo (optional)')).toHaveFocus())
      const categoryTrigger = screen.getAllByRole('combobox').find((element) => element.tagName === 'BUTTON')
      expect(categoryTrigger).toHaveTextContent('Groceries')
    })

    it('pre-fills the category of a known payee that is not among the menu suggestions', async () => {
      const user = userEvent.setup()
      const { dateInput } = await renderNewRow()
      await waitFor(() => expect(dateInput).toHaveFocus())
      await user.keyboard('{Enter}')
      await user.keyboard('Corner Market')
      expect(await screen.findByText('Use typed payee:')).toBeInTheDocument()

      await user.tab()

      expect(await screen.findByRole('option', { name: 'Groceries', selected: true })).toBeInTheDocument()
    })

    it('puts Out before In so Tab from memo lands on the outflow', async () => {
      const user = userEvent.setup()
      await renderNewRow()
      const headers = screen.getAllByRole('columnheader').map((header) => header.textContent?.trim())
      expect(headers.indexOf('Out')).toBeGreaterThan(-1)
      expect(headers.indexOf('Out')).toBeLessThan(headers.indexOf('In'))

      await user.click(screen.getByPlaceholderText('Add memo (optional)'))
      await user.tab()

      expect(screen.getByRole('textbox', { name: 'Outflow' })).toHaveFocus()
    })

    it('leaves the category empty when the payee last used a category that no longer exists', async () => {
      const user = userEvent.setup()
      const { dateInput } = await renderNewRow()
      await waitFor(() => expect(dateInput).toHaveFocus())
      await user.keyboard('{Enter}')
      await screen.findByRole('option', { name: 'Bank Interest' })
      await user.keyboard('{ArrowDown}{Enter}')

      expect(await screen.findByRole('option', { name: 'Groceries', selected: false })).toBeInTheDocument()
      await user.keyboard('{Tab}')
      await waitFor(() => expect(screen.getByPlaceholderText('Add memo (optional)')).toHaveFocus())
      const categoryTrigger = screen.getAllByRole('combobox').find((element) => element.tagName === 'BUTTON')
      expect(categoryTrigger).toHaveTextContent('Select category')
    })

    it('opens transfer accounts from the keyboard and picks one', async () => {
      const user = userEvent.setup()
      mockInvoke('account_list', () => [account, savingsAccount])
      const { dateInput } = await renderNewRow()
      await waitFor(() => expect(dateInput).toHaveFocus())
      await user.keyboard('{Enter}')
      const payeeInput = screen.getByPlaceholderText('Type name or select transfer below')
      const transferOption = await screen.findByRole('option', { name: /Transfer to account/i })

      await user.keyboard('{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}')
      expect(transferOption).toHaveAttribute('aria-selected', 'true')
      const savings = await screen.findByRole('option', { name: 'Savings' })
      expect(savings).toHaveAttribute('aria-selected', 'false')

      await user.keyboard('{ArrowRight}')
      expect(savings).toHaveAttribute('aria-selected', 'true')
      await user.keyboard('{ArrowLeft}')
      expect(savings).toHaveAttribute('aria-selected', 'false')
      expect(transferOption).toHaveAttribute('aria-selected', 'true')

      await user.keyboard('{ArrowRight}{Enter}')
      expect(payeeInput).toHaveValue('Transfer: Savings')
      // Category is set automatically for transfers, so focus skips it and lands on Memo.
      await waitFor(() => expect(screen.getByPlaceholderText('Add memo (optional)')).toHaveFocus())
      expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    })

    it('accepts the highlighted payee with Tab and moves on', async () => {
      const user = userEvent.setup()
      const { dateInput, onCreateTransaction } = await renderNewRow()
      await waitFor(() => expect(dateInput).toHaveFocus())
      await user.keyboard('{Enter}')
      const payeeInput = screen.getByPlaceholderText('Type name or select transfer below')
      await screen.findByRole('option', { name: 'Coffee Shop' })

      await user.keyboard('{ArrowDown}{ArrowDown}')
      await user.tab()

      expect(payeeInput).toHaveValue('Starting Balance')
      expect(onCreateTransaction).not.toHaveBeenCalled()
      expect(await screen.findByRole('option', { name: 'Groceries' })).toBeInTheDocument()
    })

    it('accepts the highlighted payee with Shift+Tab and moves back to the date', async () => {
      const user = userEvent.setup()
      const { dateInput } = await renderNewRow()
      await waitFor(() => expect(dateInput).toHaveFocus())
      await user.keyboard('{Enter}')
      const payeeInput = screen.getByPlaceholderText('Type name or select transfer below')
      await screen.findByRole('option', { name: 'Coffee Shop' })

      await user.keyboard('{ArrowDown}')
      await user.tab({ shift: true })

      expect(payeeInput).toHaveValue('Bank Interest')
      await waitFor(() => expect(dateInput).toHaveFocus())
    })

    it('accepts the highlighted transfer account with Tab', async () => {
      const user = userEvent.setup()
      mockInvoke('account_list', () => [account, savingsAccount])
      const { dateInput } = await renderNewRow()
      await waitFor(() => expect(dateInput).toHaveFocus())
      await user.keyboard('{Enter}')
      const payeeInput = screen.getByPlaceholderText('Type name or select transfer below')
      await screen.findByRole('option', { name: /Transfer to account/i })

      await user.keyboard('{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}{ArrowRight}')
      await user.tab()

      expect(payeeInput).toHaveValue('Transfer: Savings')
    })

    it('keeps typed payee text when tabbing with nothing highlighted', async () => {
      const user = userEvent.setup()
      const { dateInput } = await renderNewRow()
      await waitFor(() => expect(dateInput).toHaveFocus())
      await user.keyboard('{Enter}')
      await user.keyboard('Corner Deli')
      await user.tab()

      expect(screen.getByPlaceholderText('Type name or select transfer below')).toHaveValue('Corner Deli')
    })

    it('picks the category with Tab only after moving through the list', async () => {
      const user = userEvent.setup()
      const { dateInput } = await renderNewRow()
      await waitFor(() => expect(dateInput).toHaveFocus())
      await user.keyboard('{Enter}')
      await user.keyboard('Bakery')
      await user.tab()
      await screen.findByRole('listbox')
      const categoryTrigger = () => screen.getAllByRole('combobox').find((element) => element.tagName === 'BUTTON')

      await user.tab()
      await waitFor(() => expect(screen.getByPlaceholderText('Add memo (optional)')).toHaveFocus())
      expect(categoryTrigger()).toHaveTextContent('Select category')

      await user.tab({ shift: true })
      await screen.findByRole('listbox')
      await user.keyboard('{ArrowDown}')
      await user.tab()

      await waitFor(() => expect(screen.getByPlaceholderText('Add memo (optional)')).toHaveFocus())
      expect(categoryTrigger()).toHaveTextContent('Groceries')
    })

    it('lists matching accounts as transfers while typing', async () => {
      const user = userEvent.setup()
      mockInvoke('account_list', () => [account, savingsAccount])
      const { dateInput } = await renderNewRow()
      await waitFor(() => expect(dateInput).toHaveFocus())
      await user.keyboard('{Enter}')
      const payeeInput = screen.getByPlaceholderText('Type name or select transfer below')

      await user.keyboard('sav')
      const match = await screen.findByRole('option', { name: 'Transfer to Savings' })
      expect(screen.queryByRole('option', { name: /Transfer to Checking/ })).not.toBeInTheDocument()

      // "Use typed payee" is first, then the transfer match.
      await user.keyboard('{ArrowDown}{ArrowDown}')
      expect(match).toHaveAttribute('aria-selected', 'true')
      await user.keyboard('{Enter}')

      expect(payeeInput).toHaveValue('Transfer: Savings')
      await waitFor(() => expect(screen.getByPlaceholderText('Add memo (optional)')).toHaveFocus())
    })

    it('wraps the payee menu: ArrowUp from the input to the bottom, ArrowDown from the bottom to the top', async () => {
      const user = userEvent.setup()
      mockInvoke('account_list', () => [account, savingsAccount])
      const { dateInput } = await renderNewRow()
      await waitFor(() => expect(dateInput).toHaveFocus())
      await user.keyboard('{Enter}')
      const payeeInput = screen.getByPlaceholderText('Type name or select transfer below')
      const transferOption = await screen.findByRole('option', { name: /Transfer to account/i })

      await user.keyboard('{ArrowUp}')
      expect(transferOption).toHaveAttribute('aria-selected', 'true')
      expect(await screen.findByRole('option', { name: 'Savings' })).toBeInTheDocument()

      // ArrowDown from the bottom wraps back to the first item and closes the account list.
      await user.keyboard('{ArrowDown}')
      expect(screen.getByRole('option', { name: 'Bank Interest' })).toHaveAttribute('aria-selected', 'true')
      expect(screen.queryByRole('option', { name: 'Savings' })).not.toBeInTheDocument()

      // ArrowUp from the first item returns to the input; ArrowUp again jumps to the bottom.
      await user.keyboard('{ArrowUp}')
      expect(screen.queryAllByRole('option', { selected: true })).toHaveLength(0)
      await user.keyboard('{ArrowUp}')
      expect(transferOption).toHaveAttribute('aria-selected', 'true')
      await user.keyboard('{ArrowRight}{Enter}')
      expect(payeeInput).toHaveValue('Transfer: Savings')
    })

    it('backs out of the payee menu one level per Escape before cancelling the row', async () => {
      const user = userEvent.setup()
      mockInvoke('account_list', () => [account, savingsAccount])
      const { dateInput } = await renderNewRow()
      await waitFor(() => expect(dateInput).toHaveFocus())
      await user.keyboard('{Enter}')
      await screen.findByRole('option', { name: /Transfer to account/i })
      await user.keyboard('{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}{ArrowRight}')
      const savings = await screen.findByRole('option', { name: 'Savings' })
      expect(savings).toHaveAttribute('aria-selected', 'true')

      await user.keyboard('{Escape}')
      expect(savings).toHaveAttribute('aria-selected', 'false')
      await user.keyboard('{Escape}')
      expect(screen.getByRole('option', { name: /Transfer to account/i })).toHaveAttribute('aria-selected', 'false')
      expect(screen.getByRole('textbox', { name: 'Date' })).toBeInTheDocument()

      await user.keyboard('{Escape}')
      await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Date' })).not.toBeInTheDocument())
    })

    const fillNewRow = async (user: ReturnType<typeof userEvent.setup>, dateInput: HTMLElement) => {
      await waitFor(() => expect(dateInput).toHaveFocus())
      await user.clear(dateInput)
      await user.type(dateInput, '03/10/2026')
      await user.keyboard('{Enter}')
      await user.keyboard('Bakery')
      await user.tab()
      await screen.findByRole('listbox')
      await user.keyboard('{Enter}')
      await waitFor(() => expect(screen.getByPlaceholderText('Add memo (optional)')).toHaveFocus())
    }

    it('saves with Cmd+Enter and starts another row on the same date', async () => {
      const user = userEvent.setup()
      const { dateInput, onCreateTransaction } = await renderNewRow()
      await fillNewRow(user, dateInput)

      await user.keyboard('{Meta>}{Enter}{/Meta}')

      await waitFor(() => expect(onCreateTransaction).toHaveBeenCalledTimes(1))
      expect(onCreateTransaction).toHaveBeenCalledWith(
        expect.objectContaining({ date: '2026-03-10', payee: 'Bakery', category_id: category.id, account_id: account.id }),
        expect.anything(),
      )
      const nextDate = await screen.findByRole('textbox', { name: 'Date' })
      await waitFor(() => expect(nextDate).toHaveFocus())
      expect(nextDate).toHaveValue('03/10/2026')
      expect(await screen.findByRole('dialog')).toBeInTheDocument()
      expect(screen.getByPlaceholderText('Type name or select transfer below')).toHaveValue('')
      expect(screen.getAllByRole('combobox').some((element) => element.textContent?.includes('Groceries'))).toBe(false)
    })

    it('carries the picked account over on All Accounts', async () => {
      const user = userEvent.setup()
      mockInvoke('account_list', () => [account, savingsAccount])
      const onCreateTransaction = vi.fn(async () => {})
      const props = {
        transactions: [transaction],
        allTransactions: [transaction],
        accounts: [account, savingsAccount],
        isAccountView: false,
        onSaveTransaction: vi.fn(async () => {}),
        onCreateTransaction,
      }
      const { rerender } = renderWithQuery(<TransactionTable {...props} />)
      rerender(<TransactionTable {...props} triggerAddNew />)
      const dateInput = await screen.findByRole('textbox', { name: 'Date' })
      await waitFor(() => expect(dateInput).toHaveFocus())

      await user.tab({ shift: true })
      await user.click(await screen.findByRole('option', { name: 'Savings' }))
      await fillNewRow(user, dateInput)
      await user.keyboard('{Meta>}{Enter}{/Meta}')

      await waitFor(() => expect(onCreateTransaction).toHaveBeenCalledWith(
        expect.objectContaining({ account_id: savingsAccount.id, date: '2026-03-10' }),
        expect.anything(),
      ))
      const nextDate = await screen.findByRole('textbox', { name: 'Date' })
      expect(nextDate).toHaveValue('03/10/2026')
      const accountTrigger = screen.getAllByRole('combobox').find((element) => element.tagName === 'BUTTON')
      expect(accountTrigger).toHaveTextContent('Savings')
    })

    it('saves and starts another row from the icon button', async () => {
      const user = userEvent.setup()
      const { dateInput, onCreateTransaction } = await renderNewRow()
      await fillNewRow(user, dateInput)

      await user.click(screen.getByRole('button', { name: 'Save and add another' }))

      await waitFor(() => expect(onCreateTransaction).toHaveBeenCalledTimes(1))
      expect(await screen.findByRole('textbox', { name: 'Date' })).toHaveValue('03/10/2026')
      expect(screen.getByPlaceholderText('Type name or select transfer below')).toHaveValue('')
    })

    it('cancels, not saves, when Enter is pressed on a focused Cancel button', async () => {
      const user = userEvent.setup()
      const { dateInput, onCreateTransaction } = await renderNewRow()
      await fillNewRow(user, dateInput)
      screen.getByRole('button', { name: 'Cancel editing' }).focus()

      await user.keyboard('{Enter}')

      await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Date' })).not.toBeInTheDocument())
      expect(onCreateTransaction).not.toHaveBeenCalled()
    })

    it('saves and adds another when Enter is pressed on the focused add-another button', async () => {
      const user = userEvent.setup()
      const { dateInput, onCreateTransaction } = await renderNewRow()
      await fillNewRow(user, dateInput)
      screen.getByRole('button', { name: 'Save and add another' }).focus()

      await user.keyboard('{Enter}')

      await waitFor(() => expect(onCreateTransaction).toHaveBeenCalledTimes(1))
      expect(await screen.findByRole('textbox', { name: 'Date' })).toHaveValue('03/10/2026')
    })

    it('handles Cmd+Enter from the All Accounts footer buttons', async () => {
      const user = userEvent.setup()
      const onCreateTransaction = vi.fn(async () => {})
      const props = {
        transactions: [transaction],
        allTransactions: [transaction],
        accounts: [account],
        isAccountView: false,
        onSaveTransaction: vi.fn(async () => {}),
        onCreateTransaction,
      }
      const { rerender } = renderWithQuery(<TransactionTable {...props} />)
      rerender(<TransactionTable {...props} triggerAddNew />)
      const dateInput = await screen.findByRole('textbox', { name: 'Date' })
      await fillNewRow(user, dateInput)
      screen.getByRole('button', { name: /Cancel/ }).focus()

      await user.keyboard('{Meta>}{Enter}{/Meta}')

      await waitFor(() => expect(onCreateTransaction).toHaveBeenCalledTimes(1))
      expect(await screen.findByRole('textbox', { name: 'Date' })).toHaveValue('03/10/2026')
      expect(screen.getByPlaceholderText('Type name or select transfer below')).toHaveValue('')
    })

    it('closes the row after a plain save', async () => {
      const user = userEvent.setup()
      const { dateInput, onCreateTransaction } = await renderNewRow()
      await fillNewRow(user, dateInput)

      await user.click(screen.getByRole('button', { name: 'Save' }))

      await waitFor(() => expect(onCreateTransaction).toHaveBeenCalledTimes(1))
      await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Date' })).not.toBeInTheDocument())
    })

    it('closes the calendar on the first Escape and cancels the row on the second', async () => {
      const user = userEvent.setup()
      const { dateInput } = await renderNewRow()
      await screen.findByRole('dialog')

      await user.keyboard('{Escape}')
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
      expect(dateInput).toBeInTheDocument()

      await user.keyboard('{Escape}')
      await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Date' })).not.toBeInTheDocument())
    })
  })
})
