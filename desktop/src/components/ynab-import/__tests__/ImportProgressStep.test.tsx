import type { ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { ledgerKeys } from '@/hooks/useLedgers'
import { mockInvoke } from '@/test/mockInvoke'
import type { YnabParseResult } from '@/types'
import { ImportProgressStep } from '../ImportProgressStep'

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children: ReactNode }) => <>{children}</>,
}))

const emptyParseResult: YnabParseResult = {
  accounts: [],
  category_groups: [],
  categories: [],
  budgets: [],
  transactions: {
    regular: [],
    transfers: [],
    unmatched_transfers: [],
    starting_balances: [],
  },
  errors: { register: [], plan: [] },
  stats: {
    register: { total_rows: 0, error_count: 0 },
    plan: { total_rows: 0, error_count: 0 },
    transfers: { total_transfers: 0, matched_pairs: 0, unmatched: 0 },
  },
}

const parseResultWithTransactionTypes: YnabParseResult = {
  ...emptyParseResult,
  transactions: {
    regular: [],
    unmatched_transfers: [],
    transfers: [
      {
        outflow: {} as YnabParseResult['transactions']['regular'][number],
        inflow: {} as YnabParseResult['transactions']['regular'][number],
      },
      {
        outflow: {} as YnabParseResult['transactions']['regular'][number],
        inflow: {} as YnabParseResult['transactions']['regular'][number],
      },
    ],
    starting_balances: [
      {} as YnabParseResult['transactions']['regular'][number],
    ],
  },
}

describe('ImportProgressStep', () => {
  it('invalidates ledger list and detail after a successful import', async () => {
    mockInvoke('import_ynab_execute', () => ({
      success: true,
      errors: [],
      affected_months: [],
      stats: {
        groups_created: 0,
        categories_created: 0,
        accounts_created: 0,
        transactions_created: 0,
        budgets_set: 0,
      },
    }))

    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false, gcTime: 0 },
        mutations: { retry: false },
      },
    })
    const invalidateQueries = vi.spyOn(queryClient, 'invalidateQueries')

    render(
      <QueryClientProvider client={queryClient}>
        <ImportProgressStep
          ledgerId="ledger-1"
          ledgerName="YNAB Migration"
          parseResult={emptyParseResult}
          accountConfigs={[]}
          onRetry={() => {}}
        />
      </QueryClientProvider>,
    )

    expect(await screen.findByText('Import Complete!')).toBeInTheDocument()
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ledgerKeys.all })
    expect(invalidateQueries).toHaveBeenCalledWith({ queryKey: ledgerKeys.detail('ledger-1') })
  })

  it('separates regular transactions, matched transfer pairs, and starting balances', async () => {
    mockInvoke('import_ynab_execute', () => ({
      success: true,
      errors: [],
      affected_months: [],
      stats: {
        groups_created: 1,
        categories_created: 2,
        accounts_created: 3,
        transactions_created: 41,
        transfers_created: 2,
        starting_balances_created: 1,
        budgets_set: 4,
      },
    }))

    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false, gcTime: 0 },
        mutations: { retry: false },
      },
    })

    render(
      <QueryClientProvider client={queryClient}>
        <ImportProgressStep
          ledgerId="ledger-1"
          ledgerName="YNAB Migration"
          parseResult={parseResultWithTransactionTypes}
          accountConfigs={[]}
          onRetry={() => {}}
        />
      </QueryClientProvider>,
    )

    expect(await screen.findByText('Import Complete!')).toBeInTheDocument()
    expect(screen.getByText('Regular & unmatched')).toBeInTheDocument()
    expect(screen.getByText('Matched transfer pairs')).toBeInTheDocument()
    expect(screen.getByText('Starting balances')).toBeInTheDocument()
    expect(screen.getByText('Budget entries')).toBeInTheDocument()
    expect(screen.getByText('41')).toBeInTheDocument()
    expect(screen.getAllByText('2')).not.toHaveLength(0)
  })
})
