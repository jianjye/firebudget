import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import { useAppStore } from '@/stores/appStore'
import { DesktopEventProvider } from '../DesktopEventProvider'
import {
  onBudgetsUpdated,
  onCategoryBudgetUpdated,
  onCategoryDeleted,
  onCategoriesChanged,
  onImportComplete,
  onRecurringTransactionsChanged,
  onTransactionCreated,
  onTransactionDeleted,
  onTransactionUpdated,
} from '@/lib/desktopEvents'

vi.mock('@/lib/desktopEvents', () => ({
  onRunningBalancesUpdated: vi.fn(() => Promise.resolve(vi.fn())),
  onBudgetsUpdated: vi.fn(() => Promise.resolve(vi.fn())),
  onCategoryBudgetUpdated: vi.fn(() => Promise.resolve(vi.fn())),
  onTransactionCreated: vi.fn(() => Promise.resolve(vi.fn())),
  onTransactionUpdated: vi.fn(() => Promise.resolve(vi.fn())),
  onTransactionDeleted: vi.fn(() => Promise.resolve(vi.fn())),
  onImportComplete: vi.fn(() => Promise.resolve(vi.fn())),
  onCategoryDeleted: vi.fn(() => Promise.resolve(vi.fn())),
  onCategoriesChanged: vi.fn(() => Promise.resolve(vi.fn())),
  onCategoryGroupDeleted: vi.fn(() => Promise.resolve(vi.fn())),
  onRecurringTransactionsChanged: vi.fn(() => Promise.resolve(vi.fn())),
}))

const LEDGER_ID = 'ledger-1'

function createTestClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: Infinity, staleTime: 30_000 },
      mutations: { retry: false },
    },
  })
}

function renderProvider(client: QueryClient) {
  function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>
  }

  return render(
    <DesktopEventProvider>
      <div>child</div>
    </DesktopEventProvider>,
    { wrapper: Wrapper },
  )
}

function firstCallback(mockedListener: unknown) {
  return vi.mocked(mockedListener as (callback: unknown) => Promise<() => void>)
    .mock.calls[0][0] as (payload?: unknown) => void
}

beforeEach(() => {
  vi.clearAllMocks()
  useAppStore.setState({ activeLedgerId: LEDGER_ID })
})

describe('DesktopEventProvider', () => {
  it('invalidates category deletion info for budget events', async () => {
    const client = createTestClient()
    const categoryDeletionKey = ['categoryDeletionInfo', LEDGER_ID, 'cat-1'] as const
    client.setQueryData(categoryDeletionKey, { can_delete: true })

    renderProvider(client)

    await waitFor(() => expect(onBudgetsUpdated).toHaveBeenCalled())
    expect(client.getQueryState(categoryDeletionKey)?.isInvalidated).toBe(false)

    firstCallback(onBudgetsUpdated)()
    expect(client.getQueryState(categoryDeletionKey)?.isInvalidated).toBe(true)

    client.setQueryData(categoryDeletionKey, { can_delete: true })
    expect(client.getQueryState(categoryDeletionKey)?.isInvalidated).toBe(false)

    firstCallback(onCategoryBudgetUpdated)()
    expect(client.getQueryState(categoryDeletionKey)?.isInvalidated).toBe(true)
  })

  it('invalidates deletion info for transaction and import events', async () => {
    const client = createTestClient()
    const categoryDeletionKey = ['categoryDeletionInfo', LEDGER_ID, 'cat-1'] as const
    const groupDeletionKey = ['categoryGroupDeletionInfo', LEDGER_ID, 'group-1'] as const

    renderProvider(client)

    await waitFor(() => expect(onTransactionCreated).toHaveBeenCalled())

    for (const listener of [onTransactionCreated, onTransactionUpdated, onTransactionDeleted, onImportComplete]) {
      client.setQueryData(categoryDeletionKey, { can_delete: true })
      client.setQueryData(groupDeletionKey, { can_delete: true })
      expect(client.getQueryState(categoryDeletionKey)?.isInvalidated).toBe(false)
      expect(client.getQueryState(groupDeletionKey)?.isInvalidated).toBe(false)

      firstCallback(listener)({ affected_months: [] })

      expect(client.getQueryState(categoryDeletionKey)?.isInvalidated).toBe(true)
      expect(client.getQueryState(groupDeletionKey)?.isInvalidated).toBe(true)
    }
  })

  it('invalidates recurring projections and their financial effects for recurring events', async () => {
    const client = createTestClient()
    const affectedKeys = [
      ['recurringTransactions', LEDGER_ID, 'projected', 'all'],
      ['transactions', LEDGER_ID],
      ['accounts', 'all', LEDGER_ID],
      ['budgets', LEDGER_ID],
      ['categoryDeletionInfo', LEDGER_ID, 'cat-1'],
    ] as const

    for (const queryKey of affectedKeys) {
      client.setQueryData(queryKey, { value: 'cached' })
    }

    renderProvider(client)
    await waitFor(() => expect(onRecurringTransactionsChanged).toHaveBeenCalled())

    firstCallback(onRecurringTransactionsChanged)({ ledger_id: LEDGER_ID })

    for (const queryKey of affectedKeys) {
      expect(client.getQueryState(queryKey)?.isInvalidated).toBe(true)
    }
  })

  it('invalidates recurring projections when a category is deleted', async () => {
    const client = createTestClient()
    const recurringProjectionKey = ['recurringTransactions', LEDGER_ID, 'projected', 'all'] as const
    client.setQueryData(recurringProjectionKey, [])

    renderProvider(client)
    await waitFor(() => expect(onCategoryDeleted).toHaveBeenCalled())

    firstCallback(onCategoryDeleted)()

    expect(client.getQueryState(recurringProjectionKey)?.isInvalidated).toBe(true)
  })

  it('invalidates categories and budgets when an agent changes categories', async () => {
    const client = createTestClient()
    const keys = [['categories', LEDGER_ID], ['categoryGroups', LEDGER_ID], ['budgets', LEDGER_ID]] as const
    const otherKey = ['categories', 'ledger-2'] as const
    for (const key of keys) client.setQueryData(key, [])
    client.setQueryData(otherKey, [])

    renderProvider(client)
    await waitFor(() => expect(onCategoriesChanged).toHaveBeenCalled())

    firstCallback(onCategoriesChanged)({ ledger_id: 'ledger-2' })
    for (const key of keys) expect(client.getQueryState(key)?.isInvalidated).toBe(false)

    firstCallback(onCategoriesChanged)({ ledger_id: LEDGER_ID })
    for (const key of keys) expect(client.getQueryState(key)?.isInvalidated).toBe(true)
  })
})
