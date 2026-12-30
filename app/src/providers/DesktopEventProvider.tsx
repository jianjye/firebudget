/**
 * Desktop Event Provider.
 * Subscribes to Tauri events and invalidates React Query caches.
 */

import { useEffect, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useAppStore } from '@/stores/appStore'
import {
  onRunningBalancesUpdated,
  onBudgetsUpdated,
  onCategoryBudgetUpdated,
  onTransactionCreated,
  onTransactionUpdated,
  onTransactionDeleted,
  onImportComplete,
  onCategoryDeleted,
  onCategoriesChanged,
  onCategoryGroupDeleted,
  onRecurringTransactionsChanged,
} from '@/lib/desktopEvents'

export function DesktopEventProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient()
  const ledgerId = useAppStore((s) => s.activeLedgerId)

  useEffect(() => {
    if (!ledgerId) return

    const unlisteners: Promise<() => void>[] = []

    unlisteners.push(
      onRunningBalancesUpdated((payload) => {
        queryClient.invalidateQueries({
          queryKey: ['transactions', ledgerId, 'account', payload.account_id],
        })
        queryClient.invalidateQueries({ queryKey: ['accounts', 'all', ledgerId] })
      })
    )

    unlisteners.push(
      onBudgetsUpdated(() => {
        queryClient.invalidateQueries({ queryKey: ['budgets', ledgerId] })
        queryClient.invalidateQueries({ queryKey: ['categoryDeletionInfo', ledgerId] })
      })
    )

    unlisteners.push(
      onCategoryBudgetUpdated(() => {
        queryClient.invalidateQueries({ queryKey: ['budgets', ledgerId] })
        queryClient.invalidateQueries({ queryKey: ['categoryDeletionInfo', ledgerId] })
      })
    )

    unlisteners.push(
      onTransactionCreated(() => {
        queryClient.invalidateQueries({ queryKey: ['transactions', ledgerId] })
        queryClient.invalidateQueries({ queryKey: ['loanInterest'] })
        queryClient.invalidateQueries({ queryKey: ['accounts', 'all', ledgerId] })
        queryClient.invalidateQueries({ queryKey: ['categoryDeletionInfo', ledgerId] })
        queryClient.invalidateQueries({ queryKey: ['categoryGroupDeletionInfo', ledgerId] })
      })
    )

    unlisteners.push(
      onTransactionUpdated(() => {
        queryClient.invalidateQueries({ queryKey: ['transactions', ledgerId] })
        queryClient.invalidateQueries({ queryKey: ['loanInterest'] })
        queryClient.invalidateQueries({ queryKey: ['accounts', 'all', ledgerId] })
        queryClient.invalidateQueries({ queryKey: ['categoryDeletionInfo', ledgerId] })
        queryClient.invalidateQueries({ queryKey: ['categoryGroupDeletionInfo', ledgerId] })
      })
    )

    unlisteners.push(
      onTransactionDeleted(() => {
        queryClient.invalidateQueries({ queryKey: ['transactions', ledgerId] })
        queryClient.invalidateQueries({ queryKey: ['loanInterest'] })
        queryClient.invalidateQueries({ queryKey: ['accounts', 'all', ledgerId] })
        queryClient.invalidateQueries({ queryKey: ['categoryDeletionInfo', ledgerId] })
        queryClient.invalidateQueries({ queryKey: ['categoryGroupDeletionInfo', ledgerId] })
      })
    )

    unlisteners.push(
      onImportComplete((payload) => {
        queryClient.invalidateQueries({ queryKey: ['accounts', 'all', ledgerId] })
        queryClient.invalidateQueries({ queryKey: ['categories', ledgerId] })
        queryClient.invalidateQueries({ queryKey: ['categoryGroups', ledgerId] })
        queryClient.invalidateQueries({ queryKey: ['transactions', ledgerId] })
        queryClient.invalidateQueries({ queryKey: ['loanInterest'] })
        queryClient.invalidateQueries({ queryKey: ['categoryDeletionInfo', ledgerId] })
        queryClient.invalidateQueries({ queryKey: ['categoryGroupDeletionInfo', ledgerId] })
        if (payload.affected_months.length > 0) {
          payload.affected_months.forEach((month) => {
            queryClient.invalidateQueries({ queryKey: ['budgets', ledgerId, 'month', month.year, month.month] })
          })
          queryClient.invalidateQueries({
            predicate: (query) =>
              Array.isArray(query.queryKey)
              && query.queryKey[0] === 'budgets'
              && query.queryKey[1] === ledgerId
              && query.queryKey[2] === 'multiMonth',
          })
        } else {
          queryClient.invalidateQueries({ queryKey: ['budgets', ledgerId] })
        }
      })
    )

    unlisteners.push(
      onCategoryDeleted(() => {
        queryClient.invalidateQueries({ queryKey: ['categories', ledgerId] })
        queryClient.invalidateQueries({ queryKey: ['categoryGroups', ledgerId] })
        queryClient.invalidateQueries({ queryKey: ['categoryDeletionInfo', ledgerId] })
        queryClient.invalidateQueries({ queryKey: ['categoryGroupDeletionInfo', ledgerId] })
        queryClient.invalidateQueries({ queryKey: ['transactions', ledgerId] })
        queryClient.invalidateQueries({ queryKey: ['budgets', ledgerId] })
        queryClient.invalidateQueries({ queryKey: ['recurringTransactions', ledgerId, 'projected'] })
      })
    )

    unlisteners.push(
      onCategoriesChanged((payload) => {
        if (payload.ledger_id !== ledgerId) return
        queryClient.invalidateQueries({ queryKey: ['categories', ledgerId] })
        queryClient.invalidateQueries({ queryKey: ['categoryGroups', ledgerId] })
        queryClient.invalidateQueries({ queryKey: ['budgets', ledgerId] })
      })
    )

    unlisteners.push(
      onCategoryGroupDeleted(() => {
        queryClient.invalidateQueries({ queryKey: ['categories', ledgerId] })
        queryClient.invalidateQueries({ queryKey: ['categoryGroups', ledgerId] })
        queryClient.invalidateQueries({ queryKey: ['categoryGroupDeletionInfo', ledgerId] })
        queryClient.invalidateQueries({ queryKey: ['budgets', ledgerId] })
      })
    )

    unlisteners.push(
      onRecurringTransactionsChanged(() => {
        queryClient.invalidateQueries({ queryKey: ['recurringTransactions', ledgerId, 'projected'] })
        queryClient.invalidateQueries({ queryKey: ['transactions', ledgerId] })
        queryClient.invalidateQueries({ queryKey: ['accounts', 'all', ledgerId] })
        queryClient.invalidateQueries({ queryKey: ['budgets', ledgerId] })
        queryClient.invalidateQueries({ queryKey: ['categoryDeletionInfo', ledgerId] })
      })
    )

    return () => {
      unlisteners.forEach((p) => p.then((unlisten) => unlisten()))
    }
  }, [ledgerId, queryClient])

  return children
}
