import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { renderWithQuery } from '@/test/renderWithProviders'
import { mockInvoke, resetMockInvoke } from '@/test/mockInvoke'
import { useAppStore } from '@/stores/appStore'
import type { Ledger } from '@/types'
import { NewLedgerDialog } from '../NewLedgerDialog'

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

vi.mock('@/hooks/useCurrencies', () => ({
  useCurrencies: () => ({
    currencies: [
      { code: 'USD', name: 'US Dollar', symbol: '$', minor_unit: 2 },
    ],
  }),
}))

const createdLedger: Ledger = {
  id: 'ledger-template',
  name: 'Household 2026',
  currency: 'USD',
  currency_name: 'US Dollar',
  currency_symbol: '$',
  currency_minor_unit: 2,
  demo: false,
  date_format: 'MDY',
  number_format: 'comma_dot',
  setup_status: 'ready',
  created_at: '2026-08-06T00:00:00Z',
  updated_at: '2026-08-06T00:00:00Z',
}

describe('NewLedgerDialog', () => {
  beforeEach(() => {
    resetMockInvoke()
    navigateMock.mockReset()
    useAppStore.setState({ activeLedgerId: null })
    mockInvoke('ledger_list', () => [])
  })

  it('creates the template budget, activates it, and navigates to its budget view', async () => {
    const user = userEvent.setup()
    const onOpenChange = vi.fn()
    let createArgs: Record<string, unknown> | undefined

    mockInvoke('ledger_create', (args) => {
      createArgs = args
      return createdLedger
    })

    renderWithQuery(<NewLedgerDialog open onOpenChange={onOpenChange} />)

    await user.type(screen.getByLabelText('Budget Name'), '  Household 2026  ')
    await user.click(screen.getByRole('button', { name: 'Continue' }))

    expect(screen.getByText('Start with common categories you can rename or delete.')).toBeInTheDocument()
    expect(screen.getByText("Create this budget from your YNAB export. FireBudget won't add starter categories.")).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /Start with a template/ }))

    await waitFor(() => {
      expect(createArgs).toEqual({
        input: {
          name: 'Household 2026',
          currency: 'USD',
          date_format: 'MDY',
          number_format: 'comma_dot',
        },
        setupMethod: 'template',
      })
    })
    expect(useAppStore.getState().activeLedgerId).toBe('ledger-template')
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(navigateMock).toHaveBeenCalledWith({ to: '/budget' })
  })
})
