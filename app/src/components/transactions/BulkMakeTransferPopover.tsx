import { useState } from 'react'
import { Check, Search } from 'lucide-react'
import { useAccounts } from '@/hooks/useAccounts'
import { Input } from '@/components/ui/input'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import type { Transaction } from '@/types'

interface BulkMakeTransferPopoverProps {
  selectedTransactions: Transaction[]
  onMakeTransfer: (destinationAccountId: string) => void
  children: React.ReactNode
}

export function BulkMakeTransferPopover({
  selectedTransactions,
  onMakeTransfer,
  children,
}: BulkMakeTransferPopoverProps) {
  const [open, setOpen] = useState(false)
  const [searchTerm, setSearchTerm] = useState('')
  const { accounts: allAccountsArray = [] } = useAccounts()

  const sourceAccountIds = new Set(selectedTransactions.map((transaction) => transaction.account_id))
  const filteredAccounts = allAccountsArray.filter(
    (account) =>
      !account.is_closed &&
      !sourceAccountIds.has(account.id) &&
      account.name.toLowerCase().includes(searchTerm.toLowerCase()),
  )

  const handleAccountSelect = (accountId: string) => {
    onMakeTransfer(accountId)
    setOpen(false)
    setSearchTerm('')
  }

  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen)
    if (!nextOpen) {
      setSearchTerm('')
    }
  }

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent className="w-64 p-0 border border-slate-700" align="center" side="top" sideOffset={6}>
        <div className="flex flex-col">
          <div className="p-2 border-b border-slate-700">
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
              <Input
                placeholder="Search accounts..."
                value={searchTerm}
                onChange={(event) => setSearchTerm(event.target.value)}
                className="pl-9 h-8"
                autoFocus
              />
            </div>
          </div>

          <div className="max-h-64 overflow-y-auto">
            <div className="p-2 space-y-0.5">
              {filteredAccounts.map((account) => (
                <button
                  key={account.id}
                  type="button"
                  onClick={() => handleAccountSelect(account.id)}
                  className="w-full text-left px-2 py-1 rounded text-sm text-slate-100 hover:bg-slate-800 hover:text-slate-100 transition-colors flex items-center justify-between group"
                >
                  <span>{account.name}</span>
                  <Check className="h-3.5 w-3.5 text-purple-400 opacity-0 group-hover:opacity-100 transition-opacity" />
                </button>
              ))}

              {filteredAccounts.length === 0 && (
                <div className="text-center py-4 text-slate-400 text-sm">
                  {sourceAccountIds.size === allAccountsArray.filter((account) => !account.is_closed).length
                    ? 'No other accounts available'
                    : 'No accounts found'}
                </div>
              )}
            </div>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  )
}
