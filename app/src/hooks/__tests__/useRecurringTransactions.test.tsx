import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import type { ReactNode } from 'react'
import { mockInvoke, resetMockInvoke } from '@/test/mockInvoke'
import { useAppStore } from '@/stores/appStore'
import type {
  CreateRecurringRuleInput,
  RecurringMaterializationResult,
  RecurringRule,
  RecurringRuleSaveResult,
  UpdateRecurringRuleInput,
} from '@/types'
import {
  recurringKeys,
  useRecurrencePreview,
  useRecurringMutations,
  useRecurringTransactions,
} from '../useRecurringTransactions'

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}))

const LEDGER_ID = 'ledger-1'

const materialization: RecurringMaterializationResult = {
  generated_occurrence_count: 0,
  created_transaction_count: 0,
  blocked_rules: [],
  failed_rules: [],
  has_more_due: false,
}

const recurringRule: RecurringRule = {
  id: 'recurring-1',
  ledger_id: LEDGER_ID,
  rule_kind: 'regular',
  source_account_id: 'account-1',
  destination_account_id: null,
  category_id: 'category-1',
  payee: 'Landlord',
  memo: 'Rent',
  amount_minor: -120_000,
  start_date: '2026-07-01',
  next_date: '2026-08-01',
  interval_count: 1,
  interval_unit: 'month',
  anchor_day: 1,
  anchor_is_month_end: false,
  end_date: null,
  stopped_at: null,
  revision: 1,
  source_account_name: 'Checking',
  destination_account_name: null,
  category_display: 'Housing: Rent',
  source_account_is_closed: false,
  destination_account_is_closed: null,
  created_at: '2026-07-01T00:00:00Z',
  updated_at: '2026-07-01T00:00:00Z',
}

const createInput: CreateRecurringRuleInput = {
  rule_kind: 'regular',
  source_account_id: 'account-1',
  category_id: 'category-1',
  payee: 'Landlord',
  memo: 'Rent',
  amount_minor: -120_000,
  start_date: '2026-08-01',
  interval_count: 1,
  interval_unit: 'month',
}

const updateInput: UpdateRecurringRuleInput = {
  source_account_id: 'account-1',
  category_id: 'category-1',
  payee: 'New landlord',
  memo: 'Updated rent',
  amount_minor: -125_000,
  start_date: '2026-08-01',
  interval_count: 1,
  interval_unit: 'month',
  expected_revision: 1,
}

function createTestClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0, staleTime: 0 },
      mutations: { retry: false },
    },
  })
}

function RecurringProvider({
  client,
  children,
}: {
  client: QueryClient
  children: ReactNode
}) {
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>
}

beforeEach(() => {
  resetMockInvoke()
  vi.clearAllMocks()
  useAppStore.setState({ activeLedgerId: LEDGER_ID })
})

describe('recurring transaction queries', () => {
  it('routes projected-row and cadence-preview queries through the desktop API', async () => {
    const client = createTestClient()
    const list = vi.fn(() => [recurringRule])
    const preview = vi.fn(() => ({ dates: ['2026-08-01', '2026-09-01', '2026-10-01'] }))
    mockInvoke('recurring_transaction_list', list)
    mockInvoke('recurring_transaction_preview', preview)

    const { result: listResult } = renderHook(
      () => useRecurringTransactions('account-1'),
      {
        wrapper: ({ children }) => (
          <RecurringProvider client={client}>{children}</RecurringProvider>
        ),
      },
    )
    const previewInput = {
      start_date: '2026-08-01',
      interval_count: 1,
      interval_unit: 'month' as const,
      count: 3,
    }
    const { result: previewResult } = renderHook(
      () => useRecurrencePreview(previewInput),
      {
        wrapper: ({ children }) => (
          <RecurringProvider client={client}>{children}</RecurringProvider>
        ),
      },
    )

    await waitFor(() => expect(listResult.current.isSuccess).toBe(true))
    await waitFor(() => expect(previewResult.current.isSuccess).toBe(true))

    expect(list).toHaveBeenCalledWith({
      ledgerId: LEDGER_ID,
      accountId: 'account-1',
    })
    expect(preview).toHaveBeenCalledWith({ input: previewInput })
    expect(listResult.current.data).toEqual([recurringRule])
    expect(previewResult.current.data?.dates).toEqual([
      '2026-08-01',
      '2026-09-01',
      '2026-10-01',
    ])
  })
})

describe('useRecurringMutations', () => {
  it('routes every recurring action and invalidates all affected financial queries', async () => {
    const client = createTestClient()
    const invalidateQueries = vi.spyOn(client, 'invalidateQueries')
    const saveResult: RecurringRuleSaveResult = {
      recurring_transaction: recurringRule,
      materialization,
    }

    const create = vi.fn(() => saveResult)
    const update = vi.fn(() => ({
      ...saveResult,
      recurring_transaction: { ...recurringRule, revision: 2 },
    }))
    const stop = vi.fn(() => ({ ...recurringRule, stopped_at: '2026-07-18T00:00:00Z' }))
    const enter = vi.fn(() => materialization)
    const sweep = vi.fn(() => materialization)
    mockInvoke('recurring_transaction_create', create)
    mockInvoke('recurring_transaction_update', update)
    mockInvoke('recurring_transaction_stop', stop)
    mockInvoke('recurring_transaction_enter_next', enter)
    mockInvoke('recurring_transaction_materialize_due', sweep)

    const { result } = renderHook(() => useRecurringMutations(), {
      wrapper: ({ children }) => (
        <RecurringProvider client={client}>{children}</RecurringProvider>
      ),
    })

    await act(async () => {
      await result.current.createRecurring(createInput)
    })

    expect(create).toHaveBeenCalledWith({ ledgerId: LEDGER_ID, input: createInput })
    for (const queryKey of [
      recurringKeys.projectedRoot(LEDGER_ID),
      ['transactions', LEDGER_ID],
      ['accounts', 'all', LEDGER_ID],
      ['budgets', LEDGER_ID],
      ['categoryDeletionInfo', LEDGER_ID],
    ]) {
      expect(invalidateQueries).toHaveBeenCalledWith({ queryKey })
    }

    invalidateQueries.mockClear()
    await act(async () => {
      await result.current.updateRecurring({ id: 'recurring-1', input: updateInput })
      await result.current.stopRecurring({ id: 'recurring-1', expectedRevision: 2 })
      await result.current.enterRecurring('recurring-1')
      await result.current.materializeDue()
    })

    expect(update).toHaveBeenCalledWith({
      ledgerId: LEDGER_ID,
      id: 'recurring-1',
      input: updateInput,
    })
    expect(stop).toHaveBeenCalledWith({
      ledgerId: LEDGER_ID,
      id: 'recurring-1',
      expectedRevision: 2,
    })
    expect(enter).toHaveBeenCalledWith({ ledgerId: LEDGER_ID, id: 'recurring-1' })
    expect(sweep).toHaveBeenCalledWith({ ledgerId: LEDGER_ID })
    expect(invalidateQueries).toHaveBeenCalledWith({
      queryKey: recurringKeys.projectedRoot(LEDGER_ID),
    })
    expect(toast.success).toHaveBeenCalledWith('Recurring transaction saved.')
    expect(toast.success).toHaveBeenCalledWith('Recurring transaction updated.')
    expect(toast.success).toHaveBeenCalledWith('Recurring transaction stopped.')
    expect(toast.success).toHaveBeenCalledWith(
      'Transaction entered and recurring schedule advanced.',
    )
  })

  it('surfaces the backend reason when a recurring save fails', async () => {
    const client = createTestClient()
    mockInvoke('recurring_transaction_create', () => {
      throw new Error('The selected account is closed. Choose an open account.')
    })

    const { result } = renderHook(() => useRecurringMutations(), {
      wrapper: ({ children }) => (
        <RecurringProvider client={client}>{children}</RecurringProvider>
      ),
    })

    await act(async () => {
      await expect(result.current.createRecurring(createInput)).rejects.toThrow('closed')
    })

    expect(toast.error).toHaveBeenCalledWith(
      'The selected account is closed. Choose an open account.',
    )
  })
})
