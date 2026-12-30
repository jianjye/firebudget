import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { renderWithQuery } from '@/test/renderWithProviders'
import { mockInvoke } from '@/test/mockInvoke'
import { useAppStore } from '@/stores/appStore'
import type { CategoryGroup } from '@/types'
import { DeleteCategoryGroupModal } from '../DeleteCategoryGroupModal'

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}))

const LEDGER_ID = 'ledger-1'

const GROUP: CategoryGroup = {
  id: 'group-1',
  ledger_id: LEDGER_ID,
  name: 'Subscriptions',
  sort_order: 1,
  is_hidden: false,
  is_system_category_group: false,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  categories: [],
}

const TARGET_GROUP: CategoryGroup = {
  id: 'group-2',
  ledger_id: LEDGER_ID,
  name: 'Monthly',
  sort_order: 2,
  is_hidden: false,
  is_system_category_group: false,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  categories: [],
}

beforeEach(() => {
  vi.clearAllMocks()
  useAppStore.setState({ activeLedgerId: LEDGER_ID })
  mockInvoke('category_group_list', () => [GROUP, TARGET_GROUP])
})

describe('DeleteCategoryGroupModal', () => {
  it('deletes an empty group without asking for a target group', async () => {
    const deleteCalls: Record<string, unknown>[] = []

    mockInvoke('category_group_deletion_info', () => ({
      category_count: 0,
      visible_category_count: 0,
      hidden_category_count: 0,
      total_transaction_count: 0,
      can_delete: true,
    }))
    mockInvoke('category_group_delete', (args) => {
      deleteCalls.push(args)
      return null
    })

    const onOpenChange = vi.fn()
    const user = userEvent.setup()
    renderWithQuery(
      <DeleteCategoryGroupModal group={GROUP} open={true} onOpenChange={onOpenChange} />,
    )

    expect(await screen.findByText('Nothing will be moved to another group.')).toBeInTheDocument()
    expect(screen.queryByText('Categories to move:')).not.toBeInTheDocument()
    expect(screen.queryByText('Move categories to:')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /^Delete$/ }))

    await waitFor(() => {
      expect(deleteCalls).toEqual([{ id: GROUP.id, reassignToGroupId: null }])
      expect(toast.success).toHaveBeenCalledWith('Category group deleted', {
        description: '"Subscriptions" has been deleted.',
      })
      expect(onOpenChange).toHaveBeenCalledWith(false)
    })
  })

  it('requires a target group when there are categories to move', async () => {
    const deleteCalls: Record<string, unknown>[] = []

    mockInvoke('category_group_deletion_info', () => ({
      category_count: 1,
      visible_category_count: 1,
      hidden_category_count: 0,
      total_transaction_count: 4,
      can_delete: true,
    }))
    mockInvoke('category_group_delete', (args) => {
      deleteCalls.push(args)
      return null
    })

    const user = userEvent.setup()
    renderWithQuery(
      <DeleteCategoryGroupModal group={GROUP} open={true} onOpenChange={vi.fn()} />,
    )

    expect(await screen.findByText('Categories to move:')).toBeInTheDocument()
    expect(screen.getByText('1')).toBeInTheDocument()

    const deleteButton = screen.getByRole('button', { name: /^Delete$/ })
    expect(deleteButton).toBeDisabled()

    await user.click(screen.getByRole('combobox'))
    await user.click(await screen.findByText('Monthly'))
    await user.click(deleteButton)

    await waitFor(() => {
      expect(deleteCalls).toEqual([{ id: GROUP.id, reassignToGroupId: TARGET_GROUP.id }])
    })
  })

  it('calls out hidden categories when a group looks visually empty', async () => {
    mockInvoke('category_group_deletion_info', () => ({
      category_count: 1,
      visible_category_count: 0,
      hidden_category_count: 1,
      total_transaction_count: 0,
      can_delete: true,
    }))
    mockInvoke('category_group_delete', () => null)

    renderWithQuery(
      <DeleteCategoryGroupModal group={GROUP} open={true} onOpenChange={vi.fn()} />,
    )

    expect(
      await screen.findByText(
        'This group only contains hidden categories. Choose a group to move them to before deletion.',
      ),
    ).toBeInTheDocument()
    expect(screen.getByText('1 hidden')).toBeInTheDocument()
    expect(screen.getByText('Move categories to:')).toBeInTheDocument()
  })

  it('shows guidance when there are categories to move but no target group', async () => {
    mockInvoke('category_group_list', () => [GROUP])
    mockInvoke('category_group_deletion_info', () => ({
      category_count: 1,
      visible_category_count: 1,
      hidden_category_count: 0,
      total_transaction_count: 0,
      can_delete: true,
    }))
    mockInvoke('category_group_delete', () => null)

    renderWithQuery(
      <DeleteCategoryGroupModal group={GROUP} open={true} onOpenChange={vi.fn()} />,
    )

    expect(
      await screen.findByText('Create or unhide another category group before deleting this one.'),
    ).toBeInTheDocument()
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Delete$/ })).toBeDisabled()
  })
})
