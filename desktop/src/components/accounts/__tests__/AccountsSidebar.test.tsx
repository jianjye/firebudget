import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { renderWithQuery } from '@/test/renderWithProviders'
import { AccountsSidebar } from '../AccountsSidebar'
import type { Account } from '@/types'

const router = vi.hoisted(() => ({
  navigate: vi.fn(),
  location: { pathname: '/accounts/account-1' },
}))

let accountsResult: {
  accounts: Account[]
  openAccounts: Account[]
  closedAccounts: Account[]
  isLoading: boolean
}

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => router.navigate,
  useRouterState: () => ({ location: router.location }),
}))

vi.mock('@/hooks/useAccounts', () => ({
  useAccounts: () => accountsResult,
}))

vi.mock('@/hooks/useLedgerContext', () => ({
  useLedgerContext: () => 'ledger-1',
}))

vi.mock('@/hooks/useLedgerFormat', () => ({
  useLedgerFormat: () => ({ currency: 'USD', numberFormat: 'comma_dot' }),
}))

vi.mock('@/components/accounts/AccountFormModal', () => ({
  AccountFormModal: () => null,
}))

vi.mock('@/components/accounts/CloseAccountDialog', () => ({
  CloseAccountDialog: () => null,
}))

vi.mock('@/components/accounts/DeleteAccountDialog', () => ({
  DeleteAccountDialog: ({
    account,
    open,
    onDeleted,
  }: {
    account: Account | null
    open: boolean
    onDeleted?: (account: Account) => void
  }) => open && account ? (
    <button type="button" onClick={() => onDeleted?.(account)}>
      Complete deletion of {account.name}
    </button>
  ) : null,
}))

const OPEN_ACCOUNT: Account = {
  id: 'account-1',
  ledger_id: 'ledger-1',
  name: 'Checking',
  account_type: 'cash',
  closed_at: null,
  transfer_category_id: null,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  current_balance: 100,
}

const CLOSED_ACCOUNT: Account = {
  ...OPEN_ACCOUNT,
  id: 'account-2',
  name: 'Old savings',
  closed_at: '2026-02-01T00:00:00Z',
}

function setAccounts(openAccounts: Account[], closedAccounts: Account[] = []) {
  accountsResult = {
    accounts: [...openAccounts, ...closedAccounts],
    openAccounts,
    closedAccounts,
    isLoading: false,
  }
}

async function openDeleteMenu(user: ReturnType<typeof userEvent.setup>, accountName: string) {
  await user.click(screen.getByRole('button', { name: `Account menu: ${accountName}` }))
  await user.click(await screen.findByRole('menuitem', { name: 'Delete permanently' }))
}

beforeEach(() => {
  router.navigate.mockReset()
  router.location.pathname = '/accounts/account-1'
  localStorage.clear()
  setAccounts([OPEN_ACCOUNT])
})

describe('AccountsSidebar account deletion', () => {
  it('offers permanent deletion for open and closed accounts', async () => {
    setAccounts([OPEN_ACCOUNT], [CLOSED_ACCOUNT])
    const user = userEvent.setup()
    renderWithQuery(<AccountsSidebar />)

    await openDeleteMenu(user, OPEN_ACCOUNT.name)
    expect(screen.getByRole('button', { name: 'Complete deletion of Checking' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Complete deletion of Checking' }))
    await openDeleteMenu(user, CLOSED_ACCOUNT.name)
    expect(screen.getByRole('button', { name: 'Complete deletion of Old savings' })).toBeInTheDocument()
  })

  it('navigates to All Accounts only when the deleted account route is active', async () => {
    const user = userEvent.setup()
    renderWithQuery(<AccountsSidebar />)

    await openDeleteMenu(user, OPEN_ACCOUNT.name)
    await user.click(screen.getByRole('button', { name: 'Complete deletion of Checking' }))

    expect(router.navigate).toHaveBeenCalledWith({ to: '/accounts/all' })
  })

  it('does not navigate away when a different account is open', async () => {
    router.location.pathname = '/accounts/account-2'
    setAccounts([OPEN_ACCOUNT, CLOSED_ACCOUNT])
    const user = userEvent.setup()
    renderWithQuery(<AccountsSidebar />)

    await openDeleteMenu(user, OPEN_ACCOUNT.name)
    await user.click(screen.getByRole('button', { name: 'Complete deletion of Checking' }))

    expect(router.navigate).not.toHaveBeenCalled()
  })
})
