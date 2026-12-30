import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import { mockInvoke, resetMockInvoke } from '@/test/mockInvoke'
import { useAppStore } from '@/stores/appStore'
import type { Ledger } from '@/types'
import { ledgerKeys, useLedgers } from '../useLedgers'

function createTestClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0, staleTime: 0 },
      mutations: { retry: false },
    },
  })
}

function LedgersProvider({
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

const createdLedger: Ledger = {
  id: 'ledger-created',
  name: 'New Household',
  currency: 'USD',
  currency_name: 'US Dollar',
  currency_symbol: '$',
  currency_minor_unit: 2,
  demo: false,
  date_format: 'MDY',
  number_format: 'comma_dot',
  setup_status: 'ready',
  created_at: '2026-06-20T00:00:00Z',
  updated_at: '2026-06-20T00:00:00Z',
}

beforeEach(() => {
  resetMockInvoke()
  vi.clearAllMocks()
  useAppStore.setState({ activeLedgerId: null })
})

describe('useLedgers', () => {
  it('makes a newly created ledger immediately visible in the ledgers cache', async () => {
    const client = createTestClient()
    let listCalls = 0

    mockInvoke('ledger_list', () => {
      listCalls += 1
      if (listCalls === 1) return []

      return new Promise<Ledger[]>(() => {
        // Keep the invalidation refetch pending to prove the cache is seeded
        // before native state is read back.
      })
    })
    mockInvoke('ledger_create', () => createdLedger)

    const { result } = renderHook(() => useLedgers(), {
      wrapper: ({ children }) => (
        <LedgersProvider client={client}>{children}</LedgersProvider>
      ),
    })

    await waitFor(() => expect(result.current.ledgers).toEqual([]))

    await act(async () => {
      await result.current.createLedger({
        name: 'New Household',
        currency: 'USD',
        date_format: 'MDY',
        number_format: 'comma_dot',
        setup_method: 'template',
      })
    })

    expect(useAppStore.getState().activeLedgerId).toBe('ledger-created')
    expect(client.getQueryData<Ledger[]>(ledgerKeys.all)).toEqual([createdLedger])
    expect(client.getQueryData<Ledger>(ledgerKeys.detail('ledger-created'))).toEqual(createdLedger)
  })
})
