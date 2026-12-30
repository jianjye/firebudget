import { beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClient } from '@tanstack/react-query'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { renderWithQuery } from '@/test/renderWithProviders'
import { mockInvoke } from '@/test/mockInvoke'
import { useAppStore } from '@/stores/appStore'
import { accountKeys, useDeleteAccount } from '../useAccounts'

const LEDGER_ID = 'ledger-1'
const ACCOUNT_ID = 'account-1'

function DeleteAccountButton() {
  const deleteAccount = useDeleteAccount()

  return (
    <button type="button" onClick={() => deleteAccount.mutate(ACCOUNT_ID)}>
      Delete account
    </button>
  )
}

beforeEach(() => {
  useAppStore.setState({ activeLedgerId: LEDGER_ID })
})

describe('useDeleteAccount', () => {
  it('removes deleted account queries and refreshes affected surfaces across ledgers', async () => {
    const calls: Record<string, unknown>[] = []
    mockInvoke('account_delete', (args) => {
      calls.push(args)
      return null
    })

    const user = userEvent.setup()
    const { queryClient } = renderWithQuery(<DeleteAccountButton />)
    const removeQueries = vi.spyOn(queryClient, 'removeQueries')
    const invalidateQueries = vi.spyOn(queryClient, 'invalidateQueries')

    await user.click(screen.getByRole('button', { name: 'Delete account' }))

    await waitFor(() => expect(calls).toEqual([{ id: ACCOUNT_ID }]))

    expect(removeQueries).toHaveBeenCalledWith({
      queryKey: accountKeys.detail(LEDGER_ID, ACCOUNT_ID),
    })
    expect(removeQueries).toHaveBeenCalledWith({
      queryKey: accountKeys.deletionInfo(LEDGER_ID, ACCOUNT_ID),
    })

    for (const queryKey of [
      ['accounts'],
      ['transactions'],
      ['budgets'],
      ['recurringTransactions'],
      ['accountDeletionInfo'],
      ['categoryDeletionInfo'],
      ['categoryGroupDeletionInfo'],
      ['ledgers', 'stats'],
    ]) {
      expect(invalidateQueries).toHaveBeenCalledWith({ queryKey })
    }
  })
})

describe('accountKeys', () => {
  it('nests account detail under the ledger account list so ledger writes refresh both', async () => {
    const queryClient = new QueryClient()
    queryClient.setQueryData(accountKeys.all(LEDGER_ID), [{ id: ACCOUNT_ID }])
    queryClient.setQueryData(accountKeys.detail(LEDGER_ID, ACCOUNT_ID), { id: ACCOUNT_ID })

    await queryClient.invalidateQueries({ queryKey: accountKeys.all(LEDGER_ID) })

    expect(queryClient.getQueryState(accountKeys.detail(LEDGER_ID, ACCOUNT_ID))?.isInvalidated).toBe(true)
  })
})
