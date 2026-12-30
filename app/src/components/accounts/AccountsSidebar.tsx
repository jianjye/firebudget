import { memo, useState, useEffect, useMemo } from 'react'
import { useNavigate, useRouterState } from '@tanstack/react-router'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { useAccounts } from '@/hooks/useAccounts'
import { useLedgerContext } from '@/hooks/useLedgerContext'
import { AccountFormModal } from '@/components/accounts/AccountFormModal'
import { CloseAccountDialog } from '@/components/accounts/CloseAccountDialog'
import { DeleteAccountDialog } from '@/components/accounts/DeleteAccountDialog'
import { cn, sortAccountsByName } from '@/lib/utils'
import { Plus, ChevronDown, ChevronRight, Lock, Loader2, MoreVertical } from 'lucide-react'
import type { Account } from '@/types'
import { FinancialValueDisplay } from '@/components/ui/financial-value-display'
import currency from 'currency.js'
import { useLedgerFormat } from '@/hooks/useLedgerFormat'

interface AccountsSidebarProps {
  selectedAccountId?: string
  onAccountSelect?: (accountId: string) => void
}

export const ACCOUNT_TYPE_ORDER = ['cash', 'credit', 'loan', 'tracking'] as const
export const ACCOUNT_TYPE_LABELS: Record<string, string> = {
  cash: 'Cash',
  credit: 'Credit',
  loan: 'Loan',
  tracking: 'Tracking',
}

const COLLAPSED_STORAGE_KEY = 'sidebar-account-groups-collapsed'

function loadCollapsedGroups(): Record<string, boolean> {
  try {
    const saved = localStorage.getItem(COLLAPSED_STORAGE_KEY)
    return saved ? JSON.parse(saved) : {}
  } catch {
    return {}
  }
}

export const AccountsSidebar = memo(function AccountsSidebar({ selectedAccountId, onAccountSelect }: AccountsSidebarProps) {
  const [showModal, setShowModal] = useState(false)
  const [editingAccount, setEditingAccount] = useState<Account | undefined>(undefined)
  const [closingAccount, setClosingAccount] = useState<Account | null>(null)
  const [deletingAccount, setDeletingAccount] = useState<Account | null>(null)
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>(loadCollapsedGroups)
  const [showClosed, setShowClosed] = useState(() => {
    const saved = localStorage.getItem('sidebar-closed-accounts-expanded')
    return saved !== null ? JSON.parse(saved) : true
  })
  const [debouncedBalances, setDebouncedBalances] = useState<Record<string, number>>({})

  const { accounts = [], openAccounts: openAccountsData, closedAccounts: closedAccountsData, isLoading } = useAccounts()
  useLedgerContext()
  const navigate = useNavigate()
  const routerState = useRouterState()
  const { currency: ledgerCurrency, numberFormat } = useLedgerFormat()

  const closedAccounts = sortAccountsByName(closedAccountsData || [])

  const accountGroups = useMemo(() => {
    const open = openAccountsData || []
    return ACCOUNT_TYPE_ORDER.map((type) => {
      const grouped = sortAccountsByName(open.filter((account) => account.account_type === type))
      const total = grouped.reduce(
        (sum, account) => currency(sum).add(account.current_balance ?? 0).value,
        0,
      )
      return { type, label: ACCOUNT_TYPE_LABELS[type], accounts: grouped, total }
    }).filter((group) => group.accounts.length > 0)
  }, [openAccountsData])

  useEffect(() => {
    const currentBalances = accounts?.reduce((acc, account) => {
      acc[account.id] = account.current_balance || 0
      return acc
    }, {} as Record<string, number>) || {}

    const timer = setTimeout(() => {
      setDebouncedBalances(currentBalances)
    }, 150)
    return () => clearTimeout(timer)
  }, [accounts])

  const debouncedGroupTotals = useMemo(() => {
    const totals: Record<string, number> = {}
    for (const group of accountGroups) {
      totals[group.type] = group.accounts.reduce(
        (sum, account) => currency(sum).add(debouncedBalances[account.id] ?? account.current_balance ?? 0).value,
        0,
      )
    }
    return totals
  }, [accountGroups, debouncedBalances])

  const toggleGroup = (type: string) => {
    setCollapsedGroups((prev) => {
      const next = { ...prev, [type]: !prev[type] }
      localStorage.setItem(COLLAPSED_STORAGE_KEY, JSON.stringify(next))
      return next
    })
  }

  const handleToggleClosedAccounts = () => {
    const next = !showClosed
    setShowClosed(next)
    localStorage.setItem('sidebar-closed-accounts-expanded', JSON.stringify(next))
  }

  const handleAccountClick = (accountId: string) => {
    navigate({ to: '/accounts/$accountId', params: { accountId } })
    onAccountSelect?.(accountId)
  }

  const accountRouteId = routerState.location.pathname.match(/^\/accounts\/([^/]+)$/)?.[1]
  const currentAccountId = accountRouteId ?? selectedAccountId

  const handleAccountDeleted = (account: Account) => {
    setDeletingAccount(null)
    if (accountRouteId === account.id) {
      navigate({ to: '/accounts/all' })
    }
  }

  const renderAccountItem = (account: Account) => {
    const balance = debouncedBalances[account.id] ?? account.current_balance ?? 0
    const isSelected = currentAccountId === account.id

    return (
      <div
        key={account.id}
        className={cn(
          'relative group w-full rounded-xl transition-all duration-200',
          isSelected
            ? 'sidebar-active-fill border-l-2 border-purple-700'
            : 'text-slate-300 hover:bg-slate-900 hover:text-slate-200',
        )}
      >
        <button
          onClick={() => handleAccountClick(account.id)}
          className={cn(
            'w-[calc(100%-0.625rem)] flex items-center justify-between pr-2.5 py-1 text-sm text-left cursor-pointer rounded-xl',
            isSelected ? 'pl-2.5' : 'pl-3',
          )}
        >
          <div className="flex items-center gap-2 flex-1 min-w-0">
            <span className="truncate transition-colors text-[13px] font-medium">
              {account.name}
            </span>
            {account.is_closed && (
              <Lock className="h-3 w-3 text-slate-500 flex-shrink-0" />
            )}
          </div>
          <span className="ml-4 min-w-[88px] text-right">
            <FinancialValueDisplay
              value={balance}
              className="text-xs font-[200]"
            />
          </span>
        </button>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              onClick={(event) => {
                event.preventDefault()
                event.stopPropagation()
              }}
              aria-label={`Account menu: ${account.name}`}
              className="absolute right-0 top-1/2 -translate-y-1/2 cursor-pointer rounded-md p-0.5 opacity-0 text-slate-400 transition-all hover:bg-slate-800 hover:text-slate-50 group-hover:opacity-100 data-[state=open]:opacity-100"
            >
              <MoreVertical className="h-4 w-4" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="end"
            side="bottom"
            sideOffset={6}
            className="min-w-[140px] border-slate-800 bg-slate-900 text-slate-300 shadow-lg"
          >
            <DropdownMenuItem
              onClick={() => {
                setEditingAccount(account)
                setShowModal(true)
              }}
              className="cursor-pointer focus:bg-slate-800 focus:text-slate-100"
            >
              Edit
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={() => {
                setClosingAccount(account)
              }}
              className={cn(
                'cursor-pointer focus:bg-slate-800',
                account.closed_at
                  ? 'text-purple-400 focus:text-purple-300'
                  : 'text-red-400 focus:text-red-300',
              )}
            >
              {account.closed_at ? 'Reopen' : 'Close'}
            </DropdownMenuItem>
            <DropdownMenuSeparator className="bg-slate-800" />
            <DropdownMenuItem
              onClick={() => {
                setDeletingAccount(account)
              }}
              className="cursor-pointer text-red-400 focus:bg-red-950 focus:text-red-300"
            >
              Delete permanently
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    )
  }

  return (
    <div className="space-y-2">
      {isLoading && (
        <div className="flex items-center justify-center py-8">
          <div className="flex items-center gap-2 text-slate-500">
            <Loader2 className="h-4 w-4 animate-spin" />
            <span className="text-sm">Loading accounts...</span>
          </div>
        </div>
      )}

      {!isLoading && accountGroups.length === 0 && closedAccounts.length === 0 && (
        <div className="py-4 px-3">
          <p className="text-sm text-slate-500 text-center">No accounts yet</p>
        </div>
      )}

      {!isLoading && accountGroups.map((group) => {
        const isCollapsed = !!collapsedGroups[group.type]
        return (
          <div key={group.type}>
            <button
              onClick={() => toggleGroup(group.type)}
              className="w-full flex items-center justify-between px-3 py-1 text-[10px] text-slate-400 hover:text-slate-200 transition-colors duration-200"
            >
              <div className="flex items-center">
                {isCollapsed ? (
                  <ChevronRight className="h-3 w-3 -ml-4 mr-1 transition-transform duration-200" />
                ) : (
                  <ChevronDown className="h-3 w-3 -ml-4 mr-1 transition-transform duration-200" />
                )}
                <span className="uppercase tracking-[0.1em] font-semibold">{group.label}</span>
              </div>
              <span className="min-w-[88px] -mr-0.5 text-right">
                <FinancialValueDisplay
                  value={debouncedGroupTotals[group.type] ?? group.total}
                  className="text-[11px] text-slate-300 font-[200]"
                />
              </span>
            </button>

            <div
              className={cn(
                'w-[calc(100%+0.625rem)] -mr-2.5 overflow-hidden transition-all duration-300 ease-in-out',
                isCollapsed ? 'max-h-0 opacity-0' : 'max-h-[1000px] opacity-100',
              )}
            >
              <div className="space-y-0.5">
                {group.accounts.map(renderAccountItem)}
              </div>
            </div>
          </div>
        )
      })}

      {closedAccounts.length > 0 && (
        <div className="mt-3">
          <button
            onClick={handleToggleClosedAccounts}
            className="w-full flex items-center justify-between px-3 py-1 text-[10px] text-slate-400 hover:text-slate-200 transition-colors duration-200"
          >
            <div className="flex items-center">
              {showClosed ? (
                <ChevronDown className="h-3 w-3 -ml-4 mr-1 transition-transform duration-200" />
              ) : (
                <ChevronRight className="h-3 w-3 -ml-4 mr-1 transition-transform duration-200" />
              )}
              <span className="uppercase tracking-[0.1em] font-semibold">Closed</span>
            </div>
            <span className="flex min-w-[88px] -mr-0.5 justify-end">
              <Badge variant="secondary" className="text-[10px] bg-slate-900 text-slate-500 px-1.5 py-0 border border-slate-800">
                {closedAccounts.length}
              </Badge>
            </span>
          </button>

          <div
            className={cn(
              'w-[calc(100%+0.625rem)] -mr-2.5 overflow-hidden transition-all duration-300 ease-in-out',
              showClosed ? 'max-h-[1000px] opacity-100' : 'max-h-0 opacity-0',
            )}
          >
            <div className="space-y-0.5">
              {closedAccounts.map(renderAccountItem)}
            </div>
          </div>
        </div>
      )}

      <div className="pt-3">
        <Button
          variant="outline"
          size="sm"
          onClick={() => setShowModal(true)}
          className="justify-start text-sm px-3 py-2 rounded-xl border-slate-800 text-slate-400 hover:bg-slate-900 hover:border-slate-700 hover:text-slate-200 transition-all duration-200 group"
        >
          <Plus className="h-4 w-4" />
          <span className="transition-colors">Add Account</span>
        </Button>
      </div>

      <AccountFormModal
        open={showModal}
        onClose={() => {
          setShowModal(false)
          setEditingAccount(undefined)
        }}
        account={editingAccount}
      />
      <CloseAccountDialog
        open={!!closingAccount}
        onClose={() => setClosingAccount(null)}
        account={closingAccount}
        currency={ledgerCurrency}
        numberFormat={numberFormat}
      />
      <DeleteAccountDialog
        key={deletingAccount?.id ?? 'no-account'}
        open={!!deletingAccount}
        onClose={() => setDeletingAccount(null)}
        onDeleted={handleAccountDeleted}
        account={deletingAccount}
      />
    </div>
  )
})
