import { Link, useNavigate } from '@tanstack/react-router'
import { Calculator, ChartColumn, ChevronDown, Flame, Landmark, Settings, SlidersHorizontal } from 'lucide-react'
import { AccountsRail } from '@/components/accounts/AccountsRail'
import { AccountsSidebar } from '@/components/accounts/AccountsSidebar'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { sortLedgersByRecentUse } from '@/lib/ledgerOrdering'
import { useLedgers } from '@/hooks/useLedgers'
import { useAppStore } from '@/stores/appStore'
import { useEffect, useMemo, useRef, useState } from 'react'
import { FireBudgetLogo } from '@/components/app/FireBudgetLogo'
import {
  SIDEBAR_COLLAPSED_RAIL_WIDTH_CLASS,
  SIDEBAR_EXPANDED_SECTION_HIDE_DELAY_MS,
  SIDEBAR_WIDTH_TRANSITION_EASING,
  SIDEBAR_WIDTH_TRANSITION_MS,
  dispatchSidebarTransitionEnd,
  dispatchSidebarTransitionStart,
} from './sidebar-constants'

const navigation = [
  {
    name: 'Budget',
    to: '/budget',
    icon: <Calculator className="h-6 w-6" />,
  },
  {
    name: 'Reports',
    to: '/reports',
    icon: <ChartColumn className="h-6 w-6" />,
  },
  {
    name: 'All Accounts',
    to: '/accounts/all',
    icon: <Landmark className="h-6 w-6" />,
  },
] as const

export function Sidebar() {
  const navigate = useNavigate()
  const { ledgers } = useLedgers()
  const activeLedgerId = useAppStore((state) => state.activeLedgerId)
  const ledgerLastUsedAt = useAppStore((state) => state.ledgerLastUsedAt)
  const setActiveLedger = useAppStore((state) => state.setActiveLedger)
  const persistedCollapsed = useAppStore((state) => state.preferences.sidebarCollapsed)
  const updatePreference = useAppStore((state) => state.updatePreference)
  const [collapsed, setCollapsed] = useState(persistedCollapsed)
  const [expandedContentVisible, setExpandedContentVisible] = useState(!persistedCollapsed)
  const [showExpandedSections, setShowExpandedSections] = useState(!persistedCollapsed)
  const persistHandleRef = useRef<number | null>(null)
  const persistHandleTypeRef = useRef<'idle' | 'timeout' | null>(null)
  const contentFadeHandleRef = useRef<number | null>(null)
  const sectionsHandleRef = useRef<number | null>(null)
  const expandFrameRef = useRef<number | null>(null)
  const requestIdle = window.requestIdleCallback?.bind(window)
  const cancelIdle = window.cancelIdleCallback?.bind(window)

  const currentLedger = ledgers.find((ledger) => ledger.id === activeLedgerId)
  const otherLedgers = useMemo(
    () => sortLedgersByRecentUse(
      ledgers.filter((ledger) => ledger.id !== currentLedger?.id),
      ledgerLastUsedAt,
    ),
    [currentLedger?.id, ledgerLastUsedAt, ledgers],
  )
  const compactContentLayout = collapsed && !expandedContentVisible

  const clearContentTransitionHandles = () => {
    if (contentFadeHandleRef.current !== null) {
      window.clearTimeout(contentFadeHandleRef.current)
      contentFadeHandleRef.current = null
    }

    if (sectionsHandleRef.current !== null) {
      window.clearTimeout(sectionsHandleRef.current)
      sectionsHandleRef.current = null
    }

    if (expandFrameRef.current !== null) {
      window.cancelAnimationFrame(expandFrameRef.current)
      expandFrameRef.current = null
    }
  }

  useEffect(() => {
    clearContentTransitionHandles()
    setCollapsed(persistedCollapsed)
    setExpandedContentVisible(!persistedCollapsed)
    setShowExpandedSections(!persistedCollapsed)
  }, [persistedCollapsed])

  useEffect(() => {
    return () => {
      clearContentTransitionHandles()

      if (persistHandleRef.current === null) {
        return
      }

      if (persistHandleTypeRef.current === 'idle' && cancelIdle) {
        cancelIdle(persistHandleRef.current)
      } else {
        window.clearTimeout(persistHandleRef.current)
      }
    }
  }, [])

  const handleLedgerSwitch = (ledgerId: string) => {
    setActiveLedger(ledgerId)
    navigate({ to: '/budget' })
  }

  const handleToggleCollapse = () => {
    const nextCollapsed = !collapsed
    setCollapsed(nextCollapsed)
    dispatchSidebarTransitionStart()
    clearContentTransitionHandles()

    if (nextCollapsed) {
      setExpandedContentVisible(false)

      sectionsHandleRef.current = window.setTimeout(() => {
        setShowExpandedSections(false)
        sectionsHandleRef.current = null
      }, SIDEBAR_EXPANDED_SECTION_HIDE_DELAY_MS)
    } else {
      setShowExpandedSections(true)
      expandFrameRef.current = window.requestAnimationFrame(() => {
        setExpandedContentVisible(true)
        expandFrameRef.current = null
      })
    }

    if (persistHandleRef.current !== null) {
      if (persistHandleTypeRef.current === 'idle' && cancelIdle) {
        cancelIdle(persistHandleRef.current)
      } else {
        window.clearTimeout(persistHandleRef.current)
      }
      persistHandleRef.current = null
      persistHandleTypeRef.current = null
    }

    const persistPreference = () => {
      updatePreference('sidebarCollapsed', nextCollapsed)
      persistHandleRef.current = null
      persistHandleTypeRef.current = null
    }

    if (requestIdle) {
      persistHandleTypeRef.current = 'idle'
      persistHandleRef.current = requestIdle(persistPreference, { timeout: 500 })
    } else {
      persistHandleTypeRef.current = 'timeout'
      persistHandleRef.current = window.setTimeout(persistPreference, 120)
    }
  }

  return (
    <TooltipProvider delayDuration={300}>
      <div
        className={cn(
          'relative hidden md:flex md:min-h-0 md:flex-col overflow-visible transition-[width]',
          collapsed ? 'md:w-16 sidebar-collapsed' : 'md:w-72',
        )}
        style={{
          transitionDuration: `${SIDEBAR_WIDTH_TRANSITION_MS}ms`,
          transitionTimingFunction: SIDEBAR_WIDTH_TRANSITION_EASING,
        }}
        onTransitionEnd={(event) => {
          if (event.target !== event.currentTarget || event.propertyName !== 'width') return
          dispatchSidebarTransitionEnd()
        }}
      >
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              onClick={handleToggleCollapse}
              className="absolute left-full top-1/2 z-20 -ml-px flex h-12 w-3 -translate-y-1/2 cursor-pointer items-center justify-center rounded-r-lg rounded-l-none border border-l-0 border-slate-800 bg-gradient-to-b from-slate-900 to-slate-950 text-slate-500 shadow-md shadow-black/20 transition hover:text-slate-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-purple-500 group"
              aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              aria-expanded={!collapsed}
            >
              <span aria-hidden="true" className="flex items-center gap-0.5 text-slate-600 transition-colors group-hover:text-slate-300">
                <span className="h-5 w-px rounded-full bg-current" />
                <span className="h-5 w-px rounded-full bg-current" />
              </span>
            </button>
          </TooltipTrigger>
          <TooltipContent side="right">{collapsed ? 'Expand sidebar' : 'Collapse sidebar'}</TooltipContent>
        </Tooltip>

        <div className="sidebar-bg flex h-full min-h-0 flex-col">
          <div className="min-h-0 flex-1 overflow-y-auto">
            <div className="flex flex-col">
              <div
                className={cn(
                  'border-b border-slate-800 transition-[padding]',
                  compactContentLayout ? 'px-3 py-2' : 'px-4 py-3',
                )}
                style={{
                  transitionDuration: `${SIDEBAR_WIDTH_TRANSITION_MS}ms`,
                  transitionTimingFunction: SIDEBAR_WIDTH_TRANSITION_EASING,
                }}
              >
                <div className={cn(compactContentLayout && `mx-auto ${SIDEBAR_COLLAPSED_RAIL_WIDTH_CLASS}`)}>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        variant="ghost"
                        className={cn(
                          'relative gap-0 rounded-xl text-left transition-all duration-200 group hover:bg-slate-900',
                          // The 40px logo is wider than the collapsed rail, so let it (and its shadow) overflow there.
                          compactContentLayout ? 'h-14 w-full justify-center overflow-visible px-0' : '-mx-1 h-14 w-full justify-start gap-4 overflow-hidden pl-3 pr-1',
                        )}
                      >
                        <FireBudgetLogo size="sm" className="transition-all group-hover:scale-105 group-hover:shadow-purple-500/40" />
                        <div
                          aria-hidden={!expandedContentVisible}
                          className={cn(
                            'min-w-0 items-center overflow-hidden transition-opacity duration-150 ease-out',
                            expandedContentVisible ? 'flex min-w-0 flex-1 opacity-100' : 'pointer-events-none absolute opacity-0',
                            compactContentLayout && 'hidden',
                          )}
                        >
                          <div className="min-w-0 flex flex-1 flex-col items-start">
                            <span
                              className="block min-w-0 max-w-full overflow-hidden text-ellipsis whitespace-nowrap text-left font-semibold text-lg leading-tight tracking-tight text-slate-50"
                              style={{ fontFamily: 'Outfit Variable, Outfit, system-ui, sans-serif' }}
                            >
                              {currentLedger?.name || 'FireBudget'}
                            </span>
                          </div>
                          <ChevronDown className="h-4 w-4 flex-shrink-0 text-slate-500 transition-colors group-hover:text-purple-500" />
                        </div>
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent
                      align="end"
                      side="bottom"
                      alignOffset={-8}
                      className="w-56 bg-slate-900 border-slate-700 shadow-xl shadow-black/40"
                    >
                      {currentLedger ? (
                        <DropdownMenuItem
                          onClick={() => navigate({ to: '/budget' })}
                          className="hover:bg-slate-800 bg-purple-950 text-purple-300 transition-colors cursor-pointer"
                        >
                          <span>{currentLedger.name}</span>
                        </DropdownMenuItem>
                      ) : null}
                      {otherLedgers.map((ledger) => (
                        <DropdownMenuItem
                          key={ledger.id}
                          onClick={() => handleLedgerSwitch(ledger.id)}
                          className="hover:bg-slate-800 text-slate-200 transition-colors cursor-pointer"
                        >
                          <span>{ledger.name}</span>
                        </DropdownMenuItem>
                      ))}
                      <DropdownMenuSeparator className="bg-slate-700" />
                      {currentLedger ? (
                        <DropdownMenuItem
                          onClick={() => navigate({ to: '/budget/settings' })}
                          className="hover:bg-slate-800 text-slate-400 transition-colors cursor-pointer"
                        >
                          <div className="flex items-center justify-between w-full">
                            <span className="text-sm">Budget Settings</span>
                            <SlidersHorizontal className="h-4 w-4" />
                          </div>
                        </DropdownMenuItem>
                      ) : null}
                      <DropdownMenuItem
                        onClick={() => navigate({ to: '/budgets' })}
                        className="hover:bg-slate-800 text-slate-400 transition-colors cursor-pointer"
                      >
                        <div className="flex items-center justify-between w-full">
                          <span className="text-sm">Manage Budgets</span>
                          <Flame className="h-4 w-4" />
                        </div>
                      </DropdownMenuItem>
                      <DropdownMenuSeparator className="bg-slate-700" />
                      <DropdownMenuItem
                        onClick={() => navigate({ to: '/settings' })}
                        className="hover:bg-slate-800 text-slate-400 transition-colors cursor-pointer"
                      >
                        <div className="flex items-center justify-between w-full">
                          <span className="text-sm">App Settings</span>
                          <Settings className="h-4 w-4" />
                        </div>
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              </div>

              <div
                className={cn(
                  'flex flex-col space-y-4 transition-[padding]',
                  compactContentLayout ? 'px-3 py-2' : 'p-4',
                )}
                style={{
                  transitionDuration: `${SIDEBAR_WIDTH_TRANSITION_MS}ms`,
                  transitionTimingFunction: SIDEBAR_WIDTH_TRANSITION_EASING,
                }}
              >
                <nav className={cn('space-y-1', compactContentLayout && `mx-auto ${SIDEBAR_COLLAPSED_RAIL_WIDTH_CLASS}`)}>
                  {navigation.map((item) => {
                    const link = (
                      <Link
                        key={item.name}
                        to={item.to}
                        className={cn('sidebar-item relative', compactContentLayout && 'h-9 w-full justify-center px-0')}
                        activeProps={{
                          className: 'sidebar-item-active',
                        }}
                        activeOptions={{
                          exact: !item.to.includes('/accounts'),
                        }}
                      >
                        <div
                          className="flex h-5 w-5 items-center justify-center transition-colors opacity-70 group-hover:opacity-100"
                        >
                          {item.icon}
                        </div>
                        <span
                          aria-hidden={!expandedContentVisible}
                          className={cn(
                            'overflow-hidden whitespace-nowrap transition-opacity',
                            'duration-150 ease-out',
                            expandedContentVisible ? 'ml-3 opacity-100' : 'pointer-events-none absolute opacity-0',
                            compactContentLayout && 'hidden',
                          )}
                        >
                          {item.name}
                        </span>
                      </Link>
                    )

                    if (collapsed) {
                      return (
                        <Tooltip key={item.name}>
                          <TooltipTrigger asChild>{link}</TooltipTrigger>
                          <TooltipContent side="right">{item.name}</TooltipContent>
                        </Tooltip>
                      )
                    }

                    return link
                  })}
                </nav>

                {compactContentLayout && (
                  <div className={cn('mx-auto space-y-1', SIDEBAR_COLLAPSED_RAIL_WIDTH_CLASS)}>
                    <div className="mb-2 border-t border-slate-800" />
                    <AccountsRail />
                  </div>
                )}

                <div
                  aria-hidden={!showExpandedSections}
                  className={cn(
                    showExpandedSections ? 'block' : 'pointer-events-none hidden',
                  )}
                >
                    <div
                      className={cn(
                        'transition-opacity',
                        'duration-100 ease-[cubic-bezier(0.05,0.7,0.1,1)]',
                        expandedContentVisible ? 'opacity-100' : 'pointer-events-none opacity-0',
                      )}
                    >
                    <div className="border-t border-slate-800" />
                    <div className="pt-2">
                      <AccountsSidebar />
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </TooltipProvider>
  )
}
