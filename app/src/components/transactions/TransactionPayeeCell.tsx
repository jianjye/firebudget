import { useMemo } from 'react'
import { ArrowRightLeft, Banknote, Gem, HandCoins, Handshake, Wallet } from 'lucide-react'
import type { Account, Transaction } from '@/types'
import { getDisplayPayeeSync, getTransferTypeDisplay } from '@/lib/transferUtils'

interface TransactionPayeeCellProps {
  transaction: Transaction
  accounts: Account[]
}

export function TransactionPayeeCell({ transaction, accounts }: TransactionPayeeCellProps) {
  const displayPayee = useMemo(
    () => getDisplayPayeeSync(transaction, accounts),
    [transaction, accounts],
  )

  const getTransferIcon = () => {
    if (!transaction.is_transfer) return null

    switch (transaction.transfer_type) {
      case 'loan_payment':
        return <Handshake className="h-3 w-3 text-emerald-400" />
      case 'loan_draw':
        return <HandCoins className="h-3 w-3 text-amber-400" />
      case 'tracking_deposit':
        return <Banknote className="h-3 w-3 text-teal-400" />
      case 'tracking_withdrawal':
        return <Wallet className="h-3 w-3 text-yellow-400" />
      case 'tracking_to_tracking':
        return <Gem className="h-3 w-3 text-cyan-500" />
      case 'loan_to_loan':
        return <ArrowRightLeft className="h-3 w-3 text-sky-400" />
      case 'regular_transfer':
      default:
        return (
          <ArrowRightLeft
            className="h-3 w-3 text-purple-400"
            aria-label={getTransferTypeDisplay(transaction.transfer_type) || 'Transfer'}
          />
        )
    }
  }

  return (
    <div className="flex min-w-0 items-center gap-2">
      {getTransferIcon()}
      <div
        className={`min-w-0 truncate text-[13px] font-medium ${
          transaction.is_transfer ? 'text-purple-300' : 'text-slate-100'
        }`}
        style={{ fontFamily: 'DM Sans Variable, DM Sans, system-ui, sans-serif' }}
      >
        {displayPayee}
      </div>
    </div>
  )
}
