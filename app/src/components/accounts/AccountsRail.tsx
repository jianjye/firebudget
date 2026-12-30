import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useNavigate, useRouterState } from '@tanstack/react-router'
import { Banknote, CreditCard, Gem, Handshake } from 'lucide-react'
import currency from 'currency.js'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { FinancialValueDisplay } from '@/components/ui/financial-value-display'
import { useAccounts } from '@/hooks/useAccounts'
import { cn, sortAccountsByName } from '@/lib/utils'
import { ACCOUNT_TYPE_LABELS, ACCOUNT_TYPE_ORDER } from './AccountsSidebar'

const ACCOUNT_TYPE_ICONS: Record<string, ReactNode> = {
  cash: <Banknote className="h-5 w-5" />,
  credit: <CreditCard className="h-5 w-5" />,
  loan: <Handshake className="h-5 w-5" />,
  tracking: <Gem className="h-5 w-5" />,
}

// Hover intent: open after a short pause so sweeping past the rail doesn't flash flyouts, and
// close after a grace period so the pointer can travel from the icon into the flyout.
const OPEN_DELAY_MS = 120
const CLOSE_DELAY_MS = 180

/**
 * Collapsed-sidebar view of accounts: one icon per account type, each opening a flyout that lists
 * that type's open accounts with balances. Closed accounts stay in the expanded sidebar only.
 */
export function AccountsRail() {
  const navigate = useNavigate()
  const pathname = useRouterState({ select: (state) => state.location.pathname })
  const { openAccounts } = useAccounts()
  const [openType, setOpenType] = useState<string | null>(null)
  const timerRef = useRef<number | null>(null)

  const accountGroups = useMemo(() => {
    const open = openAccounts || []
    return ACCOUNT_TYPE_ORDER.map((type) => {
      const accounts = sortAccountsByName(open.filter((account) => account.account_type === type))
      const total = accounts.reduce((sum, account) => currency(sum).add(account.current_balance ?? 0).value, 0)
      return { type, label: ACCOUNT_TYPE_LABELS[type], accounts, total }
    }).filter((group) => group.accounts.length > 0)
  }, [openAccounts])

  const currentAccountId = pathname.match(/^\/accounts\/([^/]+)$/)?.[1]

  const clearTimer = () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }

  useEffect(() => clearTimer, [])

  const scheduleOpen = (type: string) => {
    clearTimer()
    // Moving between rail icons while a flyout is already showing switches immediately.
    if (openType !== null) {
      setOpenType(type)
      return
    }
    timerRef.current = window.setTimeout(() => setOpenType(type), OPEN_DELAY_MS)
  }

  const scheduleClose = () => {
    clearTimer()
    timerRef.current = window.setTimeout(() => setOpenType(null), CLOSE_DELAY_MS)
  }

  const handleAccountClick = (accountId: string) => {
    clearTimer()
    setOpenType(null)
    navigate({ to: '/accounts/$accountId', params: { accountId } })
  }

  if (accountGroups.length === 0) return null

  return (
    <div className="space-y-1" aria-label="Accounts">
      {accountGroups.map((group) => {
        const isOpen = openType === group.type
        const containsCurrent = group.accounts.some((account) => account.id === currentAccountId)

        return (
          <Popover
            key={group.type}
            open={isOpen}
            onOpenChange={(next) => {
              clearTimer()
              setOpenType(next ? group.type : null)
            }}
          >
            <PopoverAnchor asChild>
              <button
                type="button"
                aria-label={`${group.label} accounts`}
                aria-expanded={isOpen}
                aria-haspopup="dialog"
                onClick={() => {
                  clearTimer()
                  setOpenType(isOpen ? null : group.type)
                }}
                onMouseEnter={() => scheduleOpen(group.type)}
                onMouseLeave={scheduleClose}
                className={cn(
                  'flex cursor-pointer h-9 w-full items-center justify-center rounded-xl transition-colors duration-200',
                  containsCurrent
                    ? 'sidebar-active-fill'
                    : isOpen
                      ? 'bg-slate-900 text-slate-100'
                      : 'text-slate-400 hover:bg-slate-900 hover:text-slate-100',
                )}
              >
                {ACCOUNT_TYPE_ICONS[group.type]}
              </button>
            </PopoverAnchor>
            <PopoverContent
              side="right"
              align="start"
              sideOffset={10}
              onMouseEnter={clearTimer}
              onMouseLeave={scheduleClose}
              onOpenAutoFocus={(event) => event.preventDefault()}
              className="w-64 border border-slate-800 p-1.5"
            >
              <div className="flex items-center justify-between px-2 pb-1.5 pt-1 text-[10px] text-slate-400">
                <span className="font-semibold uppercase tracking-[0.1em]">{group.label}</span>
                <FinancialValueDisplay value={group.total} className="text-[11px] font-[200] text-slate-300" />
              </div>
              <div className="max-h-80 space-y-0.5 overflow-y-auto">
                {group.accounts.map((account) => {
                  const isSelected = account.id === currentAccountId
                  return (
                    <button
                      key={account.id}
                      type="button"
                      onClick={() => handleAccountClick(account.id)}
                      className={cn(
                        'flex cursor-pointer w-full items-center justify-between gap-4 rounded-lg px-2 py-1.5 text-left transition-colors',
                        isSelected
                          ? 'sidebar-active-fill'
                          : 'text-slate-300 hover:bg-slate-800 hover:text-slate-100',
                      )}
                    >
                      <span className="truncate text-[13px] font-medium">{account.name}</span>
                      <FinancialValueDisplay value={account.current_balance ?? 0} className="shrink-0 text-xs font-[200]" />
                    </button>
                  )
                })}
              </div>
            </PopoverContent>
          </Popover>
        )
      })}
    </div>
  )
}
