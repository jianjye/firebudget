import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { renderWithQuery } from '@/test/renderWithProviders'
import { mockInvoke, resetMockInvoke } from '@/test/mockInvoke'
import { useAppStore } from '@/stores/appStore'
import { BudgetSettingsScreen } from '../BudgetSettingsScreen'

const { navigateMock } = vi.hoisted(() => ({
  navigateMock: vi.fn(),
}))

vi.mock('@tanstack/react-router', async () => {
  const actual = await vi.importActual<typeof import('@tanstack/react-router')>('@tanstack/react-router')
  return {
    ...actual,
    useNavigate: () => navigateMock,
  }
})

const ledger = {
  id: 'ledger-1',
  name: 'Household',
  description: null,
  currency: 'USD',
  currency_name: 'US Dollar',
  currency_symbol: '$',
  currency_minor_unit: 2,
  demo: false,
  date_format: 'MDY',
  number_format: 'comma_dot',
  setup_status: 'ready',
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
} as const

describe('BudgetSettingsScreen', () => {
  beforeEach(() => {
    resetMockInvoke()
    navigateMock.mockReset()
    useAppStore.setState({ activeLedgerId: 'ledger-1' })
    mockInvoke('ledger_list', () => [ledger])
    mockInvoke('currency_list', () => [
      {
        code: 'USD',
        name: 'US Dollar',
        symbol: '$',
        minor_unit: 2,
      },
    ])
  })

  it('saves budget preference changes', async () => {
    const user = userEvent.setup()
    const updateCalls: Array<{
      id: string
      input: {
        name?: string
        currency?: string
        date_format?: string
        number_format?: string
      }
    }> = []

    mockInvoke('ledger_update_preferences', ({ id, input }) => {
      const updateInput = input as {
        name?: string
        currency?: string
        date_format?: string
        number_format?: string
      }
      updateCalls.push({
        id: id as string,
        input: updateInput,
      })
      return {
        ...ledger,
        ...updateInput,
      }
    })

    renderWithQuery(<BudgetSettingsScreen />)

    expect(await screen.findByRole('heading', { name: /budget settings/i })).toBeInTheDocument()
    const nameInput = screen.getByLabelText(/budget name/i)
    await user.clear(nameInput)
    await user.type(nameInput, 'Renamed Household')
    await user.click(screen.getByRole('button', { name: /save changes/i }))

    await waitFor(() => expect(updateCalls).toHaveLength(1))
    expect(updateCalls[0]).toEqual({
      id: 'ledger-1',
      input: {
        name: 'Renamed Household',
        currency: 'USD',
        date_format: 'MDY',
        number_format: 'comma_dot',
      },
    })
  })

  it('exports budget data without offering in-place YNAB import', async () => {
    const user = userEvent.setup()
    const exportCalls: Array<{ ledgerId?: string }> = []

    mockInvoke('app_export_data', ({ ledgerId }) => {
      exportCalls.push({ ledgerId: ledgerId as string })
      return '/tmp/firebudget/exports/household.zip'
    })

    renderWithQuery(<BudgetSettingsScreen />)

    expect(await screen.findByRole('heading', { name: /budget settings/i })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /import from ynab/i })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /export budget data/i }))
    await waitFor(() => expect(exportCalls).toEqual([{ ledgerId: 'ledger-1' }]))
  })
})
