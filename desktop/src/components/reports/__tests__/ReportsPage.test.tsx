import { beforeEach, describe, expect, it } from 'vitest'
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { renderWithQuery } from '@/test/renderWithProviders'
import { mockInvoke } from '@/test/mockInvoke'
import { useAppStore } from '@/stores/appStore'
import { ReportsPage } from '../ReportsPage'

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

  mockInvoke('ledger_list', () => [LEDGER])
  mockInvoke('ledger_get', () => LEDGER)
  mockInvoke('category_group_list', () => [])
  mockInvoke('category_list', () => [])
  mockInvoke('account_list', () => [])
  mockInvoke('transaction_list', () => ({
    transactions: [],
    pagination: {
      current_page: 1,
      per_page: 1,
      total_count: 0,
      total_pages: 1,
    },
  }))
})

describe('ReportsPage', () => {
  it('renders the reports shell with the frontend tabs', async () => {
    renderWithQuery(<ReportsPage />)

    expect(await screen.findByRole('heading', { name: 'Reports' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Cash Flow' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Net Worth' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Account History' })).toBeInTheDocument()
    expect(await screen.findByText('No cash flow data available')).toBeInTheDocument()
  })

  it('switches tabs and shows the account history empty state', async () => {
    const user = userEvent.setup()
    renderWithQuery(<ReportsPage />)

    await screen.findByRole('heading', { name: 'Reports' })
    await user.click(screen.getByRole('button', { name: 'Account History' }))

    expect(await screen.findByText('No accounts available')).toBeInTheDocument()
  })
})
