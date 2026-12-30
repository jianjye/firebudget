import { useCallback, useState } from 'react'
import type { Transaction } from '@/types'

interface BulkActionsProps {
  selectedTransactions: Transaction[]
  setRowSelection: (selection: {}) => void
  onBulkCategorize?: (transactionIds: string[], categoryId: string) => Promise<void>
  onBulkMoveAccount?: (transactionIds: string[], accountId: string) => Promise<void>
  onBulkMakeTransfer?: (transactionIds: string[], destinationAccountId: string) => Promise<void>
  onBulkDelete?: (transactionIds: string[]) => Promise<void>
}

export function useBulkActions({
  selectedTransactions,
  setRowSelection,
  onBulkCategorize,
  onBulkMoveAccount,
  onBulkMakeTransfer,
  onBulkDelete,
}: BulkActionsProps) {
  const [pendingReconciledAction, setPendingReconciledAction] = useState<(() => Promise<void>) | null>(null)
  const runEdit = useCallback(async (action: () => Promise<void>) => {
    if (selectedTransactions.some((transaction) => transaction.reconciled_at)) {
      setPendingReconciledAction(() => action)
      return
    }
    await action()
  }, [selectedTransactions])

  const confirmReconciledAction = useCallback(async () => {
    if (!pendingReconciledAction) return
    setPendingReconciledAction(null)
    await pendingReconciledAction()
  }, [pendingReconciledAction])

  const cancelReconciledAction = useCallback(() => setPendingReconciledAction(null), [])

  const handleBulkCategorize = useCallback(async (categoryId: string) => {
    if (!onBulkCategorize || selectedTransactions.length === 0) return
    await runEdit(async () => {
      await onBulkCategorize(selectedTransactions.map((transaction) => transaction.id), categoryId)
      setRowSelection({})
    })
  }, [selectedTransactions, onBulkCategorize, setRowSelection, runEdit])

  const handleBulkMoveAccount = useCallback(async (accountId: string) => {
    if (!onBulkMoveAccount || selectedTransactions.length === 0) return
    await runEdit(async () => {
      await onBulkMoveAccount(selectedTransactions.map((transaction) => transaction.id), accountId)
      setRowSelection({})
    })
  }, [selectedTransactions, onBulkMoveAccount, setRowSelection, runEdit])

  const handleBulkMakeTransfer = useCallback(async (destinationAccountId: string) => {
    if (!onBulkMakeTransfer || selectedTransactions.length === 0) return
    await runEdit(async () => {
      await onBulkMakeTransfer(
        selectedTransactions.map((transaction) => transaction.id),
        destinationAccountId,
      )
      setRowSelection({})
    })
  }, [selectedTransactions, onBulkMakeTransfer, setRowSelection, runEdit])

  const handleBulkDelete = useCallback(async () => {
    if (!onBulkDelete || selectedTransactions.length === 0) return
    await onBulkDelete(selectedTransactions.map((transaction) => transaction.id))
    setRowSelection({})
  }, [selectedTransactions, onBulkDelete, setRowSelection])

  return {
    pendingReconciledAction,
    confirmReconciledAction,
    cancelReconciledAction,
    handleBulkCategorize,
    handleBulkMoveAccount,
    handleBulkMakeTransfer,
    handleBulkDelete,
  }
}
