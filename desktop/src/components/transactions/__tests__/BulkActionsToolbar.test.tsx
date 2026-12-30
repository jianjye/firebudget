import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderWithQuery } from '@/test/renderWithProviders'
import { mockInvoke } from '@/test/mockInvoke'
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useAppStore } from '@/stores/appStore'
import { BulkActionsToolbar } from '../BulkActionsToolbar'

const LEDGER_ID = 'led-1'

const transaction = {
  id: 'txn-1',
  ledger_id: LEDGER_ID,
  account_id: 'acc-1',
  category_id: 'cat-1',
  category_has_value: true,
  payee: 'Grocer',
  memo: '',
  amount: -25,
  amount_minor: -2500,
  date: '2026-01-10',
  transfer_pair_id: null,
  transfer_account_id: null,
  transfer_type: null,
  budget_impact: true,
  running_balance_minor: 10000,
  import_id: null,
  recurring_occurrence_id: null,
  cleared_at: null,
  reconciled_at: null,
  created_at: '2026-01-10T00:00:00Z',
  updated_at: '2026-01-10T00:00:00Z',
  account_name: 'Checking',
  category_display: 'Groceries',
  is_transfer: false,
  account_is_closed: false,
  transfer_account_is_closed: false,
}

beforeEach(() => {
  useAppStore.setState({ activeLedgerId: LEDGER_ID })
  mockInvoke('account_list', () => [])
  mockInvoke('category_group_list', () => [])
})

describe('BulkActionsToolbar', () => {
  it('renders nothing when no rows are selected', () => {
    const { container } = renderWithQuery(
      <BulkActionsToolbar
        selectedTransactions={[]}
        onClearSelection={vi.fn()}
        onCategorize={vi.fn(async () => {})}
        onMakeTransfer={vi.fn(async () => {})}
        onMoveAccount={vi.fn(async () => {})}
        onDelete={vi.fn()}
      />,
    )

    expect(container).toBeEmptyDOMElement()
  })

  it('shows the selected count and actions', () => {
    renderWithQuery(
      <BulkActionsToolbar
        selectedTransactions={[transaction]}
        onClearSelection={vi.fn()}
        onCategorize={vi.fn(async () => {})}
        onMakeTransfer={vi.fn(async () => {})}
        onMoveAccount={vi.fn(async () => {})}
        onDelete={vi.fn()}
      />,
    )

    expect(screen.getByText(/selected/)).toHaveTextContent('1 selected')
    expect(screen.getByRole('button', { name: 'Categorize' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Make Transfer' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Move to Account' })).toBeInTheDocument()
  })

  it('calls clear and delete callbacks', async () => {
    const user = userEvent.setup()
    const onClearSelection = vi.fn()
    const onDelete = vi.fn()

    renderWithQuery(
      <BulkActionsToolbar
        selectedTransactions={[transaction]}
        onClearSelection={onClearSelection}
        onCategorize={vi.fn(async () => {})}
        onMakeTransfer={vi.fn(async () => {})}
        onMoveAccount={vi.fn(async () => {})}
        onDelete={onDelete}
      />,
    )

    await user.click(screen.getByRole('button', { name: 'Clear selection' }))
    await user.click(screen.getByRole('button', { name: 'Delete 1 transaction' }))

    expect(onClearSelection).toHaveBeenCalledTimes(1)
    expect(onDelete).toHaveBeenCalledTimes(1)
  })
})
