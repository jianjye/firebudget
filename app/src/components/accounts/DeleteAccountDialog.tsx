import { AlertTriangle, Loader2, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { useAccountDeletionInfo, useDeleteAccount } from '@/hooks/useAccounts'
import type { Account } from '@/types'

interface DeleteAccountDialogProps {
  account: Account | null
  open: boolean
  onClose: () => void
  onDeleted?: (account: Account) => void
}

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) return error.message
  if (typeof error === 'string' && error.trim()) return error
  if (typeof error === 'object' && error !== null && 'message' in error) {
    const message = (error as { message?: unknown }).message
    if (typeof message === 'string' && message.trim()) return message
  }
  return fallback
}

export function DeleteAccountDialog({
  account,
  open,
  onClose,
  onDeleted,
}: DeleteAccountDialogProps) {
  const deletionInfo = useAccountDeletionInfo(open ? account?.id ?? null : null)
  const deleteAccount = useDeleteAccount()

  if (!account) return null

  const isPreviewUnavailable = deletionInfo.isLoading
    || deletionInfo.isFetching
    || deletionInfo.isError
    || !deletionInfo.data
  const previewError = deletionInfo.isError
    ? errorMessage(deletionInfo.error, 'Unable to load the current deletion impact.')
    : null
  const deletionError = deleteAccount.isError
    ? errorMessage(deleteAccount.error, 'Unable to delete this account.')
    : null

  const handleClose = () => {
    if (deleteAccount.isPending) return
    deleteAccount.reset()
    onClose()
  }

  const handleDelete = async () => {
    if (isPreviewUnavailable || deleteAccount.isPending) return

    try {
      await deleteAccount.mutateAsync(account.id)
      toast.success(`"${account.name}" was permanently deleted.`)
      onClose()
      onDeleted?.(account)
    } catch {
      // The backend reason is rendered inline so the user can retry safely.
    }
  }

  const impactRows = [
    {
      label: 'Transactions in this account',
      value: deletionInfo.data?.transaction_count ?? 0,
    },
    {
      label: 'Matching transfer transactions in other accounts',
      value: deletionInfo.data?.paired_transaction_count ?? 0,
    },
    {
      label: 'Recurring schedules',
      value: deletionInfo.data?.recurring_rule_count ?? 0,
    },
  ]

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) handleClose()
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader className="text-center sm:text-center">
          <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-red-950 ring-8 ring-red-950">
            <AlertTriangle className="h-7 w-7 text-red-400" />
          </div>
          <DialogTitle className="text-xl">Permanently delete &quot;{account.name}&quot;?</DialogTitle>
          <DialogDescription className="pt-3 text-center">
            This permanently deletes the account and all of its transactions. Matching transfer transactions in other accounts and recurring schedules using this account will also be deleted. Balances and budgets will update to reflect what remains. This cannot be undone.
          </DialogDescription>
        </DialogHeader>

        {deletionInfo.isLoading || deletionInfo.isFetching ? (
          <div className="flex items-center justify-center py-8" aria-label="Loading deletion impact">
            <Loader2 className="h-6 w-6 animate-spin text-slate-400" />
          </div>
        ) : previewError ? (
          <div className="rounded-lg border border-red-900 bg-red-950 p-4 text-sm text-red-300" role="alert">
            {previewError}
          </div>
        ) : (
          <div className="space-y-2 rounded-lg border bg-slate-900 p-4">
            {impactRows.map(({ label, value }) => (
              <div key={label} className="flex items-center justify-between gap-4 text-sm">
                <span className="text-slate-400">{label}</span>
                <span className="font-medium text-slate-100">{value.toLocaleString()}</span>
              </div>
            ))}
          </div>
        )}

        {deletionError ? (
          <div className="rounded-lg border border-red-900 bg-red-950 p-4 text-sm text-red-300" role="alert">
            {deletionError}
          </div>
        ) : null}

        <DialogFooter className="gap-2 pt-2 sm:gap-2">
          <Button
            variant="outline"
            onClick={handleClose}
            className="flex-1 sm:flex-none"
            disabled={deleteAccount.isPending}
          >
            Cancel
          </Button>
          {previewError ? (
            <Button
              variant="outline"
              onClick={() => void deletionInfo.refetch()}
              className="flex-1 sm:flex-none"
              disabled={deletionInfo.isFetching || deleteAccount.isPending}
            >
              Retry
            </Button>
          ) : null}
          <Button
            variant="destructive"
            onClick={() => void handleDelete()}
            disabled={isPreviewUnavailable || deleteAccount.isPending}
            className="min-w-[132px] flex-1 sm:flex-none"
          >
            {deleteAccount.isPending ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                Deleting...
              </>
            ) : (
              <>
                <Trash2 className="h-4 w-4" />
                Delete account
              </>
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
