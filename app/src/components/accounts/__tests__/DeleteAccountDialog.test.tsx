import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { renderWithQuery } from '@/test/renderWithProviders'
import { mockInvoke } from '@/test/mockInvoke'
import { useAppStore } from '@/stores/appStore'
import { DeleteAccountDialog } from '../DeleteAccountDialog'
import type { Account } from '@/types'

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
  },
}))

const LEDGER_ID = 'ledger-1'

const ACCOUNT: Account = {
  id: 'account-1',
  ledger_id: LEDGER_ID,
  name: 'Checking',
  account_type: 'cash',
  closed_at: null,
  transfer_category_id: null,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
}

const DELETION_INFO = {
  transaction_count: 0,
  paired_transaction_count: 0,
  recurring_rule_count: 0,
}

beforeEach(() => {
  vi.clearAllMocks()
  useAppStore.setState({ activeLedgerId: LEDGER_ID })
})

describe('DeleteAccountDialog', () => {
  it('renders all three current-impact counts, including zero', async () => {
    mockInvoke('account_deletion_info', () => DELETION_INFO)

    renderWithQuery(
      <DeleteAccountDialog account={ACCOUNT} open={true} onClose={vi.fn()} />,
    )

    expect(await screen.findByText('Transactions in this account')).toBeInTheDocument()
    expect(screen.getByText('Matching transfer transactions in other accounts')).toBeInTheDocument()
    expect(screen.getByText('Recurring schedules')).toBeInTheDocument()
    expect(screen.getAllByText('0')).toHaveLength(3)
    expect(screen.getByText(/Matching transfer transactions in other accounts and recurring schedules using this account will also be deleted/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Delete account' })).toBeEnabled()
  })

  it('disables deletion when preview loading or failing, and retries the preview', async () => {
    let previewAttempts = 0
    mockInvoke('account_deletion_info', () => {
      previewAttempts += 1
      if (previewAttempts === 1) throw new Error('Preview is temporarily unavailable.')
      return DELETION_INFO
    })

    const user = userEvent.setup()
    renderWithQuery(
      <DeleteAccountDialog account={ACCOUNT} open={true} onClose={vi.fn()} />,
    )

    expect(screen.getByRole('button', { name: 'Delete account' })).toBeDisabled()
    expect(await screen.findByRole('alert')).toHaveTextContent('Preview is temporarily unavailable.')
    expect(screen.getByRole('button', { name: 'Delete account' })).toBeDisabled()

    await user.click(screen.getByRole('button', { name: 'Retry' }))

    await waitFor(() => expect(previewAttempts).toBe(2))
    expect(await screen.findByText('Transactions in this account')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Delete account' })).toBeEnabled()
  })

  it('prevents duplicate submissions while deleting, then closes and reports success', async () => {
    mockInvoke('account_deletion_info', () => DELETION_INFO)
    const deleteCalls: Record<string, unknown>[] = []
    let completeDelete: (() => void) | undefined
    mockInvoke('account_delete', (args) => {
      deleteCalls.push(args)
      return new Promise<void>((resolve) => {
        completeDelete = resolve
      })
    })

    const onClose = vi.fn()
    const onDeleted = vi.fn()
    const user = userEvent.setup()
    renderWithQuery(
      <DeleteAccountDialog
        account={ACCOUNT}
        open={true}
        onClose={onClose}
        onDeleted={onDeleted}
      />,
    )

    await screen.findByText('Transactions in this account')
    const deleteButton = screen.getByRole('button', { name: 'Delete account' })
    await user.click(deleteButton)

    expect(await screen.findByRole('button', { name: 'Deleting...' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Deleting...' }))
    expect(deleteCalls).toEqual([{ id: ACCOUNT.id }])

    completeDelete?.()

    await waitFor(() => {
      expect(onClose).toHaveBeenCalledTimes(1)
      expect(onDeleted).toHaveBeenCalledWith(ACCOUNT)
      expect(toast.success).toHaveBeenCalledWith('"Checking" was permanently deleted.')
    })
  })

  it('keeps the dialog open and shows the backend reason when deletion fails', async () => {
    mockInvoke('account_deletion_info', () => ({
      transaction_count: 2,
      paired_transaction_count: 1,
      recurring_rule_count: 3,
    }))
    const deleteCalls: Record<string, unknown>[] = []
    mockInvoke('account_delete', (args) => {
      deleteCalls.push(args)
      throw new Error('The balance recalculation could not be completed.')
    })

    const onClose = vi.fn()
    const user = userEvent.setup()
    renderWithQuery(
      <DeleteAccountDialog account={ACCOUNT} open={true} onClose={onClose} />,
    )

    await screen.findByText('Transactions in this account')
    await user.click(screen.getByRole('button', { name: 'Delete account' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('The balance recalculation could not be completed.')
    expect(screen.getByRole('heading', { name: 'Permanently delete "Checking"?' })).toBeInTheDocument()
    expect(screen.getByText('2')).toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'Delete account' }))
    await waitFor(() => expect(deleteCalls).toHaveLength(2))
  })
})
