import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { YnabParseResult } from '@/types'
import { ImportSummaryStep } from '../ImportSummaryStep'

const parseResult: YnabParseResult = {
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

describe('ImportSummaryStep', () => {
  it('names the destination budget and protects other budgets in the pre-import copy', () => {
    render(
      <ImportSummaryStep
        ledgerName="Family Budget"
        parseResult={parseResult}
        accountConfigs={[]}
        onConfirm={() => {}}
        onBack={() => {}}
      />,
    )

    expect(screen.getByText(/add data only to “Family Budget”/)).toBeInTheDocument()
    expect(screen.getByText(/other FireBudget budgets will not be merged into or overwritten/)).toBeInTheDocument()
  })
})
