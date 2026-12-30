import { memo, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import {
  type ColumnDef,
  flexRender,
  getCoreRowModel,
  type HeaderGroup,
  useReactTable,
  type Column,
  type ColumnSizingInfoState,
  type ColumnSizingState,
  type OnChangeFn,
  type Row,
} from '@tanstack/react-table'
import { EyeOff } from 'lucide-react'
import { FinancialValueDisplay } from '@/components/ui/financial-value-display'
import { useCategoryMutations } from '@/hooks/useCategories'
import { useBudgetMutations } from '@/hooks/useBudgets'
import { getAffectedCellKeys } from '@/lib/budget-utils'
import { cn } from '@/lib/utils'
import type { BudgetSummary, BulkBudgetResult, CategoryGroup, MonthSummaryStats } from '@/types'
import { BulkBudgetAssignmentPopover } from '../BulkBudgetAssignmentPopover'
import { CategoryCreatePopover } from '../CategoryCreatePopover'
import { CategoryGroupCreatePopover } from '../CategoryGroupCreatePopover'
import { CategoryNameEditor } from '../CategoryNameEditor'
import { BudgetCellEditable } from './BudgetCellEditable'
import { DraggableTableRow } from './DraggableTableRow'
import { getBudgetData, getGroupWithCategories, isValidDrop, transformBudgetData, type BudgetTableRow } from './BudgetTableTransform'
import { getBudgetTableRowClass } from './BudgetTableRowStyles'

class DragOperationQueue {
  private queue: Array<{
    id: string
    operation: () => Promise<void>
    onSuccess?: () => void
    onError?: (error: Error) => void
  }> = []

  private isProcessing = false

  async enqueue(categoryId: string, operation: () => Promise<void>, onSuccess?: () => void, onError?: (error: Error) => void): Promise<void> {
    return new Promise((resolve, reject) => {
      this.queue = this.queue.filter((item) => item.id !== categoryId)
      this.queue.push({
        id: categoryId,
        operation: async () => {
          try {
            await operation()
            onSuccess?.()
            resolve()
          } catch (error) {
            onError?.(error as Error)
            reject(error)
          }
        },
      })
      this.processNext()
    })
  }

  private async processNext() {
    if (this.isProcessing || this.queue.length === 0) return
    this.isProcessing = true
    const item = this.queue.shift()!
    await item.operation()
    this.isProcessing = false
    this.processNext()
  }
}

interface BudgetDataTableProps {
  categoryGroups: CategoryGroup[]
  budgetSummaries: BudgetSummary[]
  formatCurrency: (amount: number) => string
  formatAmount: (amount: number) => string
  enableDragDrop?: boolean
  loadingMonths?: Array<[number, number]>
}

type DropTarget = {
  index: number
  side: 'top' | 'bottom'
}

const BUDGET_GRID_STYLE = {
  gridTemplateColumns: 'var(--budget-grid-columns)',
} as const

const BUDGET_GRID_VARIABLE_STYLE = (gridTemplateColumns: string) => ({ '--budget-grid-columns': gridTemplateColumns }) as CSSProperties

const BUDGET_CATEGORY_COLUMN_MIN_WIDTH = 200
const BUDGET_MONTH_COLUMN_MIN_WIDTH = 220

/** Narrowest table that shows `monthCount` months without scrolling sideways. */
export function getBudgetTableMinWidth(monthCount: number) {
  return BUDGET_CATEGORY_COLUMN_MIN_WIDTH + monthCount * BUDGET_MONTH_COLUMN_MIN_WIDTH
}

interface StaticBudgetRowProps {
  row: Row<BudgetTableRow>
  renderVersion: unknown
  categoryIndex: number
}

interface BudgetHeaderRowProps {
  headerGroup: HeaderGroup<BudgetTableRow>
  renderVersion: unknown
  resizingColumnId: string | false
}

const BudgetHeaderRow = memo(function BudgetHeaderRow({
  headerGroup,
  renderVersion: _renderVersion,
  resizingColumnId,
}: BudgetHeaderRowProps) {
  return (
    <div
      role="row"
      className="grid bg-slate-900 border-b border-slate-700"
      style={BUDGET_GRID_STYLE}
    >
      {headerGroup.headers.map((header, index, headers) => {
        const isMonthColumn = header.id.startsWith('month-')
        const canResize = header.column.getCanResize() && index < headers.length - 1
        const resizeLabel = `Resize ${header.id === 'category' ? 'category' : header.id.replace('month-', '')} column`

        return (
          <div
            role="columnheader"
            key={header.id}
            className={`relative group flex min-w-0 overflow-hidden items-stretch py-2 text-slate-400 ${
              isMonthColumn ? 'border-l border-slate-700 px-0' : 'px-3'
            }`}
          >
            <div className={`min-w-0 w-full overflow-hidden ${isMonthColumn ? '' : 'pr-2'}`}>
              {header.isPlaceholder ? null : flexRender(header.column.columnDef.header, header.getContext())}
            </div>
            {canResize && (
              <div
                role="separator"
                aria-orientation="vertical"
                aria-label={resizeLabel}
                onMouseDown={(event) => {
                  event.preventDefault()
                  header.getResizeHandler()(event)
                }}
                onTouchStart={header.getResizeHandler()}
                className="absolute right-0 top-0 z-10 flex h-full w-3 cursor-col-resize select-none touch-none items-center justify-end"
              >
                <div
                  className={`h-4 w-px rounded-full transition-colors ${
                    resizingColumnId === header.column.id
                      ? 'bg-purple-500 shadow-[0_0_0_1px_rgba(168,85,247,0.18)]'
                      : 'bg-slate-600 group-hover:bg-slate-300'
                  }`}
                />
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}, (previousProps, nextProps) => (
  previousProps.renderVersion === nextProps.renderVersion &&
  previousProps.resizingColumnId === nextProps.resizingColumnId &&
  previousProps.headerGroup.id === nextProps.headerGroup.id &&
  previousProps.headerGroup.headers.length === nextProps.headerGroup.headers.length &&
  previousProps.headerGroup.headers.every((header, index) => header.id === nextProps.headerGroup.headers[index]?.id)
))

const StaticBudgetRow = memo(function StaticBudgetRow({
  row,
  renderVersion: _renderVersion,
  categoryIndex,
}: StaticBudgetRowProps) {
  const rowData = row.original as BudgetTableRow
  const isHidden = (rowData.type === 'group' && rowData.group?.is_hidden) ||
    (rowData.type === 'category' && rowData.category?.is_hidden)

  return (
    <div
      role="row"
      data-state={row.getIsSelected() && 'selected'}
      style={BUDGET_GRID_STYLE}
      className={getBudgetTableRowClass({ rowData, categoryIndex, isHidden })}
    >
      {row.getVisibleCells().map((cell) => {
        const isMonthColumn = cell.column.id.startsWith('month-')
        return (
          <div
            role="cell"
            key={cell.id}
            className={`flex min-w-0 items-center overflow-hidden py-1.5 ${isMonthColumn ? 'border-l border-slate-700 px-0' : 'px-3'}`}
          >
            {flexRender(cell.column.columnDef.cell, cell.getContext())}
          </div>
        )
      })}
    </div>
  )
}, (previousProps, nextProps) => (
  previousProps.renderVersion === nextProps.renderVersion &&
  previousProps.row.id === nextProps.row.id &&
  previousProps.row.index === nextProps.row.index &&
  previousProps.row.original === nextProps.row.original &&
  previousProps.categoryIndex === nextProps.categoryIndex
))

function buildGridTemplateColumns(columns: Array<Column<BudgetTableRow, unknown>>): string {
  return columns.map((column) => `${column.getSize()}px`).join(' ')
}

interface ColumnConstraint {
  size: number
  min: number
  max: number
}

function resolveColumnSizingState(
  updater: Parameters<OnChangeFn<ColumnSizingState>>[0],
  current: ColumnSizingState,
): ColumnSizingState {
  return typeof updater === 'function' ? updater(current) : updater
}

function getResolvedColumnWidth(
  columnId: string,
  sizing: ColumnSizingState,
  constraints: Record<string, ColumnConstraint>,
): number {
  return sizing[columnId] ?? constraints[columnId]?.size ?? 0
}

function sanitizeColumnSizing(
  sizing: ColumnSizingState,
  constraints: Record<string, ColumnConstraint>,
): ColumnSizingState {
  return Object.fromEntries(
    Object.entries(sizing).filter(([columnId, width]) => {
      const constraint = constraints[columnId]
      return constraint && Math.round(width) !== Math.round(constraint.size)
    }),
  )
}

function mergePreservedColumnSizing(
  nextSizing: ColumnSizingState,
  previousSizing: ColumnSizingState,
  constraints: Record<string, ColumnConstraint>,
): ColumnSizingState {
  return {
    ...Object.fromEntries(
      Object.entries(previousSizing).filter(([columnId]) => !constraints[columnId]),
    ),
    ...nextSizing,
  }
}

function areColumnSizingStatesEqual(a: ColumnSizingState, b: ColumnSizingState): boolean {
  const aEntries = Object.entries(a).sort(([left], [right]) => left.localeCompare(right))
  const bEntries = Object.entries(b).sort(([left], [right]) => left.localeCompare(right))

  if (aEntries.length !== bEntries.length) return false

  return aEntries.every(([key, value], index) => {
    const [otherKey, otherValue] = bEntries[index]
    return key === otherKey && Math.round(value) === Math.round(otherValue)
  })
}

function distributeWidthDeltaEvenly(
  widths: Record<string, number>,
  columnIds: string[],
  constraints: Record<string, ColumnConstraint>,
  delta: number,
  mode: 'grow' | 'shrink',
) {
  const epsilon = 0.25
  let remaining = delta

  while (remaining > epsilon) {
    const eligibleColumnIds = columnIds.filter((columnId) => {
      const constraint = constraints[columnId]
      if (!constraint) return false

      return mode === 'grow'
        ? widths[columnId] + epsilon < constraint.max
        : widths[columnId] - epsilon > constraint.min
    })

    if (eligibleColumnIds.length === 0) {
      break
    }

    const targetShare = remaining / eligibleColumnIds.length
    let appliedDelta = 0

    for (const columnId of eligibleColumnIds) {
      const constraint = constraints[columnId]
      const availableDelta = mode === 'grow'
        ? (Number.isFinite(constraint.max) ? constraint.max - widths[columnId] : targetShare)
        : widths[columnId] - constraint.min

      if (availableDelta <= 0) continue

      const columnDelta = Math.min(targetShare, availableDelta)
      widths[columnId] += mode === 'grow' ? columnDelta : -columnDelta
      appliedDelta += columnDelta
    }

    if (appliedDelta <= epsilon) {
      break
    }

    remaining -= appliedDelta
  }
}

interface MonthSummaryStatsMap {
  [monthKey: string]: MonthSummaryStats
}

function MonthlyStatsDisplay({
  value,
  isStale,
  label,
  formatCurrency,
  className = '',
}: {
  value: number
  isStale: boolean
  label: string
  formatCurrency: (amount: number) => string
  className?: string
}) {
  return (
    <div className={cn('flex min-w-0 items-center justify-center gap-2 overflow-hidden', className)}>
      <span className="min-w-0 truncate flex-shrink">{label}:</span>
      <span className={cn('font-mono tabular-nums font-extralight text-slate-300 flex-shrink-0', isStale && 'animate-pulse opacity-70')}>
        {formatCurrency(value)}
      </span>
    </div>
  )
}

function MonthlyStatsWithStaleIndicators({
  monthStats,
  formatCurrency,
  prevMonthName,
  monthName,
  isStale = false,
}: {
  year: number
  month: number
  monthStats?: MonthSummaryStats
  formatCurrency: (amount: number) => string
  prevMonthName: string
  monthName: string
  isStale?: boolean
}) {
  const availableToBudget = monthStats?.available_to_budget ?? 0
  const incomeThisMonth = monthStats?.income_this_month ?? 0
  const totalBudgeted = monthStats?.total_budgeted ?? 0
  const overspentLastMonth = monthStats?.overspent_last_month ?? 0
  const notBudgetedLastMonth = monthStats?.not_budgeted_last_month ?? 0

  return (
    <>
      <div className="mb-3">
        <FinancialValueDisplay
          value={availableToBudget}
          className={cn('text-lg font-normal', isStale && 'animate-pulse opacity-70')}
        />
        <div className="text-xs text-slate-400">Available to Budget</div>
      </div>

      <div className="space-y-0.5 text-xs text-slate-400 mb-4 px-4">
        <MonthlyStatsDisplay value={notBudgetedLastMonth} isStale={isStale} label={`Not Budgeted in ${prevMonthName}`} formatCurrency={formatCurrency} />
        <MonthlyStatsDisplay value={overspentLastMonth} isStale={isStale} label={`Overspent in ${prevMonthName}`} formatCurrency={formatCurrency} />
        <MonthlyStatsDisplay value={incomeThisMonth} isStale={isStale} label={`Income for ${monthName}`} formatCurrency={formatCurrency} />
        <MonthlyStatsDisplay value={totalBudgeted} isStale={isStale} label={`Budgeted in ${monthName}`} formatCurrency={formatCurrency} />
      </div>
    </>
  )
}

function BudgetCategoryHeader() {
  return (
    <div className="flex items-end h-full">
      <span className="text-[10px] uppercase tracking-[0.08em] text-slate-400 font-medium">Category Group</span>
      <CategoryGroupCreatePopover />
    </div>
  )
}

function BudgetMonthHeader({
  summary,
  monthName,
  prevMonthName,
  displayStats,
  shouldShowLoading,
  formatCurrency,
  formatAmount,
  onBulkUpdate,
}: {
  summary: BudgetSummary
  monthName: string
  prevMonthName: string
  displayStats: MonthSummaryStats
  shouldShowLoading: boolean
  formatCurrency: (amount: number) => string
  formatAmount: (amount: number) => string
  onBulkUpdate?: (result: BulkBudgetResult) => void
}) {
  return (
    <div className="text-center relative overflow-hidden">
      <div className="min-w-0 text-lg font-bold text-slate-100 relative flex items-center justify-center gap-2 overflow-hidden">
        <span className="truncate">{monthName.toUpperCase()} {summary.year}</span>
        <BulkBudgetAssignmentPopover year={summary.year} month={summary.month} onBulkUpdate={onBulkUpdate} />
      </div>

      {!shouldShowLoading ? (
        <MonthlyStatsWithStaleIndicators
          year={summary.year}
          month={summary.month}
          monthStats={displayStats}
          formatCurrency={formatCurrency}
          prevMonthName={prevMonthName}
          monthName={monthName}
        />
      ) : (
        <>
          <div className="mb-3">
            <div className="h-6 bg-slate-700 animate-pulse rounded w-24 mx-auto mb-1" />
            <div className="text-xs text-slate-400">Available to Budget</div>
          </div>
          <div className="space-y-0.5 text-xs text-slate-400 mb-4 px-4">
            {['Not Budgeted', 'Overspent', 'Income', 'Budgeted'].map((label) => (
              <div key={label} className="flex items-center justify-center gap-2">
                <span className="flex-shrink-0">{label}</span>
                <div className="h-4 bg-slate-700 animate-pulse rounded w-16" />
              </div>
            ))}
          </div>
        </>
      )}

      <div className="px-1 grid grid-cols-3 gap-0.5 text-right">
        <div className="min-w-0 overflow-hidden">
          <div className="text-[10px] uppercase tracking-[0.08em] text-slate-400 font-medium pb-1">Budgeted</div>
          {!shouldShowLoading ? <div className="truncate font-mono tabular-nums font-extralight text-slate-200 text-xs pb-1">{formatAmount(summary.total_budgeted)}</div> : <div className="h-5 bg-slate-700 animate-pulse rounded mb-1" />}
        </div>
        <div className="min-w-0 overflow-hidden">
          <div className="text-[10px] uppercase tracking-[0.08em] text-slate-400 font-medium pb-1">Outflows</div>
          {!shouldShowLoading ? <div className="truncate font-mono tabular-nums font-extralight text-slate-200 text-xs pb-1">{formatAmount(summary.total_outflows)}</div> : <div className="h-5 bg-slate-700 animate-pulse rounded mb-1" />}
        </div>
        <div className="min-w-0 overflow-hidden pr-px">
          <div className="text-[10px] uppercase tracking-[0.08em] text-slate-400 font-medium pb-1">Balance</div>
          {!shouldShowLoading ? <FinancialValueDisplay value={summary.total_balance} showSymbol={false} className="block truncate text-xs pb-1 font-extralight" /> : <div className="h-5 bg-slate-700 animate-pulse rounded mb-1" />}
        </div>
      </div>
    </div>
  )
}

const EMPTY_MONTH_STATS: MonthSummaryStats = {
  income_this_month: 0,
  total_budgeted: 0,
  not_budgeted_last_month: 0,
  overspent_last_month: 0,
  available_to_budget: 0,
}

interface CreateBudgetColumnsOptions {
  budgetSummaries: BudgetSummary[]
  formatCurrency: (amount: number) => string
  formatAmount: (amount: number) => string
  onBudgetUpdate?: (categoryId: string, year: number, month: number, amount: number) => void
  loadingMonths?: Array<[number, number]>
  updatingCells?: Set<string>
  summaryStatsMap?: MonthSummaryStatsMap
  onBulkUpdate?: (result: any) => void
  setUpdatingCells?: React.Dispatch<React.SetStateAction<Set<string>>>
}

function createBudgetColumns({
  budgetSummaries,
  formatCurrency,
  formatAmount,
  onBudgetUpdate,
  loadingMonths,
  updatingCells,
  summaryStatsMap,
  onBulkUpdate,
  setUpdatingCells,
}: CreateBudgetColumnsOptions): ColumnDef<BudgetTableRow>[] {
  const monthViewScope = `${budgetSummaries.length}m`
  const monthColumnMaxSize = budgetSummaries.length === 1 ? Number.POSITIVE_INFINITY : 420

  const baseColumns: ColumnDef<BudgetTableRow>[] = [
    {
      id: 'category',
      header: () => <BudgetCategoryHeader />,
      size: 320,
      minSize: BUDGET_CATEGORY_COLUMN_MIN_WIDTH,
      maxSize: 520,
      cell: ({ row }: { row: { original: BudgetTableRow } }) => {
        const rowData = row.original

        if (rowData.type === 'group') {
          const isHidden = rowData.group?.is_hidden
          const isHiddenCategoriesGroup = rowData.group?.id === 'hidden-categories'

          return (
            <div className={`min-w-0 overflow-hidden font-semibold flex items-center gap-2 border-l-2 border-purple-500 -ml-3 pl-3 ${
              isHidden ? 'text-slate-500 opacity-60' : 'text-slate-200'
            }`}>
              {isHiddenCategoriesGroup ? (
                <div className="w-4 h-4 flex items-center justify-center text-slate-500">
                  <EyeOff className="w-3 h-3" />
                </div>
              ) : (
                <div data-drag-handle className="w-4 h-4 flex items-center justify-center cursor-grab hover:cursor-grabbing select-none text-slate-500 hover:text-slate-400">
                  <svg className="w-3 h-3" viewBox="0 0 6 10" fill="currentColor">
                    <circle cx="2" cy="2" r="1" />
                    <circle cx="2" cy="5" r="1" />
                    <circle cx="2" cy="8" r="1" />
                    <circle cx="4" cy="2" r="1" />
                    <circle cx="4" cy="5" r="1" />
                    <circle cx="4" cy="8" r="1" />
                  </svg>
                </div>
              )}

              <div className="min-w-0 flex-1 overflow-hidden">
                {isHiddenCategoriesGroup ? (
                  <span className="block truncate text-sm text-slate-400">{rowData.group?.name}</span>
                ) : (
                  <CategoryNameEditor type="group" item={{ ...rowData.group!, is_hidden: rowData.group?.is_hidden ?? false }}>
                    <span className={`block truncate text-sm ${isHidden ? 'line-through' : ''}`}>
                      {rowData.group?.name}
                      {isHidden && <span className="text-xs text-slate-600 ml-2">(hidden)</span>}
                    </span>
                  </CategoryNameEditor>
                )}
              </div>

              {isHiddenCategoriesGroup ? (
                <button
                  onClick={() => window.dispatchEvent(new CustomEvent('openHiddenModal'))}
                  className="px-2 py-1 text-xs border border-slate-600 rounded text-slate-400 hover:bg-slate-900 hover:border-slate-500 hover:text-slate-200 transition-colors cursor-pointer"
                  title="Manage Hidden Categories"
                >
                  Manage
                </button>
              ) : rowData.group?.id && (
                <CategoryCreatePopover groupId={rowData.group.id} groupName={rowData.group.name} />
              )}
            </div>
          )
        }

        const isHidden = rowData.category?.is_hidden
        return (
          <div className={`flex min-w-0 items-center gap-2 overflow-hidden ${isHidden ? 'text-slate-500 opacity-60' : 'text-slate-300'}`}>
            <div data-drag-handle className="w-4 h-4 flex items-center justify-center cursor-grab hover:cursor-grabbing select-none text-slate-500 hover:text-slate-400">
              <svg className="w-3 h-3" viewBox="0 0 6 10" fill="currentColor">
                <circle cx="2" cy="2" r="1" />
                <circle cx="2" cy="5" r="1" />
                <circle cx="2" cy="8" r="1" />
                <circle cx="4" cy="2" r="1" />
                <circle cx="4" cy="5" r="1" />
                <circle cx="4" cy="8" r="1" />
              </svg>
            </div>
            <div className="min-w-0 flex-1 overflow-hidden">
              <CategoryNameEditor type="category" item={{ ...rowData.category!, is_hidden: rowData.category?.is_hidden ?? false }}>
                <span className={`block truncate text-sm font-medium ${isHidden ? 'line-through' : ''}`}>
                  {rowData.category?.name}
                  {isHidden && <span className="text-xs text-slate-600 ml-2">(hidden)</span>}
                </span>
              </CategoryNameEditor>
            </div>
          </div>
        )
      },
    },
  ]

  const monthColumns = budgetSummaries.map((summary, index) => {
    const monthKey = `${summary.year}-${summary.month}`
    const monthColumnId = `month-${monthViewScope}-${index}`
    const isFirstMonth = index === 0
    const isMonthLoading = loadingMonths?.some(([year, month]) => year === summary.year && month === summary.month) || false
    const monthStatsKey = `${summary.year}-${summary.month}`
    const monthStats = summaryStatsMap?.[monthStatsKey]
    const shouldShowLoading = isMonthLoading
    const displayStats = monthStats ?? EMPTY_MONTH_STATS
    const monthName = new Date(summary.year, summary.month - 1).toLocaleDateString('en-US', { month: 'short' })
    const prevMonthDate = new Date(summary.year, summary.month - 2)
    const prevMonthName = prevMonthDate.toLocaleDateString('en-US', { month: 'short' })

    return {
      id: monthColumnId,
      header: () => (
        <BudgetMonthHeader
          summary={summary}
          monthName={monthName}
          prevMonthName={prevMonthName}
          displayStats={displayStats}
          shouldShowLoading={shouldShowLoading}
          formatCurrency={formatCurrency}
          formatAmount={formatAmount}
          onBulkUpdate={onBulkUpdate}
        />
      ),
      cell: ({ row }: { row: { original: BudgetTableRow } }) => {
        const rowData = row.original
        const budgetData = getBudgetData(rowData, monthKey)

        if (!budgetData || isMonthLoading) {
          return (
            <div className="text-center">
              <div className="px-3 grid grid-cols-3 gap-1">
                <div className="h-5 bg-slate-700 animate-pulse rounded" />
                <div className="h-5 bg-slate-700 animate-pulse rounded" />
                <div className="h-5 bg-slate-700 animate-pulse rounded" />
              </div>
            </div>
          )
        }

        const cellKey = `${rowData.category?.id}-${budgetData.year}-${budgetData.month}`
        const isUpdating = updatingCells?.has(cellKey) || false

        return (
          <BudgetCellEditable
            rowData={rowData}
            budgetData={budgetData}
            formatCurrency={formatCurrency}
            isFirstMonth={isFirstMonth}
            onBudgetUpdate={onBudgetUpdate}
            isUpdating={isUpdating}
            onStartUpdating={() => {
              if (!rowData.category) return
              const affectedCellKeys = getAffectedCellKeys(rowData.category.id, budgetData.year, budgetData.month, budgetSummaries)
              setUpdatingCells?.((prev) => {
                const next = new Set(prev)
                affectedCellKeys.forEach((key) => next.add(key))
                return next
              })
            }}
            onStopUpdating={() => {
              if (!rowData.category) return
              const affectedCellKeys = getAffectedCellKeys(rowData.category.id, budgetData.year, budgetData.month, budgetSummaries)
              setUpdatingCells?.((prev) => {
                const next = new Set(prev)
                affectedCellKeys.forEach((key) => next.delete(key))
                return next
              })
            }}
          />
        )
      },
      size: 320,
      minSize: BUDGET_MONTH_COLUMN_MIN_WIDTH,
      maxSize: monthColumnMaxSize,
    }
  })

  return [...baseColumns, ...monthColumns]
}

export function BudgetDataTable({
  categoryGroups,
  budgetSummaries,
  formatCurrency,
  formatAmount,
  enableDragDrop = true,
  loadingMonths = [],
}: BudgetDataTableProps) {
  const { updateBudget } = useBudgetMutations()
  const categoryMutations = useCategoryMutations()
  const dragQueue = useRef(new DragOperationQueue())
  const draggedItemsRef = useRef<{ primary: number; all: number[] } | null>(null)
  const dropTargetRef = useRef<DropTarget | null>(null)
  const handleRowReorderRef = useRef<(draggedRowIndex: number, target: DropTarget) => void>(() => {})
  const [queueState, setQueueState] = useState<{ processing: string | null; queued: string[] }>({ processing: null, queued: [] })
  const [draggedItems, setDraggedItems] = useState<{ primary: number; all: number[] } | null>(null)
  const [dropTarget, setDropTarget] = useState<DropTarget | null>(null)
  const [updatingCells, setUpdatingCells] = useState<Set<string>>(new Set())
  const [columnSizing, setColumnSizing] = useState<ColumnSizingState>({})
  const [columnSizingInfo, setColumnSizingInfo] = useState<ColumnSizingInfoState>({
    columnSizingStart: [],
    deltaOffset: null,
    deltaPercentage: null,
    isResizingColumn: false,
    startOffset: null,
    startSize: null,
  })
  const tableViewportRef = useRef<HTMLDivElement>(null)
  const [tableViewportWidth, setTableViewportWidth] = useState(0)

  const summaryStatsMap = useMemo(() => {
    const map: MonthSummaryStatsMap = {}
    budgetSummaries.forEach((summary) => {
      if (summary.summary_stats) {
        const key = `${summary.year}-${summary.month}`
        map[key] = {
          ...summary.summary_stats,
          available_to_budget: summary.available_to_budget ?? 0,
        }
      }
    })
    return map
  }, [budgetSummaries])

  const updateBudgetAmount = async (categoryId: string, year: number, month: number, amount: number, onOptimisticComplete?: () => void) => {
    try {
      await updateBudget(year, month, categoryId, amount)
      onOptimisticComplete?.()
    } catch (error) {
      console.error('Failed to update budget:', error)
      throw error
    }
  }

  const handleBulkUpdate = (_result: BulkBudgetResult) => {}

  const syncGroupReorderToBackend = async (reorderedGroups: string[]) => {
    const groupLookup = new Map(
      categoryGroups
        .filter((group) => !group.is_system_category_group)
        .map((group) => [group.id, group]),
    )

    const updates = reorderedGroups
      .map((groupId, index) => (groupLookup.get(groupId) ? { id: groupId, sort_order: (index + 1) * 1000 } : null))
      .filter(Boolean) as { id: string; sort_order: number }[]

    await categoryMutations.batchUpdateCategoryGroupSortOrder(updates)
  }

  const syncCategoryReorderToBackend = async (groupId: string, reorderedCategories: string[]) => {
    await categoryMutations.batchUpdateCategorySortOrder({
      groupId,
      categoryIds: reorderedCategories,
    })
  }

  const data = useMemo(() => {
    if (categoryGroups.length > 0 && budgetSummaries.length > 0) {
      try {
        return transformBudgetData(categoryGroups, budgetSummaries)
      } catch (error) {
        console.error('Failed to transform budget data:', error)
      }
    }
    return []
  }, [categoryGroups, budgetSummaries])

  const handleDragStart = useCallback((draggedIndex: number) => {
    const draggedRow = data[draggedIndex]
    if (!draggedRow) return

    let itemsToDrag: number[] = []
    if (draggedRow.type === 'group' && draggedRow.group) {
      const { groupIndex, categoryIndices } = getGroupWithCategories(data, draggedRow.group.id)
      itemsToDrag = [groupIndex, ...categoryIndices]
    } else {
      itemsToDrag = [draggedIndex]
    }

    const next = { primary: draggedIndex, all: itemsToDrag }
    draggedItemsRef.current = next
    setDraggedItems(next)
    return next
  }, [data])

  const handleDragEnd = useCallback(() => {
    draggedItemsRef.current = null
    dropTargetRef.current = null
    setDraggedItems(null)
    setDropTarget(null)
  }, [])

  const handleDropTargetHover = useCallback((index: number, side: 'top' | 'bottom') => {
    setDropTarget((current) => {
      if (current?.index === index && current.side === side) return current
      return { index, side }
    })
  }, [])

  useEffect(() => {
    draggedItemsRef.current = draggedItems
  }, [draggedItems])

  useEffect(() => {
    dropTargetRef.current = dropTarget
  }, [dropTarget])

  const moveItemWithinList = (
    items: string[],
    draggedId: string,
    targetId: string,
    side: 'top' | 'bottom',
  ) => {
    const next = items.filter((item) => item !== draggedId)
    const targetIndex = next.indexOf(targetId)
    if (targetIndex === -1) return items
    next.splice(side === 'bottom' ? targetIndex + 1 : targetIndex, 0, draggedId)
    return next
  }

  const getGroupCategoryIds = (groupId: string, excludeCategoryId?: string) =>
    data
      .filter(
        (row) =>
          row.type === 'category' &&
          row.groupId === groupId &&
          row.category?.id !== excludeCategoryId,
      )
      .map((row) => row.category!.id)

  const handleGroupReorder = (groupId: string, targetIndex: number, side: 'top' | 'bottom') => {
    const targetRow = data[targetIndex]
    if (!targetRow) return

    const draggedGroup = categoryGroups.find((group) => group.id === groupId)
    if (!draggedGroup || draggedGroup.is_system_category_group) return

    const groups = categoryGroups.map((group) => group.id)
    const draggedGroupIndex = groups.indexOf(groupId)
    if (draggedGroupIndex === -1 || targetRow.type !== 'group' || !targetRow.group) return
    if (targetRow.group.id === groupId) return

    const reorderedGroups = moveItemWithinList(groups, groupId, targetRow.group.id, side)
    syncGroupReorderToBackend(reorderedGroups).catch((error) => console.error('Group reorder sync failed:', error))
  }

  const calculateDropPosition = (
    draggedRow: BudgetTableRow,
    targetRow: BudgetTableRow,
    side: 'top' | 'bottom',
  ) => {
    if (draggedRow.type !== 'category' || !draggedRow.category || !draggedRow.groupId) return null

    let targetGroupId: string
    let targetPosition = 0

    if (targetRow.type === 'group' && targetRow.group) {
      targetGroupId = targetRow.group.id
      targetPosition = 0
    } else if (targetRow.type === 'category' && targetRow.groupId && targetRow.category) {
      targetGroupId = targetRow.groupId
      const targetGroupCategories = data
        .filter((row) => row.type === 'category' && row.groupId === targetGroupId)
        .map((row) => row.category!.id)
      const targetIndex = targetGroupCategories.indexOf(targetRow.category.id)
      targetPosition = side === 'bottom' ? targetIndex + 1 : targetIndex
    } else {
      return null
    }

    if (targetGroupId === draggedRow.groupId) return null
    return { groupId: targetGroupId, position: targetPosition }
  }

  const handleCategoryReorder = (
    draggedRow: BudgetTableRow,
    targetRow: BudgetTableRow,
    side: 'top' | 'bottom',
  ) => {
    if (draggedRow.type !== 'category' || !draggedRow.category || !draggedRow.groupId) return

    if (targetRow.type === 'group' || (targetRow.type === 'category' && targetRow.groupId !== draggedRow.groupId)) {
      handleCategoryGroupChange(draggedRow, targetRow, side)
      return
    }

    if (targetRow.type !== 'category' || !targetRow.category || targetRow.groupId !== draggedRow.groupId) return
    if (targetRow.category.id === draggedRow.category.id) return

    const groupCategories = data
      .filter((row) => row.type === 'category' && row.groupId === draggedRow.groupId)
      .map((row) => row.category!.id)

    const draggedIndex = groupCategories.indexOf(draggedRow.category.id)
    if (draggedIndex === -1) return

    const reorderedCategories = moveItemWithinList(
      groupCategories,
      draggedRow.category.id,
      targetRow.category.id,
      side,
    )
    syncCategoryReorderToBackend(draggedRow.groupId, reorderedCategories).catch((error) =>
      console.error('Category reorder sync failed:', error),
    )
  }

  const queueCategoryMove = async (
    draggedRow: BudgetTableRow,
    targetRow: BudgetTableRow,
    side: 'top' | 'bottom',
  ) => {
    if (!draggedRow.category?.id || !draggedRow.groupId) return

    const dropPosition = calculateDropPosition(draggedRow, targetRow, side)
    if (!dropPosition) return

    const categoryId = draggedRow.category.id
    const sourceGroupId = draggedRow.groupId
    const sourceCategoryIds = getGroupCategoryIds(sourceGroupId, categoryId)
    const destinationCategoryIds =
      targetRow.type === 'group' && targetRow.group
        ? (() => {
            const ids = getGroupCategoryIds(dropPosition.groupId, categoryId)
            ids.splice(0, 0, categoryId)
            return ids
          })()
        : targetRow.type === 'category' && targetRow.category
          ? moveItemWithinList(
              getGroupCategoryIds(dropPosition.groupId, categoryId),
              categoryId,
              targetRow.category.id,
              side,
            )
          : [categoryId]

    setQueueState((prev) => ({ ...prev, queued: [...prev.queued.filter((id) => id !== categoryId), categoryId] }))

    return dragQueue.current.enqueue(
      categoryId,
      async () => {
        setQueueState((prev) => ({
          ...prev,
          processing: categoryId,
          queued: prev.queued.filter((id) => id !== categoryId),
        }))

        await categoryMutations.updateCategory(categoryId, {
          group_id: dropPosition.groupId,
          sort_order: 0,
        })

        if (sourceCategoryIds.length > 0) {
          await categoryMutations.batchUpdateCategorySortOrder({
            groupId: sourceGroupId,
            categoryIds: sourceCategoryIds,
          })
        }

        await categoryMutations.batchUpdateCategorySortOrder({
          groupId: dropPosition.groupId,
          categoryIds: destinationCategoryIds,
        })
      },
      () => setQueueState((prev) => ({ ...prev, processing: null })),
      (error) => {
        setQueueState((prev) => ({ ...prev, processing: null }))
        console.error(`Failed to move category: ${error.message}`)
      },
    )
  }

  const handleCategoryGroupChange = (
    draggedRow: BudgetTableRow,
    targetRow: BudgetTableRow,
    side: 'top' | 'bottom',
  ) => {
    const dropPosition = calculateDropPosition(draggedRow, targetRow, side)
    if (!dropPosition) {
      if (draggedRow.type === 'category' && draggedRow.category &&
        targetRow.type === 'category' && targetRow.groupId === draggedRow.groupId) {
        return handleCategoryReorder(draggedRow, targetRow, side)
      }
      return
    }

    queueCategoryMove(draggedRow, targetRow, side).catch((error) => console.error('Category group change failed:', error))
  }

  const handleRowReorder = (draggedRowIndex: number, target: DropTarget) => {
    if (draggedRowIndex === target.index) return

    const draggedRow = data[draggedRowIndex]
    const targetRow = data[target.index]
    if (!draggedRow || !targetRow || !isValidDrop(draggedRow, targetRow)) return

    if (draggedRow.type === 'group' && draggedRow.group) {
      handleGroupReorder(draggedRow.group.id, target.index, target.side)
    } else if (draggedRow.type === 'category') {
      handleCategoryReorder(draggedRow, targetRow, target.side)
    }
  }

  useEffect(() => {
    handleRowReorderRef.current = handleRowReorder
  }, [handleRowReorder])

  const commitCurrentDrag = useCallback(() => {
    const currentDraggedItems = draggedItemsRef.current
    const currentDropTarget = dropTargetRef.current
    if (currentDraggedItems && currentDropTarget !== null) {
      handleRowReorderRef.current(currentDraggedItems.primary, currentDropTarget)
    }
    handleDragEnd()
  }, [handleDragEnd])

  useEffect(() => {
    if (!draggedItems) return

    const handleWindowMouseUp = () => {
      commitCurrentDrag()
    }

    const previousUserSelect = document.body.style.userSelect
    const previousCursor = document.body.style.cursor
    document.body.style.userSelect = 'none'
    document.body.style.cursor = 'grabbing'
    window.addEventListener('mouseup', handleWindowMouseUp)

    return () => {
      document.body.style.userSelect = previousUserSelect
      document.body.style.cursor = previousCursor
      window.removeEventListener('mouseup', handleWindowMouseUp)
    }
  }, [draggedItems])

  useEffect(() => {
    if (!columnSizingInfo.isResizingColumn) return

    const previousUserSelect = document.body.style.userSelect
    const previousCursor = document.body.style.cursor
    document.body.style.userSelect = 'none'
    document.body.style.cursor = 'col-resize'

    return () => {
      document.body.style.userSelect = previousUserSelect
      document.body.style.cursor = previousCursor
    }
  }, [columnSizingInfo.isResizingColumn])

  const enhancedHandleBudgetUpdate = async (categoryId: string, year: number, month: number, amount: number) => {
    const affectedCellKeys = getAffectedCellKeys(categoryId, year, month, budgetSummaries)
    setUpdatingCells((prev) => {
      const next = new Set(prev)
      affectedCellKeys.forEach((key) => next.add(key))
      return next
    })

    try {
      await updateBudgetAmount(categoryId, year, month, amount, () => {
        setUpdatingCells((prev) => {
          const next = new Set(prev)
          affectedCellKeys.forEach((key) => next.delete(key))
          return next
        })
      })
    } catch (error) {
      console.error('Budget update failed:', error)
      setUpdatingCells((prev) => {
        const next = new Set(prev)
        affectedCellKeys.forEach((key) => next.delete(key))
        return next
      })
    }
  }

  const columns = useMemo(
    () => createBudgetColumns({
      budgetSummaries,
      formatCurrency,
      formatAmount,
      onBudgetUpdate: enhancedHandleBudgetUpdate,
      loadingMonths,
      updatingCells,
      summaryStatsMap,
      onBulkUpdate: handleBulkUpdate,
      setUpdatingCells,
    }),
    [budgetSummaries, formatCurrency, formatAmount, loadingMonths, updatingCells, summaryStatsMap],
  )

  const columnOrder = useMemo(
    () =>
      columns
        .map((column) => {
          if ('id' in column && typeof column.id === 'string') return column.id
          if ('accessorKey' in column && typeof column.accessorKey === 'string') return column.accessorKey
          return null
        })
        .filter((columnId): columnId is string => Boolean(columnId)),
    [columns],
  )

  const columnConstraints = useMemo<Record<string, ColumnConstraint>>(
    () =>
      Object.fromEntries(
        columns
          .map((column) => {
            const columnId =
              ('id' in column && typeof column.id === 'string')
                ? column.id
                : ('accessorKey' in column && typeof column.accessorKey === 'string')
                  ? column.accessorKey
                  : null

            if (!columnId) return null

            return [
              columnId,
              {
                size: column.size ?? 150,
                min: column.minSize ?? 20,
                max: column.maxSize ?? Number.POSITIVE_INFINITY,
              },
            ] as const
          })
          .filter((entry): entry is readonly [string, ColumnConstraint] => Boolean(entry)),
      ),
    [columns],
  )

  const fitColumnSizingToViewport = useCallback((rawSizing: ColumnSizingState, viewportWidth: number) => {
    const widths = Object.fromEntries(
      columnOrder.map((columnId) => {
        const constraint = columnConstraints[columnId]
        const rawWidth = getResolvedColumnWidth(columnId, rawSizing, columnConstraints)
        return [
          columnId,
          Math.min(Math.max(rawWidth, constraint.min), constraint.max),
        ] as const
      }),
    ) as Record<string, number>

    if (!viewportWidth) {
      return mergePreservedColumnSizing(
        sanitizeColumnSizing(widths, columnConstraints),
        rawSizing,
        columnConstraints,
      )
    }

    const totalWidth = columnOrder.reduce((sum, columnId) => sum + widths[columnId], 0)

    if (totalWidth < viewportWidth) {
      distributeWidthDeltaEvenly(widths, columnOrder, columnConstraints, viewportWidth - totalWidth, 'grow')
    } else if (totalWidth > viewportWidth) {
      distributeWidthDeltaEvenly(widths, columnOrder, columnConstraints, totalWidth - viewportWidth, 'shrink')
    }

    return mergePreservedColumnSizing(
      sanitizeColumnSizing(widths, columnConstraints),
      rawSizing,
      columnConstraints,
    )
  }, [columnConstraints, columnOrder])

  const handleColumnSizingChange = useCallback<OnChangeFn<ColumnSizingState>>((updater) => {
    setColumnSizing((previousSizing) => {
      const requestedSizing = resolveColumnSizingState(updater, previousSizing)
      const currentWidths = Object.fromEntries(
        columnOrder.map((columnId) => [columnId, getResolvedColumnWidth(columnId, previousSizing, columnConstraints)]),
      ) as Record<string, number>
      const requestedWidths = Object.fromEntries(
        columnOrder.map((columnId) => [columnId, getResolvedColumnWidth(columnId, requestedSizing, columnConstraints)]),
      ) as Record<string, number>

      const changedColumnId = columnOrder.find((columnId) => requestedWidths[columnId] !== currentWidths[columnId])
      const nextWidths = { ...requestedWidths }

      if (changedColumnId) {
        const changedIndex = columnOrder.indexOf(changedColumnId)
        const rightColumnId = columnOrder[changedIndex + 1]

        if (rightColumnId) {
          const changedConstraint = columnConstraints[changedColumnId]
          const rightConstraint = columnConstraints[rightColumnId]
          const requestedDelta = requestedWidths[changedColumnId] - currentWidths[changedColumnId]
          const minDelta = Math.max(
            changedConstraint.min - currentWidths[changedColumnId],
            Number.isFinite(rightConstraint.max) ? currentWidths[rightColumnId] - rightConstraint.max : Number.NEGATIVE_INFINITY,
          )
          const maxDelta = Math.min(
            changedConstraint.max - currentWidths[changedColumnId],
            currentWidths[rightColumnId] - rightConstraint.min,
          )
          const clampedDelta = Math.min(Math.max(requestedDelta, minDelta), maxDelta)

          nextWidths[changedColumnId] = currentWidths[changedColumnId] + clampedDelta
          nextWidths[rightColumnId] = currentWidths[rightColumnId] - clampedDelta
        } else {
          nextWidths[changedColumnId] = Math.min(
            Math.max(requestedWidths[changedColumnId], columnConstraints[changedColumnId].min),
            columnConstraints[changedColumnId].max,
          )
        }
      }

      return fitColumnSizingToViewport(nextWidths, tableViewportWidth)
    })
  }, [columnConstraints, columnOrder, fitColumnSizingToViewport, tableViewportWidth])

  useEffect(() => {
    if (!tableViewportRef.current) return

    const updateWidth = () => {
      setTableViewportWidth(tableViewportRef.current?.clientWidth ?? 0)
    }

    updateWidth()

    const resizeObserver = typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(updateWidth)
      : null

    if (tableViewportRef.current) {
      resizeObserver?.observe(tableViewportRef.current)
    }
    window.addEventListener('resize', updateWidth)

    return () => {
      resizeObserver?.disconnect()
      window.removeEventListener('resize', updateWidth)
    }
  }, [])

  useEffect(() => {
    if (!tableViewportWidth) return

    setColumnSizing((currentSizing) => {
      const fittedSizing = fitColumnSizingToViewport(currentSizing, tableViewportWidth)
      return areColumnSizingStatesEqual(currentSizing, fittedSizing) ? currentSizing : fittedSizing
    })
  }, [fitColumnSizingToViewport, tableViewportWidth])

  const table = useReactTable({
    data,
    columns,
    getCoreRowModel: getCoreRowModel(),
    columnResizeMode: 'onChange',
    onColumnSizingChange: handleColumnSizingChange,
    onColumnSizingInfoChange: setColumnSizingInfo,
    state: {
      columnSizing,
      columnSizingInfo,
    },
  })

  const visibleColumns = table.getVisibleLeafColumns()
  const resizingColumnId = typeof columnSizingInfo.isResizingColumn === 'string'
    ? columnSizingInfo.isResizingColumn
    : false
  const gridTemplateColumns = buildGridTemplateColumns(visibleColumns)
  const headerRows = table.getHeaderGroups().map((headerGroup) => (
    <BudgetHeaderRow
      key={headerGroup.id}
      headerGroup={headerGroup}
      renderVersion={columns}
      resizingColumnId={resizingColumnId}
    />
  ))

  return (
    <div className="overflow-hidden rounded-lg border border-slate-800">
      <div
        ref={tableViewportRef}
        className="overflow-x-auto"
        style={BUDGET_GRID_VARIABLE_STYLE(gridTemplateColumns)}
      >
        <div role="table" className="min-w-full text-sm" style={{ minWidth: table.getTotalSize(), width: '100%' }}>
          <div role="rowgroup" className="border-b border-slate-800">
            {headerRows}
          </div>

          <div role="rowgroup">
            {table.getRowModel().rows?.length ? (
              (() => {
                let categoryCounter = 0
                return table.getRowModel().rows.map((row) => {
                  const rowData = row.original as BudgetTableRow
                  const currentCategoryIndex = rowData.type === 'category' ? categoryCounter++ : 0

                  if (enableDragDrop && (rowData.type === 'group' || rowData.type === 'category')) {
                    return (
                      <DraggableTableRow
                        key={row.id}
                        row={row}
                        renderVersion={columns}
                        isDragDisabled={!enableDragDrop}
                        onPressStart={handleDragStart}
                        onHoverTarget={handleDropTargetHover}
                        onRelease={commitCurrentDrag}
                        isBeingDragged={draggedItems?.all.includes(row.index) || false}
                        isPrimaryDragged={draggedItems?.primary === row.index}
                        isValidDropTarget={dropTarget?.index === row.index}
                        activeDropSide={dropTarget?.index === row.index ? dropTarget.side : null}
                        draggedItems={draggedItems}
                        data={data}
                        queueState={queueState}
                        categoryIndex={currentCategoryIndex}
                      />
                    )
                  }

                  return (
                    <StaticBudgetRow
                      key={row.id}
                      row={row}
                      renderVersion={columns}
                      categoryIndex={currentCategoryIndex}
                    />
                  )
                })
              })()
            ) : (
              <div role="row" className="grid" style={BUDGET_GRID_STYLE}>
                <div role="cell" className="h-24 text-center text-slate-400 flex items-center justify-center" style={{ gridColumn: '1 / -1' }}>
                  No results.
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
