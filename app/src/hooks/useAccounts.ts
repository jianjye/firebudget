import { useEffect } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import * as api from '@/lib/desktopApi'
import { minorToAmount } from '@/lib/formatters'
import { useLedgerContext } from './useLedgerContext'
import { useLedgerFormat } from './useLedgerFormat'
import { useLedgerDataStore } from '@/stores/ledgerDataStore'
import type { CreateAccountInput } from '@/types'

export const accountKeys = {
  all: (ledgerId: string) => ['accounts', 'all', ledgerId] as const,
  // Nested under `all` so every ledger-wide account invalidation also refreshes
  // single-account views (e.g. the account hero's balance).
  detail: (ledgerId: string, id: string) => ['accounts', 'all', ledgerId, id] as const,
  deletionInfo: (ledgerId: string, id: string) =>
    ['accountDeletionInfo', ledgerId, id] as const,
}

export function useAccountDeletionInfo(accountId: string | null) {
  const ledgerId = useLedgerContext()

  return useQuery({
    queryKey: accountKeys.deletionInfo(ledgerId, accountId ?? ''),
    queryFn: () => api.accountDeletionInfo(accountId!),
    enabled: !!accountId,
    staleTime: 0,
  })
}

export function useDeleteAccount() {
  const queryClient = useQueryClient()
  const ledgerId = useLedgerContext()

  return useMutation({
    mutationFn: (accountId: string) => api.accountDelete(accountId),
    onSuccess: async (_result, accountId) => {
      queryClient.removeQueries({ queryKey: accountKeys.detail(ledgerId, accountId) })
      queryClient.removeQueries({ queryKey: accountKeys.deletionInfo(ledgerId, accountId) })

      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['accounts'] }),
        queryClient.invalidateQueries({ queryKey: ['transactions'] }),
        queryClient.invalidateQueries({ queryKey: ['loanInterest'] }),
        queryClient.invalidateQueries({ queryKey: ['budgets'] }),
        queryClient.invalidateQueries({ queryKey: ['recurringTransactions'] }),
        queryClient.invalidateQueries({ queryKey: ['accountDeletionInfo'] }),
        queryClient.invalidateQueries({ queryKey: ['categoryDeletionInfo'] }),
        queryClient.invalidateQueries({ queryKey: ['categoryGroupDeletionInfo'] }),
        queryClient.invalidateQueries({ queryKey: ['ledgers', 'stats'] }),
      ])
    },
  })
}

export function useAccounts() {
  const queryClient = useQueryClient()
  const ledgerId = useLedgerContext()
  const { minorUnit } = useLedgerFormat()
  // Use narrow selectors so the component only re-renders on the slices it
  // actually reads, and destructured function refs stay stable across renders.
  const syncAccounts = useLedgerDataStore((s) => s.syncAccounts)
  const getAccount = useLedgerDataStore((s) => s.getAccount)
  const getAccountsByType = useLedgerDataStore((s) => s.getAccountsByType)
  const totalActiveBalance = useLedgerDataStore((s) => s.totalActiveBalance)
  const deleteAccountMut = useDeleteAccount()

  const { data: allAccounts = [], isLoading, error, refetch } = useQuery({
    queryKey: accountKeys.all(ledgerId),
    queryFn: () => api.accountList(ledgerId).then((accounts) =>
      accounts.map((account) => ({
        ...account,
        current_balance_minor: account.current_balance_minor ?? 0,
        current_balance: minorToAmount(account.current_balance_minor ?? 0, minorUnit),
        is_closed: !!account.closed_at,
      })),
    ),
  })

  useEffect(() => {
    // Always sync, even when the array is empty. Otherwise the Zustand cache
    // holds stale accounts from a previous ledger after switching to one that
    // has none.
    if (isLoading) return
    syncAccounts(allAccounts)
  }, [allAccounts, isLoading, syncAccounts])

  const openAccounts = allAccounts.filter((a) => !a.closed_at)
  const closedAccounts = allAccounts.filter((a) => !!a.closed_at)

  const createAccount = useMutation({
    mutationFn: (input: CreateAccountInput) => api.accountCreate(ledgerId, input),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: accountKeys.all(ledgerId) })
      queryClient.invalidateQueries({ queryKey: ['categoryGroups', ledgerId] })
    },
  })

  const updateAccount = useMutation({
    mutationFn: ({ id, data }: { id: string; data: { name?: string } }) =>
      api.accountUpdate(id, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: accountKeys.all(ledgerId) })
      queryClient.invalidateQueries({ queryKey: ['transactions', ledgerId] })
      queryClient.invalidateQueries({ queryKey: ['recurringTransactions', ledgerId, 'projected'] })
    },
  })

  const closeAccountMut = useMutation({
    mutationFn: (id: string) => api.accountClose(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: accountKeys.all(ledgerId) })
      queryClient.invalidateQueries({ queryKey: ['recurringTransactions', ledgerId, 'projected'] })
    },
  })

  const reopenAccountMut = useMutation({
    mutationFn: (id: string) => api.accountReopen(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: accountKeys.all(ledgerId) })
      queryClient.invalidateQueries({ queryKey: ['recurringTransactions', ledgerId, 'projected'] })
    },
  })

  return {
    accounts: openAccounts,
    openAccounts,
    closedAccounts,
    isLoading,
    error,
    refetch,
    createAccount: createAccount.mutateAsync,
    updateAccount: updateAccount.mutateAsync,
    closeAccount: closeAccountMut.mutateAsync,
    reopenAccount: reopenAccountMut.mutateAsync,
    deleteAccount: deleteAccountMut.mutateAsync,
    isCreating: createAccount.isPending,
    isUpdating: updateAccount.isPending,
    isClosing: closeAccountMut.isPending,
    isReopening: reopenAccountMut.isPending,
    isDeleting: deleteAccountMut.isPending,
    getAccountById: getAccount,
    getAccountsByType,
    totalActiveBalance,
  }
}

export function useAccount(id: string) {
  const ledgerId = useLedgerContext()
  const { minorUnit } = useLedgerFormat()

  const { data: account, isLoading, error } = useQuery({
    queryKey: accountKeys.detail(ledgerId, id),
    queryFn: () => api.accountGet(id).then((account) => ({
      ...account,
      current_balance_minor: account.current_balance_minor ?? 0,
      current_balance: minorToAmount(account.current_balance_minor ?? 0, minorUnit),
      is_closed: !!account.closed_at,
    })),
    enabled: !!id,
  })

  return { account, isLoading, error }
}
