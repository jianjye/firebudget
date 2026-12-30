import { CheckCircle2, Trash2, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import type { Transaction } from '@/types'
import { BulkCategorizePopover } from './BulkCategorizePopover'
import { BulkMakeTransferPopover } from './BulkMakeTransferPopover'
import { BulkMoveAccountPopover } from './BulkMoveAccountPopover'

const ACTION = 'h-7 whitespace-nowrap px-2.5 text-xs'
const DIVIDER = 'mx-1 h-4 w-px bg-slate-700'

interface BulkActionsToolbarProps {
  selectedTransactions: Transaction[]
  onClearSelection: () => void
  onCategorize: (categoryId: string) => Promise<void>
  onMakeTransfer: (destinationAccountId: string) => Promise<void>
  onMoveAccount: (accountId: string) => Promise<void>
  onDelete: () => void
  onMarkCleared?: (transactionIds: string[]) => void
}

export function BulkActionsToolbar({
  selectedTransactions,
  onClearSelection,
  onCategorize,
  onMakeTransfer,
  onMoveAccount,
  onDelete,
  onMarkCleared,
}: BulkActionsToolbarProps) {
  const selectedCount = selectedTransactions.length

  if (selectedCount === 0) {
    return null
  }

  return (
    <div className="fixed bottom-3 left-1/2 z-50 -translate-x-1/2 animate-in fade-in slide-in-from-bottom-2 duration-200">
      <div className="flex items-center gap-0.5 rounded-lg border border-slate-700 bg-slate-900/95 p-1 shadow-xl shadow-black/60 backdrop-blur">
        <button
          type="button"
          className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-slate-400 transition-colors hover:bg-slate-800 hover:text-slate-200"
          onClick={onClearSelection}
          aria-label="Clear selection"
        >
          <X className="size-3.5" />
        </button>

        <span className="whitespace-nowrap pl-0.5 pr-2 text-xs text-slate-400">
          <span className="font-semibold tabular-nums text-slate-100">{selectedCount}</span> selected
        </span>

        <div className={DIVIDER} />

        {onMarkCleared && (
          <Button
            variant="ghost"
            size="sm"
            className={cn(ACTION, 'gap-1.5 text-emerald-400 hover:bg-emerald-950 hover:text-emerald-300')}
            onClick={() => onMarkCleared(selectedTransactions.map((transaction) => transaction.id))}
          >
            <CheckCircle2 className="size-3.5" />
            <span>Mark Cleared</span>
          </Button>
        )}

        <BulkCategorizePopover onCategorize={onCategorize}>
          <Button size="sm" className={cn(ACTION, 'bg-purple-700 text-white hover:bg-purple-600')}>
            Categorize
          </Button>
        </BulkCategorizePopover>

        <BulkMakeTransferPopover
          selectedTransactions={selectedTransactions}
          onMakeTransfer={onMakeTransfer}
        >
          <Button variant="ghost" size="sm" className={cn(ACTION, 'text-slate-300 hover:bg-slate-800 hover:text-white')}>
            Make Transfer
          </Button>
        </BulkMakeTransferPopover>

        <BulkMoveAccountPopover
          selectedTransactions={selectedTransactions}
          onMoveAccount={onMoveAccount}
        >
          <Button variant="ghost" size="sm" className={cn(ACTION, 'text-slate-300 hover:bg-slate-800 hover:text-white')}>
            Move to Account
          </Button>
        </BulkMoveAccountPopover>

        <div className={DIVIDER} />

        <Button
          variant="ghost"
          size="sm"
          className={cn(ACTION, 'gap-1.5 text-red-400 hover:bg-red-950 hover:text-red-300')}
          onClick={onDelete}
          aria-label={`Delete ${selectedCount} transaction${selectedCount !== 1 ? 's' : ''}`}
        >
          <Trash2 className="size-3.5" />
          <span>Delete</span>
        </Button>
      </div>
    </div>
  )
}
