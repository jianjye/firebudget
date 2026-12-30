import { useEffect, useState } from 'react'
import { AlertTriangle, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import type { Ledger } from '@/types'
import { useLedgers } from '@/hooks/useLedgers'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

interface DeleteLedgerDialogProps {
  ledger: Ledger | null
  open: boolean
  onOpenChange: (open: boolean) => void
}

const DELETED_ITEMS = ['All accounts', 'All transactions', 'All categories', 'All budget data']

export function DeleteLedgerDialog({
  ledger,
  open,
  onOpenChange,
}: DeleteLedgerDialogProps) {
  const [confirmText, setConfirmText] = useState('')
  const { deleteLedgerAsync, isDeleting } = useLedgers()

  useEffect(() => {
    if (!open) {
      setConfirmText('')
    }
  }, [open])

  if (!ledger) return null

  const isMatch = confirmText === ledger.name
  const hasInput = confirmText.length > 0

  const handleDelete = async () => {
    if (!isMatch) return

    try {
      await deleteLedgerAsync(ledger.id)
      toast.success('Budget deleted', {
        description: `"${ledger.name}" has been permanently deleted.`,
      })
      onOpenChange(false)
    } catch (err) {
      toast.error('Failed to delete budget', {
        description: err instanceof Error ? err.message : 'Please try again.',
      })
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader className="text-center sm:text-center">
          <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-red-950 ring-8 ring-red-950">
            <AlertTriangle className="h-7 w-7 text-red-400" />
          </div>
          <DialogTitle className="text-xl">Delete "{ledger.name}"?</DialogTitle>
          <DialogDescription className="pt-3 text-center">
            This will permanently delete this budget and all related data.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-2 text-center text-sm">
          {DELETED_ITEMS.map((item) => (
            <div key={item} className="flex items-center justify-center gap-2 text-slate-400">
              <div className="h-1.5 w-1.5 rounded-full bg-red-700" />
              {item}
            </div>
          ))}
          <div className="mt-3 font-medium text-red-400">
            This action cannot be undone.
          </div>
        </div>

        <div className="py-4">
          <Label htmlFor="confirm-budget-name" className="text-sm text-slate-400">
            Type "<span className="font-medium text-slate-100">{ledger.name}</span>" to confirm:
          </Label>
          <Input
            id="confirm-budget-name"
            value={confirmText}
            onChange={(event) => setConfirmText(event.target.value)}
            placeholder={ledger.name}
            autoComplete="off"
            disabled={isDeleting}
            className={cn(
              'mt-2 transition-colors',
              hasInput && (
                isMatch
                  ? 'border-emerald-700 focus-visible:ring-emerald-900'
                  : 'border-red-700 focus-visible:ring-red-900'
              ),
            )}
          />
        </div>

        <DialogFooter className="gap-2 sm:gap-2">
          <Button
            variant="outline"
            onClick={() => onOpenChange(false)}
            className="flex-1 cursor-pointer sm:flex-none"
            disabled={isDeleting}
          >
            Cancel
          </Button>
          <Button
            variant="destructive"
            onClick={() => void handleDelete()}
            disabled={!isMatch || isDeleting}
            className={cn('min-w-[100px] flex-1 sm:flex-none', isMatch && !isDeleting && 'cursor-pointer')}
          >
            <Trash2 className="h-4 w-4" />
            {isDeleting ? 'Deleting...' : 'Delete'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
