import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { renderWithQuery } from '@/test/renderWithProviders'
import { mockInvoke } from '@/test/mockInvoke'
import { useAppStore } from '@/stores/appStore'
import { SimpleCsvImportModal } from '../SimpleCsvImportModal'

const LEDGER_ID = 'led-1'

const LEDGER = {
  id: LEDGER_ID,
  name: 'Main',
  description: null,
  currency: 'USD',
  date_format: 'MDY',
  number_format: 'comma_dot',
  setup_status: 'ready',
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
}

const ACCOUNT = {
  id: 'acc-1',
  name: 'Checking',
  account_type: 'cash',
  is_closed: false,
}

beforeEach(() => {
  useAppStore.setState({
    activeLedgerId: LEDGER_ID,
    currentMonth: 4,
    currentYear: 2026,
    preferences: {
      budgetMonthView: 1,
      sidebarCollapsed: false,
    },
  })

  mockInvoke('ledger_get', () => LEDGER)
})

describe('SimpleCsvImportModal', () => {
  it('previews a CSV file path and executes the desktop import command', async () => {
    const executeCalls: Array<{
      ledgerId: string
      accountId: string
      filePath: string
      dateFormat?: string
    }> = []

    mockInvoke('import_csv_preview', () => ({
      transactions: [
        {
          date: '2026-04-01',
          payee: 'Trader Joe',
          memo: 'Weekly groceries',
          amount_minor: -4250,
        },
      ],
      total_count: 1,
      column_mapping: {
        date: 0,
        payee: 1,
        amount: 2,
        inflow: null,
        outflow: null,
        memo: 3,
        valid: true,
      },
      corrections: {
        invalid_dates: 0,
        invalid_amounts: 0,
        empty_payees: 0,
        empty_rows: 0,
      },
    }))

    mockInvoke('import_csv_execute', (args) => {
      executeCalls.push(args as {
        ledgerId: string
        accountId: string
        filePath: string
        dateFormat?: string
      })

      return {
        imported_count: 1,
        skipped_count: 0,
        corrected_count: 0,
        corrections: {
          invalid_dates: 0,
          invalid_amounts: 0,
          empty_payees: 0,
          empty_rows: 0,
        },
        import_id: 'import-1',
        affected_months: [],
        correction_summary: [],
      }
    })

    const user = userEvent.setup()
    const onClose = vi.fn()

    renderWithQuery(
      <SimpleCsvImportModal
        isOpen={true}
        onClose={onClose}
        accountId={ACCOUNT.id}
        accountName={ACCOUNT.name}
        filePath="/tmp/import.csv"
        fileName="import.csv"
        accounts={[ACCOUNT]}
      />,
    )

    expect(await screen.findByText(/transactions will be imported from/i)).toBeInTheDocument()
    expect(screen.getByText('Trader Joe')).toBeInTheDocument()
    expect(screen.getByText('Weekly groceries')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Import Transactions' }))

    await waitFor(() => {
      expect(executeCalls).toEqual([
        {
          ledgerId: LEDGER_ID,
          accountId: ACCOUNT.id,
          filePath: '/tmp/import.csv',
          dateFormat: 'MDY',
        },
      ])
    })

    await waitFor(() => {
      expect(onClose).toHaveBeenCalled()
    })
  })
})
