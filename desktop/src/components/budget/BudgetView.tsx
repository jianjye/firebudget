import { useEffect, useLayoutEffect, useState } from 'react'
import { Card, CardContent } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { ErrorMessage } from '@/components/ui/error-states'
import { MultiMonthSelector } from './MultiMonthSelector'
import { BudgetDataTable, getBudgetTableMinWidth } from './datatable/BudgetDataTable'
import { HiddenCategoriesModal } from './HiddenCategoriesModal'
import { CategoryGroupCreatePopover } from './CategoryGroupCreatePopover'
import { useAppStore } from '@/stores/appStore'
import { useBudgetData } from '@/hooks/useBudgets'
import { useCategoryGroups } from '@/hooks/useCategories'
import { formatAmount as formatAmountFn, formatCurrency as formatCurrencyFn } from '@/lib/formatters'
import { useLedgerFormat } from '@/hooks/useLedgerFormat'
import { useMainScrollElement } from '@/components/layout/MainScrollContext'
import { cn } from '@/lib/utils'
import { BUDGET_MONTH_VIEWS, type BudgetMonthView } from '@/lib/budgetMonthRange'

// The table's border sits inside the measured page width.
const TABLE_BORDER_WIDTH = 2

/** Whether a `sticky top-0` element is currently pinned to the top of the page's scroller. */
function useIsStuckToTop<T extends HTMLElement>() {
  const scroller = useMainScrollElement()
  const [element, setElement] = useState<T | null>(null)
  const [isStuck, setIsStuck] = useState(false)

  useEffect(() => {
    if (!scroller || !element) return

    const update = () => {
      setIsStuck(scroller.scrollTop > 0 && element.getBoundingClientRect().top <= scroller.getBoundingClientRect().top)
    }
    update()

    scroller.addEventListener('scroll', update, { passive: true })
    window.addEventListener('resize', update)
    return () => {
      scroller.removeEventListener('scroll', update)
      window.removeEventListener('resize', update)
    }
  }, [element, scroller])

  return [setElement, isStuck] as const
}

/** Width of an element, or 0 until it has been measured. */
function useElementWidth<T extends HTMLElement>() {
  const [element, setElement] = useState<T | null>(null)
  const [width, setWidth] = useState(0)

  // Measured before paint, so a view too wide for the window is never drawn first.
  useLayoutEffect(() => {
    if (!element) return

    const updateWidth = () => setWidth(element.clientWidth)
    updateWidth()

    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(updateWidth)
    observer.observe(element)
    return () => observer.disconnect()
  }, [element])

  return [setElement, width] as const
}

export function BudgetView() {
  const [showHiddenModal, setShowHiddenModal] = useState(false)
  const { currency: ledgerCurrency, numberFormat } = useLedgerFormat()
  const selectedMonth = useAppStore((state) => state.currentMonth)
  const selectedYear = useAppStore((state) => state.currentYear)
  const preferredMonthView = useAppStore((state) => state.preferences.budgetMonthView)
  const setCurrentPeriod = useAppStore((state) => state.setCurrentPeriod)
  const updatePreference = useAppStore((state) => state.updatePreference)

  // A view the window cannot fit falls back to the widest one that does, without changing the
  // saved preference, so widening the window brings it back. Unmeasured (0) means no limit.
  const [setPageElement, pageWidth] = useElementWidth<HTMLDivElement>()
  const maxMonthView = pageWidth === 0
    ? BUDGET_MONTH_VIEWS[BUDGET_MONTH_VIEWS.length - 1]
    : [...BUDGET_MONTH_VIEWS].reverse().find((view) => view <= 1 || getBudgetTableMinWidth(view) + TABLE_BORDER_WIDTH <= pageWidth) ?? 1
  const monthView = Math.min(preferredMonthView, maxMonthView) as BudgetMonthView

  const [setMonthBarElement, isMonthBarStuck] = useIsStuckToTop<HTMLDivElement>()

  const { groups: categoryGroups = [], isLoading: categoriesLoading } = useCategoryGroups(true)

  const {
    budgetSummaries,
    isLoading: budgetLoading,
    loadingMonths,
    hasError: budgetLoadFailed,
  } = useBudgetData({
    year: selectedYear,
    month: selectedMonth,
    monthView,
    categoryGroups,
    enabled: true,
  })

  useEffect(() => {
    const handleOpenHiddenModal = () => setShowHiddenModal(true)
    window.addEventListener('openHiddenModal', handleOpenHiddenModal)
    return () => window.removeEventListener('openHiddenModal', handleOpenHiddenModal)
  }, [])

  const handleMonthChange = (year: number, month: number) => {
    setCurrentPeriod(month, year)
  }

  const handleMonthViewChange = (view: number) => {
    updatePreference('budgetMonthView', view as BudgetMonthView)
  }

  const formatCurrency = (amount: number) => formatCurrencyFn(amount, ledgerCurrency, numberFormat)
  const formatAmount = (amount: number) => formatAmountFn(amount, numberFormat)

  if (categoriesLoading) {
    return (
      <div className="flex justify-center items-center p-12">
        <div className="flex items-center gap-3">
          <div className="w-6 h-6 border-2 border-purple-800 border-t-purple-500 rounded-full animate-spin" />
          <span className="text-slate-400">Loading budget interface...</span>
        </div>
      </div>
    )
  }

  return (
    <div ref={setPageElement} className="space-y-4">
      <div className="page-header px-6 pt-5 pb-4">
        <h1 className="text-2xl font-semibold text-slate-50 tracking-tight" style={{ fontFamily: 'Outfit Variable, Outfit, system-ui, sans-serif' }}>
          Budget
        </h1>
        <p className="text-sm text-slate-400 mt-1">Plan your spending and track your progress</p>
      </div>

      {/* Stays at the top of the page while the categories scroll underneath. */}
      <div
        ref={setMonthBarElement}
        className={cn(
          'sticky top-0 z-30 flex min-h-14 items-center rounded-xl border border-slate-700 bg-slate-900/95 px-6 py-2 backdrop-blur transition-shadow',
          isMonthBarStuck && 'shadow-xl shadow-black/60',
        )}
      >
        <MultiMonthSelector
          selectedYear={selectedYear}
          selectedMonth={selectedMonth}
          monthView={monthView}
          maxMonthView={maxMonthView}
          onChange={handleMonthChange}
          onMonthViewChange={handleMonthViewChange}
        />
      </div>

      {/* Never fall back to placeholder zeros when the months failed to load. */}
      {budgetLoadFailed && (
        <ErrorMessage error="Could not load the budget for these months. Try another month, or reopen the budget." />
      )}

      {!budgetLoading && (!budgetSummaries || budgetSummaries.length === 0) && (
        <Card className="border bg-slate-800">
          <CardContent className="text-center p-8">
            <p className="text-slate-400 mb-4">
              Budget data will appear automatically as you create transactions for{' '}
              {new Date(selectedYear, selectedMonth - 1).toLocaleDateString('en-US', {
                month: 'long',
                year: 'numeric',
              })}
            </p>
            <p className="text-slate-500 text-sm">
              Budget entries are now created automatically when needed. Create transactions or set budget amounts to get started.
            </p>
          </CardContent>
        </Card>
      )}

      {!budgetLoadFailed && categoryGroups.length > 0 && budgetSummaries.length > 0 && (
        <BudgetDataTable
          categoryGroups={categoryGroups}
          budgetSummaries={budgetSummaries}
          formatCurrency={formatCurrency}
          formatAmount={formatAmount}
          enableDragDrop={true}
          loadingMonths={loadingMonths}
        />
      )}

      {categoryGroups.length === 0 && (
        <Card className="border bg-slate-800">
          <CardContent className="text-center p-8">
            <p className="text-slate-400">No categories found</p>
            <p className="text-sm text-slate-500 mt-2">
              Create category groups and categories first to start budgeting
            </p>
            <div className="flex flex-col items-center gap-3 mt-4">
              <CategoryGroupCreatePopover />
              <Button
                variant="outline"
                onClick={() => window.dispatchEvent(new CustomEvent('openHiddenModal'))}
              >
                Review hidden categories
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      <HiddenCategoriesModal
        isOpen={showHiddenModal}
        onClose={() => setShowHiddenModal(false)}
        year={selectedYear}
        month={selectedMonth}
        categoryGroups={categoryGroups}
      />
    </div>
  )
}
