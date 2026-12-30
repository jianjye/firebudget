import { useCallback, useMemo } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import * as api from '@/lib/desktopApi'
import { minorToAmount } from '@/lib/formatters'
import { normalizeTransferDirection } from '@/lib/transferUtils'
import { useLedgerContext } from './useLedgerContext'
import { useLedgerFormat } from './useLedgerFormat'
import type { CreateTransactionInput, Transaction, UpdateTransactionInput } from '@/types'
import { toast } from 'sonner'

export const transactionKeys = {
  all: (ledgerId: string) => ['transactions', ledgerId] as const,
  list: (ledgerId: string, filters?: Record<string, unknown>) =>
    ['transactions', ledgerId, 'list', filters] as const,
  account: (ledgerId: string, accountId: string) =>
    ['transactions', ledgerId, 'account', accountId] as const,
  payeeSuggestions: (ledgerId: string, search: string, limit: number) =>
    ['transactions', ledgerId, 'payeeSuggestions', search, limit] as const,
  payeeLastCategory: (ledgerId: string, payee: string) =>
    ['transactions', ledgerId, 'payeeLastCategory', payee] as const,
  detail: (ledgerId: string, id: string) =>
    ['transactions', ledgerId, id] as const,
  // Nested under the account/ledger transaction keys so every event or
  // mutation that refreshes those transactions also refreshes this summary.
  reconciliationSummary: (ledgerId: string, accountId?: string) =>
    accountId
      ? ['transactions', ledgerId, 'account', accountId, 'reconciliationSummary'] as const
      : ['transactions', ledgerId, 'reconciliationSummary'] as const,
}

function normalizeTransactions(
  transactions: Transaction[] | undefined,
  minorUnit: number,
): Transaction[] {
  if (!transactions) return []

  return transactions.map((transaction) => {
    const amount = transaction.amount ?? minorToAmount(transaction.amount_minor, minorUnit)
    const isTransfer = transaction.is_transfer ?? transaction.transfer_pair_id != null

    return {
      ...transaction,
      amount,
      memo: transaction.memo ?? '',
      is_transfer: isTransfer,
      account_name: transaction.account_name ?? '',
      category_display: transaction.category_display
        ?? (transaction.category_has_value ? 'Unknown category' : 'Uncategorized'),
      display_payee: transaction.display_payee ?? transaction.payee,
      account_is_closed: transaction.account_is_closed ?? false,
      transfer_account_is_closed:
        transaction.transfer_account_is_closed ?? false,
    }
  })
}

export function useAccountTransactions(accountId: string | undefined) {
  const ledgerId = useLedgerContext()
  const { minorUnit } = useLedgerFormat()

  const query = useQuery({
    queryKey: transactionKeys.account(ledgerId, accountId || ''),
    queryFn: async () => {
      const result = await api.transactionList(ledgerId, accountId)
      return result.transactions
    },
    enabled: !!accountId,
    staleTime: 30000,
  })

  return {
    ...query,
    data: useMemo(
      () => normalizeTransactions(query.data, minorUnit),
      [query.data, minorUnit],
    ),
  }
}

/**
 * Unscoped transactions list — every transaction for the active ledger.
 * Desktop reads from local SQLite, so omitted pagination means "fetch all"
 * instead of silently capping the client-side searchable/filterable dataset.
 *
 * Pass `enabled: false` from account-scoped screens so they don't trigger
 * a full-ledger fetch in parallel with the scoped query.
 */
export function useAllTransactions(options: { enabled?: boolean } = {}) {
  const ledgerId = useLedgerContext()
  const { minorUnit } = useLedgerFormat()
  const { enabled = true } = options

  const query = useQuery({
    queryKey: transactionKeys.all(ledgerId),
    queryFn: async () => {
      const result = await api.transactionList(ledgerId)
      return result.transactions
    },
    enabled,
    staleTime: 30000,
  })

  return {
    ...query,
    data: useMemo(
      () => normalizeTransactions(query.data, minorUnit),
      [query.data, minorUnit],
    ),
  }
}

export function useTransactions(options: { enabled?: boolean } = {}) {
  return useAllTransactions(options)
}

/** Cleared balance and ready-to-lock totals for an account (or the whole ledger), in minor units. */
export function useReconciliationSummary(accountId: string | undefined) {
  const ledgerId = useLedgerContext()

  return useQuery({
    queryKey: transactionKeys.reconciliationSummary(ledgerId, accountId),
    queryFn: () => api.transactionReconciliationSummary(ledgerId, accountId),
    staleTime: 30000,
  })
}

export function usePayeeSuggestions(
  search: string,
  options: { enabled?: boolean; limit?: number } = {},
) {
  const ledgerId = useLedgerContext()
  const normalizedSearch = search.trim()
  const limit = options.limit ?? 12

  return useQuery({
    queryKey: transactionKeys.payeeSuggestions(ledgerId, normalizedSearch, limit),
    queryFn: () => api.transactionPayeeSuggestions(
      ledgerId,
      normalizedSearch || undefined,
      limit,
    ),
    enabled: options.enabled ?? true,
    staleTime: 30000,
  })
}

/** Looks up the category a payee was last used with, straight from the ledger (not the menu). */
export function usePayeeLastCategoryLookup() {
  const ledgerId = useLedgerContext()
  const queryClient = useQueryClient()

  return useCallback((payee: string) => {
    const normalizedPayee = payee.trim().toLowerCase()
    if (!normalizedPayee) return Promise.resolve(null)
    return queryClient.fetchQuery({
      queryKey: transactionKeys.payeeLastCategory(ledgerId, normalizedPayee),
      queryFn: () => api.transactionPayeeLastCategory(ledgerId, normalizedPayee),
      staleTime: 30000,
    })
  }, [ledgerId, queryClient])
}

export function useTransaction(id: string) {
  const ledgerId = useLedgerContext()

  return useQuery({
    queryKey: transactionKeys.detail(ledgerId, id),
    queryFn: () => api.transactionGet(id),
    enabled: !!id,
  })
}

/**
 * Extended update payload.
 * - `to_account_id`: when present for a regular source, convert to transfer.
 *   Existing transfers keep their pair; only amount/date/memo edits are sent.
 * - `convert_to_regular`: opt-in flag to convert a transfer back to a regular
 *   transaction (requires `category_id` to route the resulting transaction).
 */
export type UpdateTransactionPayload = UpdateTransactionInput & {
  to_account_id?: string | null
  convert_to_regular?: boolean
}

function pickUpdateRoute(
  source: Transaction,
  data: UpdateTransactionPayload,
): 'update_regular' | 'update_transfer' | 'convert_to_transfer' | 'convert_to_regular' {
  const sourceIsTransfer = source.transfer_pair_id != null
  if (sourceIsTransfer) {
    if (data.convert_to_regular) return 'convert_to_regular'
    return 'update_transfer'
  }
  if (data.to_account_id) return 'convert_to_transfer'
  return 'update_regular'
}

export function useTransactionMutations() {
  const ledgerId = useLedgerContext()
  const queryClient = useQueryClient()

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: transactionKeys.all(ledgerId) })
    queryClient.invalidateQueries({ queryKey: ['accounts', 'all', ledgerId] })
    queryClient.invalidateQueries({ queryKey: ['budgets', ledgerId] })
    // Loan-interest projections use transaction history as their opening
    // balance source. Any historical mutation can therefore change later
    // generated interest, so keep those queries in sync with ledger writes.
    queryClient.invalidateQueries({ queryKey: ['loanInterest'] })
    queryClient.invalidateQueries({ queryKey: ['categoryDeletionInfo', ledgerId] })
    queryClient.invalidateQueries({ queryKey: ['categoryGroupDeletionInfo', ledgerId] })
  }

  const createTransactionMut = useMutation({
    mutationFn: (data: CreateTransactionInput & { to_account_id?: string }) => {
      if (data.to_account_id) {
        const transfer = normalizeTransferDirection(data.account_id, data.to_account_id, data.amount_minor)
        return api.transactionCreateTransfer(ledgerId, {
          from_account_id: transfer.fromAccountId,
          to_account_id: transfer.toAccountId,
          amount_minor: transfer.amountMinor,
          date: data.date,
          memo: data.memo,
        }).then((r) => r.outflow_transaction)
      }
      return api.transactionCreateRegular(ledgerId, data)
    },
    onError: () => toast.error('Failed to create transaction.'),
    onSettled: invalidate,
  })

  const updateTransactionMut = useMutation({
    mutationFn: async ({
      id,
      data,
      source,
    }: {
      id: string
      data: UpdateTransactionPayload
      source: Transaction
    }): Promise<Transaction> => {
      const route = pickUpdateRoute(source, data)

      switch (route) {
        case 'convert_to_transfer': {
          if (!data.to_account_id) {
            throw new Error('convert_to_transfer requires to_account_id')
          }
          const transfer = normalizeTransferDirection(
            data.account_id ?? source.account_id,
            data.to_account_id,
            data.amount_minor ?? source.amount_minor,
          )
          const result = await api.transactionConvertToTransfer(
            ledgerId,
            id,
            {
              from_account_id: transfer.fromAccountId,
              to_account_id: transfer.toAccountId,
              amount_minor: transfer.amountMinor,
              date: data.date ?? source.date,
              memo: data.memo ?? source.memo ?? undefined,
            },
          )
          return result.outflow_transaction
        }

        case 'convert_to_regular': {
          const {
            to_account_id: _ignored_to_account,
            convert_to_regular: _ignored_convert,
            ...regularUpdates
          } = data

          if (!regularUpdates.category_id) {
            throw new Error('convert_to_regular requires category_id')
          }

          return api.transactionConvertToRegular(
            ledgerId,
            id,
            regularUpdates,
          )
        }

        case 'update_transfer': {
          // Strip relationship/display fields; transfer payees are derived from the linked account.
          const {
            to_account_id: _ignored_to_account,
            convert_to_regular: _ignored_convert,
            account_id: _ignored_account,
            category_id: _ignored_category,
            payee: _ignored_payee,
            ...allowed
          } = data
          const result = await api.transactionUpdateTransfer(ledgerId, id, allowed)
          return result.transaction
        }

        case 'update_regular':
        default: {
          const {
            to_account_id: _ignored_to_account,
            convert_to_regular: _ignored_convert,
            ...allowed
          } = data
          return api.transactionUpdateRegular(ledgerId, id, allowed)
        }
      }
    },
    onError: (err: unknown) => {
      const message = err instanceof Error ? err.message : 'Failed to update transaction.'
      toast.error(message)
    },
    onSettled: invalidate,
  })

  const deleteTransactionMut = useMutation({
    mutationFn: (id: string) => api.transactionDelete(ledgerId, id),
    onError: () => toast.error('Failed to delete transaction.'),
    onSettled: invalidate,
  })

  const bulkDeleteMut = useMutation({
    mutationFn: (ids: string[]) => api.transactionBulkDelete(ledgerId, ids),
    onError: () => toast.error('Failed to delete transactions.'),
    onSettled: invalidate,
  })

  const bulkUpdateMut = useMutation({
    mutationFn: ({ ids, data }: { ids: string[]; data: Partial<{ category_id: string; account_id: string; payee: string; memo: string }> }) =>
      api.transactionBulkUpdate(ledgerId, { transaction_ids: ids, ...data }),
    onError: () => toast.error('Failed to update transactions.'),
    onSettled: invalidate,
  })

  const setClearedMut = useMutation({
    mutationFn: ({ id, cleared }: { id: string; cleared: boolean }) =>
      api.transactionSetCleared(ledgerId, id, cleared),
    onError: () => toast.error('Failed to update cleared status.'),
    onSettled: invalidate,
  })

  const bulkSetClearedMut = useMutation({
    mutationFn: (ids: string[]) => api.transactionBulkSetCleared(ledgerId, ids),
    onError: () => toast.error('Failed to mark transactions cleared.'),
    onSettled: invalidate,
  })

  const reconcileClearedMut = useMutation({
    mutationFn: (accountId?: string) => api.transactionReconcileCleared(ledgerId, accountId),
    onError: () => toast.error('Failed to reconcile transactions.'),
    onSettled: invalidate,
  })

  const bulkMakeTransferMut = useMutation({
    mutationFn: ({ ids, toAccountId }: { ids: string[]; toAccountId: string }) =>
      api.transactionBulkMakeTransfer(ledgerId, ids, toAccountId),
    onError: () => toast.error('Failed to convert to transfer.'),
    onSettled: invalidate,
  })

  return {
    createTransaction: createTransactionMut.mutateAsync,
    updateTransaction: (id: string, data: UpdateTransactionPayload, source: Transaction) =>
      updateTransactionMut.mutateAsync({ id, data, source }),
    deleteTransaction: deleteTransactionMut.mutateAsync,
    bulkDeleteTransactions: bulkDeleteMut.mutateAsync,
    bulkUpdateTransactions: (ids: string[], data: Partial<{ category_id: string; account_id: string; payee: string; memo: string }>) =>
      bulkUpdateMut.mutateAsync({ ids, data }),
    setTransactionCleared: (id: string, cleared: boolean) =>
      setClearedMut.mutateAsync({ id, cleared }),
    bulkSetTransactionsCleared: bulkSetClearedMut.mutateAsync,
    reconcileClearedTransactions: reconcileClearedMut.mutateAsync,
    bulkMakeTransfer: (ids: string[], toAccountId: string) =>
      bulkMakeTransferMut.mutateAsync({ ids, toAccountId }),
    isCreating: createTransactionMut.isPending,
    isUpdating: updateTransactionMut.isPending,
    isDeleting: deleteTransactionMut.isPending,
    isBulkDeleting: bulkDeleteMut.isPending,
    isBulkUpdating: bulkUpdateMut.isPending,
    isUpdatingCleared: setClearedMut.isPending || bulkSetClearedMut.isPending,
    isReconciling: reconcileClearedMut.isPending,
    isBulkMakingTransfer: bulkMakeTransferMut.isPending,
  }
}
