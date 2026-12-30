import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import { mockInvoke, resetMockInvoke } from '@/test/mockInvoke'
import { useAppStore } from '@/stores/appStore'
import { useCategoryMutations } from '../useCategories'

const LEDGER_ID = 'ledger-1'

function createTestClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0, staleTime: 30_000 },
      mutations: { retry: false },
    },
  })
}

function CategoriesProvider({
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

beforeEach(() => {
  resetMockInvoke()
  vi.clearAllMocks()
  useAppStore.setState({ activeLedgerId: LEDGER_ID })
})

describe('useCategoryMutations', () => {
  it('invalidates category deletion info after visibility changes', async () => {
    const client = createTestClient()
    const categoryDeletionKey = ['categoryDeletionInfo', LEDGER_ID, 'cat-1'] as const
    const groupDeletionKey = ['categoryGroupDeletionInfo', LEDGER_ID, 'group-1'] as const
    const recurringProjectionKey = ['recurringTransactions', LEDGER_ID, 'projected', 'all'] as const

    client.setQueryData(categoryDeletionKey, {
      transaction_count: 0,
      budget_assignment_count: 0,
      recurring_rule_count: 0,
      has_data_to_move: false,
      can_delete: true,
    })
    client.setQueryData(groupDeletionKey, {
      category_count: 1,
      visible_category_count: 0,
      hidden_category_count: 1,
      total_transaction_count: 0,
      can_delete: true,
    })
    client.setQueryData(recurringProjectionKey, [])

    expect(client.getQueryState(categoryDeletionKey)?.isInvalidated).toBe(false)
    expect(client.getQueryState(groupDeletionKey)?.isInvalidated).toBe(false)
    expect(client.getQueryState(recurringProjectionKey)?.isInvalidated).toBe(false)

    mockInvoke('category_visibility_bulk', () => 1)

    const { result } = renderHook(() => useCategoryMutations(), {
      wrapper: ({ children }) => (
        <CategoriesProvider client={client}>{children}</CategoriesProvider>
      ),
    })

    await act(async () => {
      await result.current.updateCategoriesVisibility([
        { id: 'cat-1', type: 'category', is_hidden: false },
      ])
    })

    await waitFor(() => {
      expect(client.getQueryState(categoryDeletionKey)?.isInvalidated).toBe(true)
      expect(client.getQueryState(groupDeletionKey)?.isInvalidated).toBe(true)
      expect(client.getQueryState(recurringProjectionKey)?.isInvalidated).toBe(true)
    })
  })
})
