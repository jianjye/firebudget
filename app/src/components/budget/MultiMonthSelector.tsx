import { Fragment, useCallback, useState, type ReactNode } from 'react'
import { CalendarRange, ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { useMonthNavigationShortcuts } from '@/hooks/useMonthNavigationShortcuts'
import { BUDGET_MONTH_VIEWS, getMonthPageSize, getVisibleMonths, shiftMonth } from '@/lib/budgetMonthRange'

interface MultiMonthSelectorProps {
  selectedYear: number
  selectedMonth: number
  monthView: number
  onChange: (year: number, month: number) => void
  onMonthViewChange: (monthView: number) => void
  showViewSelector?: boolean
  /** Largest view the window has room for; wider views are shown disabled. */
  maxMonthView?: number
}

interface StepButtonProps {
  label: string
  shortcut: string
  onClick: () => void
  className: string
  children: ReactNode
}

function StepButton({ label, shortcut, onClick, className, children }: StepButtonProps) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button variant="outline" size="sm" onClick={onClick} aria-label={label} className={className}>
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom" className="flex items-center gap-2">
        {label}
        <kbd className="rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 font-sans text-xs text-slate-300">
          {shortcut}
        </kbd>
      </TooltipContent>
    </Tooltip>
  )
}

export function MultiMonthSelector({
  selectedYear,
  selectedMonth,
  monthView,
  onChange,
  onMonthViewChange,
  showViewSelector = true,
  maxMonthView = Number.POSITIVE_INFINITY,
}: MultiMonthSelectorProps) {
  const [pickerOpen, setPickerOpen] = useState(false)
  const [pickerYear, setPickerYear] = useState(selectedYear)

  const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

  const stepMonths = useCallback((delta: number) => {
    const shifted = shiftMonth(selectedYear, selectedMonth, delta)
    onChange(shifted.year, shifted.month)
  }, [onChange, selectedMonth, selectedYear])

  const pageSize = getMonthPageSize(monthView)

  useMonthNavigationShortcuts(stepMonths, pageSize)

  const goToCurrentMonth = () => {
    const now = new Date()
    onChange(now.getFullYear(), now.getMonth() + 1)
  }

  const getMonthRangeDisplay = () => {
    const visibleMonths = getVisibleMonths(selectedYear, selectedMonth, monthView)
    const [startYear, startMonth] = visibleMonths[0]
    const [endYear, endMonth] = visibleMonths[visibleMonths.length - 1]

    if (visibleMonths.length === 1) return `${monthNames[startMonth - 1]} ${startYear}`
    if (startYear === endYear) return `${monthNames[startMonth - 1]} - ${monthNames[endMonth - 1]} ${startYear}`
    return `${monthNames[startMonth - 1]} ${startYear} - ${monthNames[endMonth - 1]} ${endYear}`
  }

  return (
    <TooltipProvider delayDuration={300}>
    <div className={`flex flex-wrap items-center gap-x-4 gap-y-2 ${showViewSelector ? 'justify-between w-full' : ''}`}>
      {showViewSelector && (
        <div className="flex items-center gap-2">
          <CalendarRange className="w-4 h-4 text-slate-400" />
          <Tabs value={String(monthView)} onValueChange={(value) => onMonthViewChange(Number(value))}>
            <TabsList>
              {BUDGET_MONTH_VIEWS.map((view) => {
                const isUnavailable = view > maxMonthView
                const trigger = (
                  <TabsTrigger
                    value={String(view)}
                    disabled={isUnavailable}
                    className="text-xs"
                    // A mouse click should not leave focus on the tab, where the arrow keys switch
                    // views instead of months. Keyboard activation (detail 0) keeps its focus.
                    onClick={(event) => {
                      if (event.detail > 0) event.currentTarget.blur()
                    }}
                  >
                    {view === 1 ? '1 Month' : `${view} Months`}
                  </TabsTrigger>
                )

                if (!isUnavailable) return <Fragment key={view}>{trigger}</Fragment>

                // A disabled button gets no pointer events, so the tooltip hangs off a wrapper.
                return (
                  <Tooltip key={view}>
                    <TooltipTrigger asChild>
                      <span className="inline-flex cursor-not-allowed">{trigger}</span>
                    </TooltipTrigger>
                    <TooltipContent side="bottom">
                      Widen the window to fit {view} months side by side
                    </TooltipContent>
                  </Tooltip>
                )
              })}
            </TabsList>
          </Tabs>
        </div>
      )}

      <div className="flex items-center gap-4">
        <Button variant="outline" size="sm" onClick={goToCurrentMonth}>
          This Month
        </Button>

        <div className="flex">
          <StepButton label={`Back ${pageSize} months`} shortcut="⇧ ←" onClick={() => stepMonths(-pageSize)} className="rounded-r-none px-2 hover:z-10">
            <ChevronsLeft className="h-4 w-4" />
          </StepButton>
          <StepButton label="Previous month" shortcut="←" onClick={() => stepMonths(-1)} className="-ml-px rounded-none px-2 hover:z-10">
            <ChevronLeft className="h-4 w-4" />
          </StepButton>

          <Popover
            open={pickerOpen}
            onOpenChange={(open) => {
              setPickerOpen(open)
              if (open) setPickerYear(selectedYear)
            }}
          >
            <PopoverTrigger asChild>
              <Button variant="outline" size="sm" className={`-ml-px rounded-none px-0 font-semibold tabular-nums hover:z-10 ${monthView === 1 ? 'w-[104px]' : 'w-[184px]'}`}>
                {getMonthRangeDisplay()}
              </Button>
            </PopoverTrigger>
            <PopoverContent className="w-[280px] p-3" align="center">
              <div className="flex items-center justify-between mb-3">
                <Button variant="ghost" size="icon" onClick={() => setPickerYear((year) => year - 1)} className="h-8 w-8 hover:bg-slate-800">
                  <ChevronLeft className="h-4 w-4" />
                </Button>
                <span className="text-sm font-semibold text-slate-100">{pickerYear}</span>
                <Button variant="ghost" size="icon" onClick={() => setPickerYear((year) => year + 1)} className="h-8 w-8 hover:bg-slate-800">
                  <ChevronRight className="h-4 w-4" />
                </Button>
              </div>
              <div className="grid grid-cols-3 gap-1.5">
                {monthNames.map((name, index) => {
                  const month = index + 1
                  const now = new Date()
                  const isSelected = pickerYear === selectedYear && month === selectedMonth
                  const isCurrent = pickerYear === now.getFullYear() && month === now.getMonth() + 1
                  return (
                    <Button
                      key={month}
                      variant={isSelected ? 'default' : 'ghost'}
                      size="sm"
                      onClick={() => {
                        setPickerOpen(false)
                        requestAnimationFrame(() => onChange(pickerYear, month))
                      }}
                      className={`h-9 text-xs font-medium hover:bg-slate-800 cursor-pointer ${
                        isSelected ? 'bg-purple-700 text-white shadow-sm shadow-purple-950 hover:bg-purple-600' : ''
                      } ${
                        isCurrent && !isSelected ? 'ring-1 ring-pink-500 text-pink-400' : ''
                      }`}
                    >
                      {name}
                    </Button>
                  )
                })}
              </div>
            </PopoverContent>
          </Popover>

          <StepButton label="Next month" shortcut="→" onClick={() => stepMonths(1)} className="-ml-px rounded-none px-2 hover:z-10">
            <ChevronRight className="h-4 w-4" />
          </StepButton>
          <StepButton label={`Forward ${pageSize} months`} shortcut="⇧ →" onClick={() => stepMonths(pageSize)} className="-ml-px rounded-l-none px-2 hover:z-10">
            <ChevronsRight className="h-4 w-4" />
          </StepButton>
        </div>
      </div>
    </div>
    </TooltipProvider>
  )
}
