import { describe, expect, it } from 'vitest'
import { apiClient } from '@/lib/api'
import { mockInvoke } from '@/test/mockInvoke'

describe('apiClient YNAB import adapters', () => {
  it('transforms the desktop parse response into the frontend YNAB shape', async () => {
    mockInvoke('ledger_get', () => ({
      id: 'ledger-1',
      name: 'Main',
      currency: 'USD',
      date_format: 'MDY',
      number_format: 'comma_dot',
      setup_status: 'ynab_import_pending',
      created_at: '',
      updated_at: '',
    }))

    mockInvoke('import_ynab_parse', ({ ledgerId, registerCsvPath, planCsvPath, dateFormat }) => {
      expect(ledgerId).toBe('ledger-1')
      expect(registerCsvPath).toBe('/tmp/Register.csv')
      expect(planCsvPath).toBe('/tmp/Plan.csv')
      expect(dateFormat).toBe('MDY')

      return {
        register: {
          accounts: ['Checking', 'Car Loan'],
          transactions: [
            {
              row_number: 2,
              account: 'Checking',
              date: '2026-01-02',
              payee: 'Grocer',
              category_group: 'Food',
              category: 'Groceries',
              memo: 'Weekly',
              amount_minor: -4500,
              is_transfer: false,
              is_starting_balance: false,
              is_inflow: false,
              transfer_to_account: null,
            },
            {
              row_number: 3,
              account: 'Checking',
              date: '2026-01-03',
              payee: 'Transfer : Car Loan',
              category_group: 'Debt',
              category: 'Loan Payment',
              memo: null,
              amount_minor: -10000,
              is_transfer: true,
              is_starting_balance: false,
              is_inflow: false,
              transfer_to_account: 'Car Loan',
            },
            {
              row_number: 4,
              account: 'Car Loan',
              date: '2026-01-03',
              payee: 'Transfer : Checking',
              category_group: 'Debt',
              category: 'Loan Payment',
              memo: null,
              amount_minor: 10000,
              is_transfer: true,
              is_starting_balance: false,
              is_inflow: false,
              transfer_to_account: 'Checking',
            },
            {
              row_number: 5,
              account: 'Checking',
              date: '2026-01-01',
              payee: 'Starting Balance',
              category_group: 'Inflow',
              category: 'Ready to Assign',
              memo: null,
              amount_minor: 50000,
              is_transfer: false,
              is_starting_balance: true,
              is_inflow: true,
              transfer_to_account: null,
            },
          ],
          errors: ['Row 12: Invalid date'],
          stats: { total_rows: 20 },
        },
        plan: {
          category_groups: ['Hidden Categories', 'Transport', 'Food'],
          categories: {
            'Hidden Categories': ['Old Debt'],
            Transport: ['Fuel', 'Bus'],
            Food: ['Groceries', 'Dining Out'],
          },
          budgets: [
            {
              category_group: 'Food',
              category: 'Groceries',
              year: 2026,
              month: 1,
              budgeted_minor: 20000,
            },
            {
              category_group: 'Food',
              category: 'Dining Out',
              year: 2026,
              month: 1,
              budgeted_minor: 0,
            },
          ],
          errors: ['Row 4: Invalid month'],
          stats: { total_rows: 8 },
        },
      }
    })

    const result = await apiClient.parseYnabFiles('/tmp/Register.csv', '/tmp/Plan.csv', 'ledger-1')

    expect(result.accounts).toEqual([
      { name: 'Checking', detected_type: 'cash', confidence: 'low' },
      { name: 'Car Loan', detected_type: 'loan', confidence: 'high' },
    ])
    expect(result.category_groups).toEqual([
      { name: 'Food', is_hidden: false },
      { name: 'Transport', is_hidden: false },
      { name: 'Hidden Categories', is_hidden: true },
    ])
    expect(result.categories).toEqual([
      { name: 'Dining Out', group_name: 'Food', is_hidden: false },
      { name: 'Groceries', group_name: 'Food', is_hidden: false },
      { name: 'Bus', group_name: 'Transport', is_hidden: false },
      { name: 'Fuel', group_name: 'Transport', is_hidden: false },
      { name: 'Old Debt', group_name: 'Hidden Categories', is_hidden: true },
    ])
    expect(result.budgets).toHaveLength(1)
    expect(result.transactions.regular).toHaveLength(1)
    expect(result.transactions.transfers).toHaveLength(1)
    expect(result.transactions.unmatched_transfers).toHaveLength(0)
    expect(result.transactions.starting_balances).toHaveLength(1)
    expect(result.errors.register[0]).toEqual({ row_number: 12, error: 'Invalid date' })
    expect(result.errors.plan[0]).toEqual({ row_number: 4, error: 'Invalid month' })
    expect(result.stats.transfers).toEqual({
      total_transfers: 2,
      matched_pairs: 1,
      unmatched: 0,
    })
  })

  it('transforms the frontend execute request into the desktop import payload', async () => {
    mockInvoke('import_ynab_execute', ({ input }) => {
      const payload = input as any

      expect(payload.ledger_id).toBe('ledger-1')
      expect(payload.category_groups).toEqual(['Debt'])
      expect(payload.categories).toEqual({ Debt: ['Car Payment'] })
      expect(payload.accounts).toEqual([
        {
          name: 'Car Loan',
          detected_type: 'loan',
          transfer_category_key: 'Debt:Car Payment',
        },
      ])
      expect(payload.transfer_pairs).toHaveLength(1)
      expect(payload.unmatched_transfers).toHaveLength(1)

      return {
        success: true,
        stats: {
          groups_created: 1,
          categories_created: 1,
          accounts_created: 1,
          transactions_created: 3,
          budgets_set: 2,
        },
        errors: [],
      }
    })

    const result = await apiClient.executeYnabImport({
      ledger_id: 'ledger-1',
      category_groups: [{ name: 'Debt', is_hidden: false }],
      categories: [{ name: 'Car Payment', group_name: 'Debt', is_hidden: false }],
      accounts: [
        { name: 'Car Loan', type: 'loan', transfer_category_key: 'Debt:Car Payment' },
      ],
      transactions: [
        {
          row_number: 1,
          account: 'Checking',
          date: '2026-01-02',
          payee: 'Grocer',
          category_group: 'Food',
          category: 'Groceries',
          memo: '',
          amount_minor: -4500,
          is_transfer: false,
          is_starting_balance: false,
          is_inflow: false,
        },
        {
          row_number: 2,
          account: 'Checking',
          date: '2026-01-03',
          payee: 'Transfer : Car Loan',
          category_group: 'Debt',
          category: 'Car Payment',
          memo: '',
          amount_minor: -10000,
          is_transfer: true,
          is_starting_balance: false,
          is_inflow: false,
          transfer_to_account: 'Car Loan',
        },
      ],
      starting_balances: [],
      transfer_transactions: [
        {
          row_number: 2,
          account: 'Checking',
          date: '2026-01-03',
          payee: 'Transfer : Car Loan',
          category_group: 'Debt',
          category: 'Car Payment',
          memo: '',
          amount_minor: -10000,
          is_transfer: true,
          is_starting_balance: false,
          is_inflow: false,
          transfer_to_account: 'Car Loan',
        },
        {
          row_number: 3,
          account: 'Car Loan',
          date: '2026-01-03',
          payee: 'Transfer : Checking',
          category_group: 'Debt',
          category: 'Car Payment',
          memo: '',
          amount_minor: 10000,
          is_transfer: true,
          is_starting_balance: false,
          is_inflow: false,
          transfer_to_account: 'Checking',
        },
      ],
      budgets: [
        {
          category_group: 'Debt',
          category: 'Car Payment',
          year: 2026,
          month: 1,
          budgeted_minor: 10000,
        },
      ],
    })

    expect(result).toEqual({
      success: true,
      ledger_id: 'ledger-1',
      stats: {
        accounts_created: 1,
        category_groups_created: 1,
        categories_created: 1,
        transactions_created: 3,
        budgets_created: 2,
      },
      errors: [],
      affected_months: [],
    })
  })
})
