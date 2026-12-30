import { AlertTriangle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import type { Transaction } from '@/types'

interface BulkDeleteModalProps {
  selectedTransactions: Transaction[]
  isOpen: boolean
  onClose: () => void
  onConfirm: () => void
}

export function BulkDeleteModal({
  selectedTransactions,
  isOpen,
  onClose,
  onConfirm,
}: BulkDeleteModalProps) {
  const hasReconciled = selectedTransactions.some((transaction) => transaction.reconciled_at)
  const hasTransfers = selectedTransactions.some((transaction) => transaction.is_transfer)

  const handleDeleteConfirm = () => {
    onConfirm()
    onClose()
  }

  return (
    <Dialog open={isOpen} onOpenChange={onClose}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-red-400">
            <AlertTriangle className="h-5 w-5" />
            Delete Transactions
          </DialogTitle>
          <DialogDescription>
            This action cannot be undone. Are you sure you want to proceed with the deletion?
            {hasReconciled && ' Your selection includes reconciled transactions. The reconciled balance may no longer match your statement.'}
            {hasTransfers && ' Deleting a transfer also deletes its counterpart in the other account. If either side is reconciled, the reconciled balance may no longer match your statement.'}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button
            variant="outline"
            onClick={onClose}
            className="border-slate-600 text-slate-300 hover:bg-slate-700"
          >
            Cancel
          </Button>
          <Button
            variant="destructive"
            onClick={handleDeleteConfirm}
          >
            Delete {selectedTransactions.length} Transaction{selectedTransactions.length !== 1 ? 's' : ''}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
