import { useCallback, useMemo } from 'react'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { useRowSelectKeyboard } from '@/hooks/useRowSelectKeyboard'
import { sortAccountsByName } from '@/lib/utils'
import type { Account } from '@/types'

interface AccountCellEditableProps {
  value: string
  onChange: (value: string) => void
  accounts: Account[]
  error?: string
  disabled?: boolean
}

export function AccountCellEditable({
  value,
  onChange,
  accounts,
  error,
  disabled = false,
}: AccountCellEditableProps) {
  const { isOpen, setIsOpen, closeAfterPick, triggerProps, contentProps } = useRowSelectKeyboard(onChange)

  const sortedAccounts = useMemo(() => {
    const openAccounts = accounts.filter((account) => !account.is_closed)
    return sortAccountsByName(openAccounts)
  }, [accounts])

  const selectedAccount = accounts.find((account) => account.id === value)

  const handleValueChange = useCallback((newValue: string) => {
    onChange(newValue)
    closeAfterPick()
  }, [closeAfterPick, onChange])

  return (
    <div className="w-full min-w-0 space-y-1">
      <Select
        value={value || ''}
        onValueChange={handleValueChange}
        open={isOpen}
        onOpenChange={setIsOpen}
        disabled={disabled}
      >
        <SelectTrigger {...triggerProps} className={`text-sm h-8 w-full px-1.5 ${error ? 'border-red-500 bg-red-950 text-red-400' : ''}`}>
          <SelectValue placeholder="Select account">
            {selectedAccount && <span className="truncate">{selectedAccount.name}</span>}
          </SelectValue>
        </SelectTrigger>
        <SelectContent className="max-h-64 bg-slate-900 border-slate-600 data-[side=bottom]:translate-y-2" {...contentProps}>
          {sortedAccounts.map((account) => (
            <SelectItem
              key={account.id}
              value={account.id}
              data-value={account.id}
              className="text-sm text-slate-300 hover:bg-slate-700 focus:bg-slate-700 px-2 py-1 pl-2 [&>span:first-child]:hidden"
            >
              {account.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {error && <div className="text-xs text-red-400">{error}</div>}
    </div>
  )
}
