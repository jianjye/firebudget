import { describe, expect, it, vi, beforeEach } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { renderWithQuery } from '@/test/renderWithProviders'
import { mockInvoke } from '@/test/mockInvoke'
import { useAppStore } from '@/stores/appStore'
import type { Category, CategoryGroup } from '@/types'
import { DeleteCategoryModal } from '../DeleteCategoryModal'

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}))

const LEDGER_ID = 'ledger-1'

const LEDGER = {
  id: LEDGER_ID,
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
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
}

const CATEGORY: Category = {
  id: 'cat-1',
  ledger_id: LEDGER_ID,
  group_id: 'group-1',
  name: 'Groceries',
  sort_order: 1,
  is_hidden: false,
  is_system_category: false,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
}

const TARGET_CATEGORY: Category = {
  id: 'cat-2',
  ledger_id: LEDGER_ID,
  group_id: 'group-1',
  name: 'Utilities',
  sort_order: 2,
  is_hidden: false,
  is_system_category: false,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
}

const GROUPS: CategoryGroup[] = [
  {
    id: 'group-1',
    ledger_id: LEDGER_ID,
    name: 'Monthly',
    sort_order: 1,
    is_hidden: false,
    is_system_category_group: false,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    categories: [CATEGORY, TARGET_CATEGORY],
  },
]

beforeEach(() => {
  vi.clearAllMocks()
  useAppStore.setState({ activeLedgerId: LEDGER_ID })
  mockInvoke('ledger_get', () => LEDGER)
  mockInvoke('category_group_list', () => GROUPS)
})

describe('DeleteCategoryModal', () => {
  it('deletes an empty category without asking for a target category', async () => {
    const deleteCalls: Record<string, unknown>[] = []

    mockInvoke('category_deletion_info', () => ({
      transaction_count: 0,
      budget_assignment_count: 0,
      recurring_rule_count: 0,
      has_data_to_move: false,
      can_delete: true,
    }))
    mockInvoke('category_delete', (args) => {
      deleteCalls.push(args)
      return null
    })

    const onOpenChange = vi.fn()
    const user = userEvent.setup()
    renderWithQuery(
      <DeleteCategoryModal category={CATEGORY} open={true} onOpenChange={onOpenChange} />,
    )

    expect(await screen.findByText('Nothing will be moved to another category.')).toBeInTheDocument()
    expect(screen.queryByText('Move transactions, budgets, and recurring schedules to:')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /^Delete$/ }))

    await waitFor(() => {
      expect(deleteCalls).toEqual([{ id: CATEGORY.id, reassignToCategoryId: null }])
      expect(toast.success).toHaveBeenCalledWith('Category deleted', {
        description: '"Groceries" has been deleted.',
      })
      expect(onOpenChange).toHaveBeenCalledWith(false)
    })
  })

  it('requires a target category when there is data to move', async () => {
    const deleteCalls: Record<string, unknown>[] = []

    mockInvoke('category_deletion_info', () => ({
      transaction_count: 2,
      budget_assignment_count: 3,
      recurring_rule_count: 4,
      has_data_to_move: true,
      can_delete: true,
    }))
    mockInvoke('category_delete', (args) => {
      deleteCalls.push(args)
      return null
    })

    const user = userEvent.setup()
    renderWithQuery(
      <DeleteCategoryModal category={CATEGORY} open={true} onOpenChange={vi.fn()} />,
    )

    expect(await screen.findByText('Move transactions, budgets, and recurring schedules to:')).toBeInTheDocument()
    expect(screen.getByText('Budget months to merge:')).toBeInTheDocument()
    expect(screen.getByText('3')).toBeInTheDocument()
    expect(screen.getByText('Recurring schedules to move:')).toBeInTheDocument()
    expect(screen.getByText('4')).toBeInTheDocument()

    const deleteButton = screen.getByRole('button', { name: /^Delete$/ })
    expect(deleteButton).toBeDisabled()

    await user.click(screen.getByRole('combobox'))
    await user.click(await screen.findByText('Utilities'))
    await user.click(deleteButton)

    await waitFor(() => {
      expect(deleteCalls).toEqual([{ id: CATEGORY.id, reassignToCategoryId: TARGET_CATEGORY.id }])
    })
  })

  it('shows guidance when there is data to move but no target category', async () => {
    mockInvoke('category_group_list', () => [{
      ...GROUPS[0],
      categories: [CATEGORY],
    }])
    mockInvoke('category_deletion_info', () => ({
      transaction_count: 1,
      budget_assignment_count: 1,
      recurring_rule_count: 1,
      has_data_to_move: true,
      can_delete: true,
    }))
    mockInvoke('category_delete', () => null)

    renderWithQuery(
      <DeleteCategoryModal category={CATEGORY} open={true} onOpenChange={vi.fn()} />,
    )

    expect(
      await screen.findByText('Create or unhide another category before deleting this one.'),
    ).toBeInTheDocument()
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Delete$/ })).toBeDisabled()
  })
})
