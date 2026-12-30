import { Modal } from '@/components/ui/Modal'
import { useAccounts } from '@/hooks/useAccounts'
import type { Account, NumberFormat } from '@/types'
import { toast } from 'sonner'
import { formatCurrencyFromMinor } from '@/lib/formatters'
import { useLedgerFormat } from '@/hooks/useLedgerFormat'

interface CloseAccountDialogProps {
  open: boolean
  onClose: () => void
  account: Account | null
  /** Currency + number format for balance display. */
  currency: string
  numberFormat?: string
}

export function CloseAccountDialog({
  open,
  onClose,
  account,
  currency,
  numberFormat = 'comma_dot',
}: CloseAccountDialogProps) {
  const { closeAccount, reopenAccount, isClosing, isReopening } = useAccounts()
  const { minorUnit } = useLedgerFormat()

  if (!account) return null
  const isClosed = !!account.closed_at

  const handleConfirm = async () => {
    try {
      if (isClosed) {
        await reopenAccount(account.id)
        toast.success('Account reopened.')
      } else {
        await closeAccount(account.id)
        toast.success('Account closed.')
      }
      onClose()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Operation failed.')
    }
  }

  const pending = isClosing || isReopening

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={isClosed ? 'Reopen account' : 'Close account'}
    >
      <div className="space-y-4">
        <p className="text-slate-300 text-sm leading-relaxed">
          {isClosed ? (
            <>Reopen <strong className="text-slate-50">{account.name}</strong>? Transactions can be added and edited again.</>
          ) : (
            <>Close <strong className="text-slate-50">{account.name}</strong>? Existing transactions stay, but you cannot add or edit transactions on a closed account until you reopen it. Recurring transactions for this account will pause without advancing their next date.</>
          )}
        </p>

        <div className="px-3 py-2 rounded-md bg-slate-950 border border-slate-800">
          <div className="text-xs text-slate-500 mb-1">Current balance</div>
          <div className="text-lg font-medium text-slate-50">
            {formatCurrencyFromMinor(
              account.current_balance_minor ?? 0,
              currency,
              numberFormat as NumberFormat,
              minorUnit,
            )}
          </div>
        </div>

        <div className="flex justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-md text-slate-300 hover:bg-slate-800 transition-colors"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleConfirm}
            disabled={pending}
            className={`px-4 py-2 rounded-md disabled:opacity-50 text-white font-medium transition-colors ${
              isClosed
                ? 'bg-purple-700 hover:bg-purple-600'
                : 'bg-red-700 hover:bg-red-600'
            }`}
          >
            {pending ? 'Working…' : isClosed ? 'Reopen' : 'Close'}
          </button>
        </div>
      </div>
    </Modal>
  )
}
