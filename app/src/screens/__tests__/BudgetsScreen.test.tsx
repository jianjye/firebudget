import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { renderWithQuery } from '@/test/renderWithProviders'
import { mockInvoke, resetMockInvoke } from '@/test/mockInvoke'
import { useAppStore } from '@/stores/appStore'
import { BudgetsScreen } from '../BudgetsScreen'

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

const ledgers = [
  {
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
  },
  {
    id: 'ledger-2',
    name: 'Sample Budget',
    description: null,
    currency: 'USD',
    currency_name: 'US Dollar',
    currency_symbol: '$',
    currency_minor_unit: 2,
    demo: true,
    date_format: 'MDY',
    number_format: 'comma_dot',
    setup_status: 'ready',
    created_at: '2026-01-02T00:00:00Z',
    updated_at: '2026-01-02T00:00:00Z',
  },
]

const thirdLedger = {
  ...ledgers[0],
  id: 'ledger-3',
  name: 'Travel',
  created_at: '2026-01-03T00:00:00Z',
  updated_at: '2026-01-03T00:00:00Z',
}

function setupCurrencyList() {
  mockInvoke('currency_list', () => [
    {
      code: 'USD',
      name: 'US Dollar',
      symbol: '$',
      minor_unit: 2,
    },
  ])
}

function setupAppInfo() {
  mockInvoke('app_get_info', () => ({
    version: '0.1.0',
    environment: 'dev',
    identifier: 'org.firebudget.app.dev',
    data_dir: '/tmp/firebudget',
    db_path: '/tmp/firebudget/firebudget.db',
  }))
}

function setupAppUpdate(
  status = 'up_to_date',
  downloadUrl: string | null = status === 'update_available'
    ? 'https://firebudget.org/releases/0.2.0/FireBudget_0.2.0_aarch64.dmg'
    : null,
) {
  mockInvoke('app_check_for_updates', () => ({
    status,
    current_version: '0.1.0',
    latest_version: status === 'update_available' ? '0.2.0' : '0.1.0',
    released_at: status === 'update_available' ? '2026-05-01T00:00:00Z' : null,
    severity: status === 'update_available' ? 'optional' : null,
    title: status === 'update_available' ? 'FireBudget 0.2.0' : null,
    summary: status === 'update_available' ? 'A focused desktop update is ready.' : null,
    changelog_url: null,
    download_url: downloadUrl,
    message: status === 'error' ? 'Failed to check for updates' : null,
  }))
}

function setupLedgerStats() {
  mockInvoke('ledger_stats_list', () => [
    {
      ledger_id: 'ledger-1',
      account_count: 3,
      transaction_count: 12,
      category_count: 8,
      last_transaction_date: '2026-04-20',
    },
    {
      ledger_id: 'ledger-2',
      account_count: 8,
      transaction_count: 72,
      category_count: 24,
      last_transaction_date: '2026-04-22',
    },
  ])
}

describe('BudgetsScreen', () => {
  beforeEach(() => {
    resetMockInvoke()
    navigateMock.mockReset()
    useAppStore.setState({ activeLedgerId: null, ledgerLastUsedAt: {} })
    setupAppInfo()
    setupAppUpdate()
    setupCurrencyList()
    setupLedgerStats()
  })

  it('opens a selected budget and stores it as active', async () => {
    const user = userEvent.setup()
    mockInvoke('ledger_list', () => ledgers)

    renderWithQuery(<BudgetsScreen />)

    const openButtons = await screen.findAllByRole('button', { name: /^open$/i })
    await user.click(openButtons[0])

    expect(useAppStore.getState().activeLedgerId).toBe('ledger-1')
    expect(navigateMock).toHaveBeenCalledWith({ to: '/budget' })
  })

  it('shows the last active budget first and keeps samples distinct', async () => {
    mockInvoke('ledger_list', () => ledgers)
    useAppStore.setState({ activeLedgerId: 'ledger-2' })

    renderWithQuery(<BudgetsScreen />)

    const cards = await screen.findAllByText('Sample Budget')
    const householdTitle = screen.getByText('Household')
    expect(cards[0].compareDocumentPosition(householdTitle) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.getByText('Last Opened')).toBeInTheDocument()
    expect(screen.getByText('Sample')).toBeInTheDocument()
    expect(await screen.findByText('8 accounts')).toBeInTheDocument()
    expect(await screen.findByText('72 transactions')).toBeInTheDocument()
    expect(await screen.findByText('24 categories')).toBeInTheDocument()

    expect(screen.getByText('Household')).toBeInTheDocument()
    expect(screen.getByText('Up to date')).toBeInTheDocument()
    expect(screen.queryByText("What's New")).not.toBeInTheDocument()
  })

  it('sorts other budgets by most recently used', async () => {
    mockInvoke('ledger_list', () => [...ledgers, thirdLedger])
    useAppStore.setState({
      activeLedgerId: 'ledger-1',
      ledgerLastUsedAt: {
        'ledger-1': 300,
        'ledger-2': 100,
        'ledger-3': 200,
      },
    })

    renderWithQuery(<BudgetsScreen />)

    const travelTitle = await screen.findByText('Travel')
    const sampleTitle = screen.getByText('Sample Budget')
    expect(
      travelTitle.compareDocumentPosition(sampleTitle)
      & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
  })

  it('creates a normal budget through the new budget dialog and opens it', async () => {
    const user = userEvent.setup()
    const createCalls: Array<{ name: string; currency?: string; setupMethod?: string }> = []

    mockInvoke('ledger_list', () => [])
    mockInvoke('ledger_create', ({ input, setupMethod }) => {
      const createInput = input as { name: string; currency?: string }
      createCalls.push({ ...createInput, setupMethod: setupMethod as string })
      return {
        ...ledgers[0],
        id: 'ledger-created',
        name: createInput.name,
        currency: createInput.currency ?? 'USD',
      }
    })

    renderWithQuery(<BudgetsScreen />)

    await user.click(await screen.findByRole('button', { name: /create budget/i }))
    const nameInput = await screen.findByLabelText(/budget name/i)
    await user.clear(nameInput)
    await user.type(nameInput, 'New Household')
    await user.click(screen.getByRole('button', { name: /continue/i }))
    await user.click(await screen.findByRole('button', { name: /start with a template/i }))

    await waitFor(() => expect(createCalls).toHaveLength(1))
    expect(createCalls[0]).toMatchObject({ name: 'New Household', currency: 'USD', setupMethod: 'template' })
    expect(useAppStore.getState().activeLedgerId).toBe('ledger-created')
    expect(navigateMock).toHaveBeenCalledWith({ to: '/budget' })
  })

  it('creates a pending YNAB budget with the reviewed setup choice and opens its wizard', async () => {
    const user = userEvent.setup()
    const createCalls: Array<{ input: { name: string; currency?: string }; setupMethod?: string }> = []

    mockInvoke('ledger_list', () => [])
    mockInvoke('ledger_create', ({ input, setupMethod }) => {
      const createInput = input as { name: string; currency?: string }
      createCalls.push({ input: createInput, setupMethod: setupMethod as string })
      return {
        ...ledgers[0],
        id: 'ledger-ynab',
        name: createInput.name,
        setup_status: 'ynab_import_pending',
      }
    })

    renderWithQuery(<BudgetsScreen />)

    await user.click(await screen.findByRole('button', { name: /create budget/i }))
    const nameInput = await screen.findByLabelText(/budget name/i)
    await user.clear(nameInput)
    await user.type(nameInput, 'YNAB Migration')
    await user.click(screen.getByRole('button', { name: /continue/i }))

    expect(screen.getByRole('button', { name: /start with a template/i })).toHaveTextContent(
      'Start with common categories you can rename or delete.',
    )
    const ynabChoice = screen.getByRole('button', { name: /import from ynab/i })
    expect(ynabChoice).toHaveTextContent(
      "Create this budget from your YNAB export. FireBudget won't add starter categories.",
    )
    await user.click(ynabChoice)

    await waitFor(() => expect(createCalls).toHaveLength(1))
    expect(createCalls[0]).toMatchObject({
      input: { name: 'YNAB Migration', currency: 'USD' },
      setupMethod: 'ynab',
    })
    expect(useAppStore.getState().activeLedgerId).toBe('ledger-ynab')
    expect(navigateMock).toHaveBeenCalledWith({ to: '/import/ynab' })
  })

  it('creates a sample budget and opens it', async () => {
    const user = userEvent.setup()
    mockInvoke('ledger_list', () => [])
    mockInvoke('ledger_create_sample', ({ input }) => ({
      ...ledgers[1],
      id: 'ledger-sample-new',
      name: (input as { name: string }).name,
    }))

    renderWithQuery(<BudgetsScreen />)

    await user.click(await screen.findByRole('button', { name: /create sample/i }))

    await waitFor(() => {
      expect(useAppStore.getState().activeLedgerId).toBe('ledger-sample-new')
      expect(navigateMock).toHaveBeenCalledWith({ to: '/budget' })
    })
  })

  it('links to app settings from the budgets screen', async () => {
    const user = userEvent.setup()
    mockInvoke('ledger_list', () => ledgers)

    renderWithQuery(<BudgetsScreen />)

    await user.click(await screen.findByRole('button', { name: /app settings/i }))

    expect(navigateMock).toHaveBeenCalledWith({ to: '/settings' })
  })

  it('opens budget settings from the card menu', async () => {
    const user = userEvent.setup()
    mockInvoke('ledger_list', () => ledgers)

    renderWithQuery(<BudgetsScreen />)

    await user.click(await screen.findAllByRole('button', { name: /open menu/i }).then((buttons) => buttons[0]))
    await user.click(await screen.findByRole('menuitem', { name: /settings/i }))

    expect(useAppStore.getState().activeLedgerId).toBe('ledger-1')
    expect(navigateMock).toHaveBeenCalledWith({ to: '/budget/settings' })
  })

  it('requires exact name confirmation before deleting a budget', async () => {
    const user = userEvent.setup()
    const deleteCalls: string[] = []

    mockInvoke('ledger_list', () => ledgers)
    mockInvoke('ledger_delete', ({ id }) => {
      deleteCalls.push(id as string)
      return null
    })

    renderWithQuery(<BudgetsScreen />)

    await user.click(await screen.findAllByRole('button', { name: /open menu/i }).then((buttons) => buttons[0]))
    await user.click(await screen.findByRole('menuitem', { name: /delete budget/i }))

    const deleteButton = await screen.findByRole('button', { name: /^delete$/i })
    expect(deleteButton).toBeDisabled()

    await user.type(screen.getByLabelText(/type/i), 'House')
    expect(deleteButton).toBeDisabled()

    await user.clear(screen.getByLabelText(/type/i))
    await user.type(screen.getByLabelText(/type/i), 'Household')
    expect(deleteButton).toBeEnabled()

    await user.click(deleteButton)

    await waitFor(() => expect(deleteCalls).toEqual(['ledger-1']))
  })

  it('clears the active budget after deleting it and does not auto-open another budget', async () => {
    const user = userEvent.setup()
    mockInvoke('ledger_list', () => ledgers)
    mockInvoke('ledger_delete', () => null)
    useAppStore.setState({ activeLedgerId: 'ledger-1' })

    renderWithQuery(<BudgetsScreen />)

    await screen.findByText('Household')
    const menuButtons = await screen.findAllByRole('button', { name: /open menu/i })
    await user.click(menuButtons[0])
    await user.click(await screen.findByRole('menuitem', { name: /delete budget/i }))
    await user.type(await screen.findByLabelText(/type/i), 'Household')
    await user.click(screen.getByRole('button', { name: /^delete$/i }))

    await waitFor(() => expect(useAppStore.getState().activeLedgerId).toBeNull())
    expect(navigateMock).not.toHaveBeenCalledWith({ to: '/budget' })
  })

  it('shows an update notice when a newer desktop version is available', async () => {
    const user = userEvent.setup()
    const openedUrls: string[] = []
    setupAppUpdate('update_available')
    mockInvoke('ledger_list', () => ledgers)
    mockInvoke('plugin:opener|open_url', ({ url }) => {
      openedUrls.push(url as string)
      return null
    })

    renderWithQuery(<BudgetsScreen />)

    expect(await screen.findByText('Version 0.2.0 is available')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /download update/i }))
    expect(openedUrls).toEqual([
      'https://firebudget.org/releases/0.2.0/FireBudget_0.2.0_aarch64.dmg',
    ])
    expect(screen.queryByRole('button', { name: /release notes/i })).not.toBeInTheDocument()
  })

  it('falls back to the public download page when update metadata has no installer URL', async () => {
    const user = userEvent.setup()
    const openedUrls: string[] = []
    setupAppUpdate('update_available', null)
    mockInvoke('ledger_list', () => ledgers)
    mockInvoke('plugin:opener|open_url', ({ url }) => {
      openedUrls.push(url as string)
      return null
    })

    renderWithQuery(<BudgetsScreen />)

    await user.click(await screen.findByRole('button', { name: /download update/i }))
    expect(openedUrls).toEqual(['https://github.com/jianjye/firebudget/releases/latest'])
  })

  it('keeps budget actions enabled when update checking fails', async () => {
    setupAppUpdate('error')
    mockInvoke('ledger_list', () => ledgers)

    renderWithQuery(<BudgetsScreen />)

    expect(await screen.findByText("Couldn't check for updates")).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: /^open$/i })[0]).toBeEnabled()
    expect(screen.getByRole('button', { name: /create budget/i })).toBeEnabled()
    expect(screen.getByRole('button', { name: /create sample/i })).toBeEnabled()
  })
})
