import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import { act, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { renderWithQuery } from '@/test/renderWithProviders'
import { mockInvoke, resetMockInvoke } from '@/test/mockInvoke'
import { useAppStore } from '@/stores/appStore'
import { BootstrapGate } from '../BootstrapGate'

const { navigateMock, routeState } = vi.hoisted(() => ({
  navigateMock: vi.fn(),
  routeState: { pathname: '/budget' },
}))

vi.mock('@tanstack/react-router', async () => {
  const actual = await vi.importActual<typeof import('@tanstack/react-router')>('@tanstack/react-router')
  return {
    ...actual,
    useNavigate: () => navigateMock,
    useRouterState: ({ select }: { select: (state: { location: { pathname: string } }) => unknown }) =>
      select({ location: { pathname: routeState.pathname } }),
  }
})

vi.mock('@/components/layout/Layout', () => ({
  Layout: ({ children }: { children: ReactNode }) => <div data-testid="layout">{children}</div>,
}))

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
}

describe('BootstrapGate', () => {
  beforeEach(() => {
    resetMockInvoke()
    navigateMock.mockReset()
    routeState.pathname = '/budget'
    useAppStore.setState({ activeLedgerId: null })
  })

  it('redirects ledger-bound screens to /budgets when no ledgers exist', async () => {
    mockInvoke('ledger_list', () => [])

    renderWithQuery(
      <BootstrapGate>
        <div>Ledger screen</div>
      </BootstrapGate>,
    )

    await waitFor(() => {
      expect(navigateMock).toHaveBeenCalledWith({ to: '/budgets' })
    })
    expect(screen.queryByText('Ledger screen')).not.toBeInTheDocument()
  })

  it('redirects to /budgets when the active ledger is stale', async () => {
    mockInvoke('ledger_list', () => [ledger])
    useAppStore.setState({ activeLedgerId: 'missing-ledger' })

    renderWithQuery(
      <BootstrapGate>
        <div>Ledger screen</div>
      </BootstrapGate>,
    )

    await waitFor(() => {
      expect(navigateMock).toHaveBeenCalledWith({ to: '/budgets' })
    })
    expect(useAppStore.getState().activeLedgerId).toBe('missing-ledger')
    expect(screen.queryByText('Ledger screen')).not.toBeInTheDocument()
  })

  it('renders ledger-bound content when the active ledger is valid', async () => {
    mockInvoke('ledger_list', () => [ledger])
    useAppStore.setState({ activeLedgerId: 'ledger-1' })

    renderWithQuery(
      <BootstrapGate>
        <div>Ledger screen</div>
      </BootstrapGate>,
    )

    expect(await screen.findByText('Ledger screen')).toBeInTheDocument()
    expect(navigateMock).not.toHaveBeenCalled()
  })

  it('bypasses the normal shell for a pending YNAB wizard', async () => {
    routeState.pathname = '/import/ynab'
    mockInvoke('ledger_list', () => [{ ...ledger, setup_status: 'ynab_import_pending' }])
    useAppStore.setState({ activeLedgerId: 'ledger-1' })

    renderWithQuery(<BootstrapGate><div>YNAB wizard</div></BootstrapGate>)

    expect(await screen.findByText('YNAB wizard')).toBeInTheDocument()
    expect(screen.queryByTestId('layout')).not.toBeInTheDocument()
  })

  it('shows recovery instead of normal content on other pending routes', async () => {
    const user = userEvent.setup()
    mockInvoke('ledger_list', () => [{ ...ledger, setup_status: 'ynab_import_pending' }])
    useAppStore.setState({ activeLedgerId: 'ledger-1' })

    renderWithQuery(<BootstrapGate><div>Budget content</div></BootstrapGate>)

    expect(await screen.findByText('Setup incomplete')).toBeInTheDocument()
    expect(screen.getByText(/finish setting up “Household”/)).toBeInTheDocument()
    expect(screen.queryByText('Budget content')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Return to budgets' }))
    expect(navigateMock).toHaveBeenCalledWith({ to: '/budgets' })
  })

  it('keeps the mounted pending wizard visible after the ledger becomes ready', async () => {
    routeState.pathname = '/import/ynab'
    mockInvoke('ledger_list', () => [{ ...ledger, setup_status: 'ynab_import_pending' }])
    useAppStore.setState({ activeLedgerId: 'ledger-1' })

    const { queryClient } = renderWithQuery(
      <BootstrapGate><div>Import Complete!</div></BootstrapGate>,
    )
    expect(await screen.findByText('Import Complete!')).toBeInTheDocument()

    await act(async () => {
      queryClient.setQueryData(['ledgers'], [{ ...ledger, setup_status: 'ready' }])
    })

    expect(screen.getByText('Import Complete!')).toBeInTheDocument()
    expect(navigateMock).not.toHaveBeenCalledWith({ to: '/budget', replace: true })
  })

  it('redirects a newly mounted ready ledger away from YNAB import', async () => {
    routeState.pathname = '/import/ynab'
    mockInvoke('ledger_list', () => [ledger])
    useAppStore.setState({ activeLedgerId: 'ledger-1' })

    renderWithQuery(<BootstrapGate><div>Fresh wizard</div></BootstrapGate>)

    await waitFor(() => {
      expect(navigateMock).toHaveBeenCalledWith({ to: '/budget', replace: true })
    })
    expect(screen.queryByText('Fresh wizard')).not.toBeInTheDocument()
  })
})
