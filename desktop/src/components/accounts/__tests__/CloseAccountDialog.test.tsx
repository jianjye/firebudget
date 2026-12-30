import { describe, it, expect, beforeEach, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { renderWithQuery } from '@/test/renderWithProviders'
import { mockInvoke } from '@/test/mockInvoke'
import { useAppStore } from '@/stores/appStore'
import { CloseAccountDialog } from '../CloseAccountDialog'
import type { Account } from '@/types'

const LEDGER_ID = 'led-1'

const account: Account = {
  id: 'acc-1',
  ledger_id: LEDGER_ID,
  name: 'Checking',
  account_type: 'cash',
  closed_at: null,
  transfer_category_id: null,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  current_balance_minor: 500050,
}

beforeEach(() => {
  useAppStore.setState({ activeLedgerId: LEDGER_ID })
  mockInvoke('account_list', () => [])
  mockInvoke('account_balance_details', () => ({ balance_minor: 0 }))
})

describe('CloseAccountDialog', () => {
  it('calls account_close on confirmation', async () => {
    const calls: { id: string }[] = []
    mockInvoke('account_close', (args) => {
      calls.push(args as { id: string })
      return { ...account, closed_at: '2026-04-17T00:00:00Z' }
    })

    const user = userEvent.setup()
    const onClose = vi.fn()

    renderWithQuery(
      <CloseAccountDialog
        open={true}
        onClose={onClose}
        account={account}
        currency="USD"
      />,
    )

    await user.click(screen.getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(calls.length).toBe(1))
    expect(calls[0]).toEqual({ id: 'acc-1' })
    await waitFor(() => expect(onClose).toHaveBeenCalled())
  })

  it('calls account_reopen when the account is already closed', async () => {
    const calls: { id: string }[] = []
    mockInvoke('account_reopen', (args) => {
      calls.push(args as { id: string })
      return { ...account, closed_at: null }
    })

    const closedAccount: Account = { ...account, closed_at: '2026-04-10T00:00:00Z' }
    const user = userEvent.setup()
    const onClose = vi.fn()

    renderWithQuery(
      <CloseAccountDialog
        open={true}
        onClose={onClose}
        account={closedAccount}
        currency="USD"
      />,
    )

    await user.click(screen.getByRole('button', { name: 'Reopen' }))
    await waitFor(() => expect(calls.length).toBe(1))
    expect(calls[0]).toEqual({ id: 'acc-1' })
    await waitFor(() => expect(onClose).toHaveBeenCalled())
  })
})
