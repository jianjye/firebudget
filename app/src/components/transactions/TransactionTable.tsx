import { memo, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import {
  flexRender,
  getCoreRowModel,
  getFilteredRowModel,
  getSortedRowModel,
  useReactTable,
  type CellContext,
  type Column,
  type ColumnSizingInfoState,
  type ColumnSizingState,
  type ColumnDef,
  type ColumnFiltersState,
  type OnChangeFn,
  type Row,
  type RowSelectionState,
  type SortingState,
  type Table as TanStackTable,
} from '@tanstack/react-table'
import { Check, FolderSearch2, LockKeyhole, Plus } from 'lucide-react'
import { useMainScrollElement } from '@/components/layout/MainScrollContext'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Skeleton } from '@/components/ui/skeleton'
import { ConfirmationDialog } from '@/components/ui/confirmation-dialog'
import { useBulkActions } from '@/hooks/useBulkActions'
import { useLedgerFormat } from '@/hooks/useLedgerFormat'
import { toLocalDateString } from '@/lib/dateUtils'
import { formatAmount, formatDate, minorToAmount } from '@/lib/formatters'
import { dateFilter, nullFilter, tableFilters } from '@/lib/tableFilters'
import type { TransactionGroupMode } from '@/stores/appStore'
import type { Account, RecurringRule, Transaction, UpdateRecurringRuleInput } from '@/types'
import type { RecurringSweepStatus } from '@/hooks/useRecurringTransactions'
import { BulkActionsToolbar } from './BulkActionsToolbar'
import { BulkDeleteModal } from './BulkDeleteModal'
import { TransactionRowEdit } from './TransactionRowEdit'
import { TransactionPayeeCell } from './TransactionPayeeCell'
import type { RecurrenceEditorValue } from './RecurrenceFields'
import { RecurringTransactionRows } from './RecurringTransactionRows'

type VirtualRow =
  | { type: 'group-header'; groupKey: string; transactions: Transaction[] }
  | { type: 'transaction'; row: Row<Transaction>; globalIndex: number }
  | { type: 'edit-row'; row: Row<Transaction>; globalIndex: number }

const TRANSACTION_GRID_STYLE = {
  gridTemplateColumns: 'var(--transaction-grid-columns)',
} as const

const TRANSACTION_GRID_VARIABLE_STYLE = (gridTemplateColumns: string) => ({
  '--transaction-grid-columns': gridTemplateColumns,
}) as CSSProperties

const getTransactionRowBackgroundClassName = (rowIndex: number) =>
  rowIndex % 2 === 0 ? 'bg-slate-900' : 'bg-slate-900/30'

const COLUMN_LABELS: Record<string, string> = {
  select: 'select',
  account_id: 'account',
  date: 'date',
  payee: 'payee',
  category_id: 'category',
  memo: 'memo',
  inflow: 'in',
  outflow: 'out',
  running_balance_minor: 'balance',
  cleared_status: 'cleared',
}

const TRANSACTION_HEADER_BUTTON_CLASSNAME =
  'h-auto p-0 text-[10px] font-medium uppercase tracking-[0.08em] text-slate-300 hover:text-slate-100'

const TRANSACTION_HEADER_LABEL_CLASSNAME =
  'text-[10px] font-medium uppercase tracking-[0.08em] text-slate-300'

type SystemTransactionKind = 'interest'

function getSystemTransactionKind(
  transaction: Transaction,
  generatedPostingIds: Record<string, string>,
): SystemTransactionKind | null {
  if (transaction.loan_interest_posting_id || generatedPostingIds[transaction.id]) return 'interest'
  return null
}

function buildGridTemplateColumns(columns: Array<Column<Transaction, unknown>>): string {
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

function areColumnSizingStatesEqual(a: ColumnSizingState, b: ColumnSizingState): boolean {
  const aEntries = Object.entries(a).sort(([left], [right]) => left.localeCompare(right))
  const bEntries = Object.entries(b).sort(([left], [right]) => left.localeCompare(right))

  if (aEntries.length !== bEntries.length) return false

  return aEntries.every(([key, value], index) => {
    const [otherKey, otherValue] = bEntries[index]
    return key === otherKey && Math.round(value) === Math.round(otherValue)
  })
}

function getMonthKey(dateStr: string): string {
  return dateStr.slice(0, 7)
}

function formatMonthGroup(monthKey: string): { label: string; dateRange: string } {
  const [year, month] = monthKey.split('-').map((part) => Number.parseInt(part, 10))
  const monthDate = new Date(year, month - 1, 1)

  return {
    label: monthDate.toLocaleDateString('en-US', { month: 'long', year: 'numeric' }),
    dateRange: '',
  }
}

const TransactionGroupHeaderRow = memo<{
  groupKey: string
  transactions: Transaction[]
  numberFormat?: string
  minorUnit?: number
}>(({ groupKey, transactions, numberFormat = 'comma_dot', minorUnit = 2 }) => {
  const { label, dateRange } = formatMonthGroup(groupKey)
  const totalOutflow = transactions.reduce((sum, transaction) => sum + ((transaction.amount ?? 0) < 0 ? Math.abs(transaction.amount ?? 0) : 0), 0)
  const totalInflow = transactions.reduce((sum, transaction) => sum + ((transaction.amount ?? 0) > 0 ? transaction.amount ?? 0 : 0), 0)
  const netChange = totalInflow - totalOutflow

  return (
    <div
      role="row"
      className="grid whitespace-nowrap bg-slate-800/80 border-b border-slate-700/50 hover:bg-slate-800"
      style={TRANSACTION_GRID_STYLE}
    >
      <div role="cell" className="col-[1/-1] px-0 py-2">
        <div className="flex items-center justify-between border-l-2 border-purple-700 pl-3.5 pr-3.5">
          <div className="flex items-center gap-2.5">
            <span className="text-xs font-bold tracking-tight text-slate-50">{label}</span>
            {dateRange && label !== dateRange && (
              <span className="text-[11px] font-medium text-slate-300">{dateRange}</span>
            )}
            <span className="rounded-full bg-slate-700 px-1.5 py-0.5 text-[10px] font-medium text-slate-300">
              {transactions.length} txn{transactions.length !== 1 ? 's' : ''}
            </span>
          </div>

          <div className="flex items-center gap-4">
            <div className="flex items-center gap-3">
              <div className="flex items-center gap-1.5">
                <span className="text-[10px] text-slate-300 uppercase tracking-wide font-medium">Out</span>
                <span className="font-mono text-xs font-extralight tabular-nums text-red-400">
                  {formatAmount(totalOutflow, numberFormat as any, minorUnit)}
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                <span className="text-[10px] text-slate-300 uppercase tracking-wide font-medium">In</span>
                <span className="font-mono text-xs font-extralight tabular-nums text-emerald-400">
                  {formatAmount(totalInflow, numberFormat as any, minorUnit)}
                </span>
              </div>
            </div>

            <div className="flex items-center gap-1.5 border-l border-slate-700 pl-3">
              <span className="text-[10px] text-slate-300 uppercase tracking-wide font-medium">Net</span>
              <span className={`rounded-md px-2 py-0.5 font-mono text-[11px] font-extralight tabular-nums ${
                netChange >= 0 ? 'bg-emerald-950 text-emerald-400' : 'bg-red-950 text-red-400'
              }`}>
                {netChange >= 0 ? '+' : '-'}{formatAmount(Math.abs(netChange), numberFormat as any, minorUnit)}
              </span>
            </div>

          </div>
        </div>
      </div>
    </div>
  )
})

const MemoizedTransactionRow = memo<{
  row: Row<Transaction>
  isSelected: boolean
  rowIndex: number
  onEdit: (transactionId: string) => void
  onViewGeneratedPosting?: (postingId: string) => void
  onToggleCleared?: (transactionId: string, cleared: boolean) => void
  generatedPostingId?: string
  canEdit: boolean
}>(({ row, isSelected, rowIndex, onEdit, onViewGeneratedPosting, onToggleCleared, generatedPostingId, canEdit }) => {
  const systemKind: SystemTransactionKind | null = row.original.loan_interest_posting_id
    ? 'interest'
    : generatedPostingId
      ? 'interest'
      : null
  const isSystemOwned = systemKind !== null
  const handleToggleSelect = (event: React.MouseEvent) => {
    event.stopPropagation()
    if (isSystemOwned) return
    row.toggleSelected()
  }

  const handleToggleClearedCell = (event: React.MouseEvent) => {
    event.stopPropagation()
    if (row.original.reconciled_at || isSystemOwned) return

    onToggleCleared?.(row.original.id, !row.original.cleared_at)
  }

  const handleRowClick = () => {
    if (systemKind === 'interest' && generatedPostingId) {
      onViewGeneratedPosting?.(generatedPostingId)
      return
    }
    if (canEdit) {
      onEdit(row.original.id)
    }
  }

  const rowBackgroundClassName = getTransactionRowBackgroundClassName(rowIndex)

  return (
    <div
      role="row"
      aria-label={systemKind === 'interest' ? 'Automatically generated loan-interest transaction' : undefined}
      aria-readonly={isSystemOwned ? true : undefined}
      className={`grid group whitespace-nowrap border-b border-slate-800 transition-colors duration-150 ${isSystemOwned ? 'cursor-default' : 'cursor-pointer'} ${
        isSelected
          ? 'bg-purple-950 shadow-[inset_0_0_20px_rgba(168,85,247,0.03)]'
        : `${rowBackgroundClassName} hover:bg-slate-800`
      }`}
      style={TRANSACTION_GRID_STYLE}
      onClick={handleRowClick}
    >
      {row.getVisibleCells().flatMap((cell) => {
        const isSelectColumn = cell.column.id === 'select'
        const isCompactToggleColumn = cell.column.id === 'cleared_status'
        const isNumericColumn = cell.column.id === 'inflow' || cell.column.id === 'outflow' || cell.column.id === 'running_balance_minor'
        return (
          <div
            role="cell"
            key={cell.id}
            className={`flex min-w-0 overflow-hidden whitespace-nowrap items-center py-2 ${
              isSelectColumn || (isCompactToggleColumn && !row.original.reconciled_at)
                ? 'cursor-pointer justify-center px-0'
                : isCompactToggleColumn
                ? 'cursor-default justify-center px-0'
                : isNumericColumn
                ? 'justify-end px-3'
                : 'px-3'
            }`}
            onClick={isSelectColumn ? handleToggleSelect : isCompactToggleColumn ? handleToggleClearedCell : undefined}
          >
            {flexRender(cell.column.columnDef.cell, cell.getContext())}
          </div>
        )
      })}
    </div>
  )
})

interface TransactionTableProps {
  transactions: Transaction[]
  allTransactions?: Transaction[]
  accounts: Account[]
  currentAccountId?: string
  onSaveTransaction?: (transaction: Transaction, recurrence: RecurrenceEditorValue) => Promise<void>
  onCreateTransaction?: (transaction: Omit<Transaction, 'id'>, recurrence: RecurrenceEditorValue) => Promise<void>
  triggerAddNew?: boolean
  onAddNewTriggered?: () => void
  onAddTransaction?: () => void
  onAddAccount?: () => void
  isAccountView?: boolean
  isLoading?: boolean
  onBulkCategorize?: (transactionIds: string[], categoryId: string) => Promise<void>
  onBulkMoveAccount?: (transactionIds: string[], accountId: string) => Promise<void>
  onBulkMakeTransfer?: (transactionIds: string[], destinationAccountId: string) => Promise<void>
  onBulkDelete?: (transactionIds: string[]) => Promise<void>
  onToggleCleared?: (transactionId: string, cleared: boolean) => void
  onMarkCleared?: (transactionIds: string[]) => void
  columnFilters?: ColumnFiltersState
  onColumnFiltersChange?: OnChangeFn<ColumnFiltersState>
  transactionGroupMode?: TransactionGroupMode
  columnSizingScopeKey?: string
  persistedColumnSizing?: ColumnSizingState
  onPersistColumnSizing?: (columnSizing: ColumnSizingState) => void
  recurringTransactions?: RecurringRule[]
  recurringLoading?: boolean
  recurringError?: unknown
  recurringSweepStatus?: RecurringSweepStatus
  onRetryRecurring?: () => void
  onRetryRecurringSweep?: () => Promise<unknown>
  onUpdateRecurring?: (id: string, input: UpdateRecurringRuleInput) => Promise<void>
  onStopRecurring?: (id: string, expectedRevision: number) => Promise<void>
  onEnterRecurring?: (id: string) => Promise<unknown>
  /** Maps automatically generated loan-interest transaction ids to postings. */
  generatedPostingIds?: Record<string, string>
  onViewGeneratedPosting?: (postingId: string) => void
}

export function TransactionTable({
  transactions,
  allTransactions,
  accounts,
  currentAccountId,
  onSaveTransaction,
  onCreateTransaction,
  triggerAddNew = false,
  onAddNewTriggered,
  onAddTransaction,
  onAddAccount,
  isAccountView = false,
  isLoading = false,
  onBulkCategorize,
  onBulkMoveAccount,
  onBulkMakeTransfer,
  onBulkDelete,
  onToggleCleared,
  onMarkCleared,
  columnFilters: externalColumnFilters,
  onColumnFiltersChange: externalOnColumnFiltersChange,
  transactionGroupMode,
  columnSizingScopeKey,
  persistedColumnSizing,
  onPersistColumnSizing,
  recurringTransactions = [],
  recurringLoading = false,
  recurringError,
  recurringSweepStatus,
  onRetryRecurring,
  onRetryRecurringSweep,
  onUpdateRecurring,
  onStopRecurring,
  onEnterRecurring,
  generatedPostingIds = {},
  onViewGeneratedPosting,
}: TransactionTableProps) {
  const { dateFormat, numberFormat, minorUnit } = useLedgerFormat()
  const [sorting, setSorting] = useState<SortingState>([{ id: 'date', desc: true }])
  const [internalColumnFilters, setInternalColumnFilters] = useState<ColumnFiltersState>([])
  const [rowSelection, setRowSelection] = useState<RowSelectionState>({})
  const [showDeleteModal, setShowDeleteModal] = useState(false)
  const [editingRowId, setEditingRowId] = useState<string | null>(null)
  const [isAddingNew, setIsAddingNew] = useState(false)
  const isAddingNewRef = useRef(false)
  isAddingNewRef.current = isAddingNew
  const [newTransaction, setNewTransaction] = useState<Omit<Transaction, 'id'> | null>(null)
  const [newRowKey, setNewRowKey] = useState(0)
  const [pendingReconciledEdit, setPendingReconciledEdit] = useState<{
    transaction: Transaction
    recurrence: RecurrenceEditorValue
  } | null>(null)
  const [isSubmittingNew, setIsSubmittingNew] = useState(false)
  const [isSubmittingEdit, setIsSubmittingEdit] = useState<string | null>(null)
  const [columnSizing, setColumnSizing] = useState<ColumnSizingState>(() => persistedColumnSizing ?? {})
  const effectiveTransactionGroupMode = transactionGroupMode ?? 'none'
  const columnSizingRef = useRef<ColumnSizingState>(persistedColumnSizing ?? {})
  const [columnSizingInfo, setColumnSizingInfo] = useState<ColumnSizingInfoState>({
    columnSizingStart: [],
    deltaOffset: null,
    deltaPercentage: null,
    isResizingColumn: false,
    startOffset: null,
    startSize: null,
  })
  const mainScrollElement = useMainScrollElement()
  const tableViewportRef = useRef<HTMLDivElement>(null)
  const virtualizedBodyRef = useRef<HTMLDivElement>(null)
  const [scrollMargin, setScrollMargin] = useState(0)
  const [tableViewportWidth, setTableViewportWidth] = useState(0)

  const columnFilters = externalColumnFilters ?? internalColumnFilters
  const setColumnFilters = externalOnColumnFiltersChange ?? setInternalColumnFilters

  const columns = useMemo<ColumnDef<Transaction>[]>(() => [
    {
      id: 'select',
      header: ({ table }: { table: TanStackTable<Transaction> }) => (
        <div className="flex items-center justify-center leading-none">
          <Checkbox
            checked={table.getIsAllPageRowsSelected()}
            onCheckedChange={(value) => table.toggleAllPageRowsSelected(!!value)}
            aria-label="Select all rows"
          />
        </div>
      ),
      cell: ({ row }: { row: Row<Transaction> }) => (
        <div className="flex items-center justify-center">
          <Checkbox
            checked={row.getIsSelected()}
            onCheckedChange={(value) => row.toggleSelected(!!value)}
            onClick={(event) => event.stopPropagation()}
            disabled={getSystemTransactionKind(row.original, generatedPostingIds) !== null}
              aria-label={getSystemTransactionKind(row.original, generatedPostingIds) ? 'Automatically generated transaction (read-only)' : 'Select row'}
          />
        </div>
      ),
      size: 32,
      enableResizing: false,
      enableSorting: false,
      enableHiding: false,
    },
    {
      accessorKey: 'account_id',
      header: () => (
        <span className={TRANSACTION_HEADER_LABEL_CLASSNAME}>Account</span>
      ),
      cell: ({ row }: CellContext<Transaction, unknown>) => (
        <div className="min-w-0 truncate text-[13px] text-slate-100">{row.original.account_name}</div>
      ),
      size: 128,
      minSize: 92,
      meta: { isVisible: !isAccountView },
    },
    {
      accessorKey: 'date',
      header: ({ column }: { column: Column<Transaction, unknown> }) => (
        <Button
          variant="ghost"
          onClick={() => column.toggleSorting(column.getIsSorted() === 'asc')}
          className={TRANSACTION_HEADER_BUTTON_CLASSNAME}
        >
          Date
        </Button>
      ),
      cell: ({ getValue }: CellContext<Transaction, unknown>) => {
        const dateStr = getValue() as string
        return (
          <span className="font-mono text-[12px] font-light tabular-nums text-slate-200">
            {formatDate(dateStr, dateFormat)}
          </span>
        )
      },
      sortingFn: (rowA: Row<Transaction>, rowB: Row<Transaction>) => {
        const dateA = new Date(rowA.getValue('date') as string).getTime()
        const dateB = new Date(rowB.getValue('date') as string).getTime()
        const dateCompare = dateA - dateB
        if (dateCompare !== 0) return dateCompare

        const createdA = new Date(rowA.original.created_at).getTime()
        const createdB = new Date(rowB.original.created_at).getTime()
        const createdCompare = createdA - createdB
        if (createdCompare !== 0) return createdCompare

        return rowA.original.id.localeCompare(rowB.original.id)
      },
      filterFn: dateFilter,
      size: 104,
      minSize: 96,
    },
    {
      accessorKey: 'payee',
      header: ({ column }: { column: Column<Transaction, unknown> }) => (
        <Button
          variant="ghost"
          onClick={() => column.toggleSorting(column.getIsSorted() === 'asc')}
          className={TRANSACTION_HEADER_BUTTON_CLASSNAME}
        >
          Payee
        </Button>
      ),
      cell: ({ row }: CellContext<Transaction, unknown>) => (
        <div className="flex min-w-0 items-center gap-2">
          <TransactionPayeeCell transaction={row.original} accounts={accounts} />
          {getSystemTransactionKind(row.original, generatedPostingIds) ? (
            <span
              className="shrink-0 rounded border border-emerald-800 bg-emerald-950/40 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-emerald-300"
              title='Automatically generated and read-only'
            >
              Auto
            </span>
          ) : null}
        </div>
      ),
      size: 220,
      minSize: 120,
    },
    {
      accessorKey: 'category_id',
      header: ({ column }: { column: Column<Transaction, unknown> }) => (
        <Button
          variant="ghost"
          onClick={() => column.toggleSorting(column.getIsSorted() === 'asc')}
          className={TRANSACTION_HEADER_BUTTON_CLASSNAME}
        >
          Category
        </Button>
      ),
      cell: ({ row }: CellContext<Transaction, unknown>) => (
        <div className={`min-w-0 truncate text-[13px] ${row.original.category_has_value ? 'text-slate-300' : 'text-slate-400 italic'}`}>
          {row.original.category_display}
        </div>
      ),
      sortingFn: (rowA: Row<Transaction>, rowB: Row<Transaction>) =>
        (rowA.original.category_display ?? '').toLowerCase().localeCompare((rowB.original.category_display ?? '').toLowerCase()),
      filterFn: nullFilter,
      size: 170,
      minSize: 104,
    },
    {
      accessorKey: 'memo',
      header: () => (
        <span className={TRANSACTION_HEADER_LABEL_CLASSNAME}>Memo</span>
      ),
      cell: ({ getValue }: CellContext<Transaction, unknown>) => (
        <div className="min-w-0 truncate text-[12px] text-slate-400">
          {(getValue() as string) || ''}
        </div>
      ),
      size: 140,
      minSize: 64,
    },
    {
      id: 'outflow',
      header: ({ column }: { column: Column<Transaction, unknown> }) => (
        <div className="text-right">
          <Button
            variant="ghost"
            onClick={() => column.toggleSorting(column.getIsSorted() === 'asc')}
            className={TRANSACTION_HEADER_BUTTON_CLASSNAME}
          >
            Out
          </Button>
        </div>
      ),
      accessorFn: (row: Transaction) => {
        const amount = row.amount ?? minorToAmount(row.amount_minor, minorUnit)
        return amount < 0 ? Math.abs(amount) : null
      },
      cell: ({ row }: CellContext<Transaction, unknown>) => {
        const amount = row.original.amount ?? minorToAmount(row.original.amount_minor, minorUnit)
        if (amount >= 0) {
          return <div className="text-right">&nbsp;</div>
        }
        return (
          <div className="text-right">
            <span className="inline-flex items-center justify-end font-mono text-[13px] font-extralight tabular-nums text-slate-300">
              {formatAmount(Math.abs(amount), numberFormat, minorUnit)}
            </span>
          </div>
        )
      },
      sortingFn: (rowA: Row<Transaction>, rowB: Row<Transaction>) =>
        Math.abs(Math.min(rowA.original.amount ?? minorToAmount(rowA.original.amount_minor, minorUnit), 0))
        - Math.abs(Math.min(rowB.original.amount ?? minorToAmount(rowB.original.amount_minor, minorUnit), 0)),
      size: 110,
      minSize: 84,
    },
    {
      id: 'inflow',
      header: ({ column }: { column: Column<Transaction, unknown> }) => (
        <div className="text-right">
          <Button
            variant="ghost"
            onClick={() => column.toggleSorting(column.getIsSorted() === 'asc')}
            className={TRANSACTION_HEADER_BUTTON_CLASSNAME}
          >
            In
          </Button>
        </div>
      ),
      accessorFn: (row: Transaction) => {
        const amount = row.amount ?? minorToAmount(row.amount_minor, minorUnit)
        return amount > 0 ? amount : null
      },
      cell: ({ row }: CellContext<Transaction, unknown>) => {
        const amount = row.original.amount ?? minorToAmount(row.original.amount_minor, minorUnit)
        if (amount <= 0) {
          return <div className="text-right">&nbsp;</div>
        }
        return (
          <div className="text-right">
            <span className="inline-flex items-center justify-end font-mono text-[13px] font-extralight tabular-nums text-slate-300">
              {formatAmount(amount, numberFormat, minorUnit)}
            </span>
          </div>
        )
      },
      sortingFn: (rowA: Row<Transaction>, rowB: Row<Transaction>) =>
        Math.max(rowA.original.amount ?? minorToAmount(rowA.original.amount_minor, minorUnit), 0)
        - Math.max(rowB.original.amount ?? minorToAmount(rowB.original.amount_minor, minorUnit), 0),
      size: 110,
      minSize: 84,
    },
    ...(isAccountView ? [{
      accessorKey: 'running_balance_minor',
      header: () => (
        <div className="text-right">
          <span className={TRANSACTION_HEADER_LABEL_CLASSNAME}>Balance</span>
        </div>
      ),
      cell: ({ getValue }: CellContext<Transaction, unknown>) => {
        const balanceCents = getValue() as number | undefined
        if (balanceCents === undefined || balanceCents === null) {
          return (
            <div className="flex items-center justify-end">
              <span className="font-mono text-[13px] text-slate-700">
                —
              </span>
            </div>
          )
        }
        const balance = minorToAmount(balanceCents, minorUnit)
        return (
          <div className="flex items-center justify-end">
            <span className={`font-mono text-[13px] font-extralight tabular-nums ${
              balance >= 0 ? 'text-emerald-300' : 'text-red-300'
            }`}>
              {balance < 0 ? '-' : ''}{formatAmount(Math.abs(balance), numberFormat, minorUnit)}
            </span>
          </div>
        )
      },
      size: 120,
      minSize: 92,
    }] : []),
    {
      id: 'cleared_status',
      header: () => (
        <div className="flex justify-center">
          <span className="sr-only">Cleared</span>
          <LockKeyhole className="h-3 w-3 text-slate-500" aria-hidden="true" />
        </div>
      ),
      cell: ({ row }: CellContext<Transaction, unknown>) => {
        const isCleared = Boolean(row.original.cleared_at)
        const isLocked = Boolean(row.original.reconciled_at)
        const isGenerated = getSystemTransactionKind(row.original, generatedPostingIds) !== null
        return (
          <button
            type="button"
            className={`inline-flex h-4 w-4 items-center justify-center rounded-full border transition-colors ${
              isLocked
                ? 'border-emerald-500 bg-emerald-900 text-emerald-300 cursor-default'
                : isCleared
                ? 'border-emerald-500 bg-emerald-950 text-emerald-300 hover:bg-emerald-900'
                : 'border-slate-600 text-transparent hover:border-slate-300 hover:bg-slate-800'
            }`}
            aria-label={isGenerated ? 'Automatically generated transaction (read-only)' : isLocked ? 'Transaction reconciled and locked' : isCleared ? 'Mark transaction uncleared' : 'Mark transaction cleared'}
            disabled={isLocked || isGenerated}
            title={isGenerated ? 'Automatically generated and read-only' : isLocked ? 'Locked' : isCleared ? 'Ticked' : 'Uncleared'}
            onClick={(event) => {
              event.stopPropagation()
              onToggleCleared?.(row.original.id, !isCleared)
            }}
          >
            {isLocked ? (
              <LockKeyhole className="h-2.5 w-2.5" />
            ) : (
              <Check className="h-2.5 w-2.5" />
            )}
          </button>
        )
      },
      size: 28,
      minSize: 24,
      maxSize: 32,
      enableResizing: false,
      enableSorting: false,
    },
  ].filter((column) => !('meta' in column) || column.meta?.isVisible !== false), [
    accounts,
    generatedPostingIds,
    isAccountView,
    onToggleCleared,
  ])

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
      return sanitizeColumnSizing(widths, columnConstraints)
    }

    const totalWidth = columnOrder.reduce((sum, columnId) => sum + widths[columnId], 0)

    if (totalWidth < viewportWidth && widths.memo !== undefined) {
      widths.memo += viewportWidth - totalWidth
    } else if (totalWidth > viewportWidth) {
      let overflow = totalWidth - viewportWidth
      const preferredShrink = ['memo', 'category_id', 'payee', 'account_id']
      const shrinkOrder = [
        ...preferredShrink.filter((columnId) => columnOrder.includes(columnId)),
        ...columnOrder.filter((columnId) => !preferredShrink.includes(columnId) && columnId !== 'select'),
      ]

      for (const columnId of shrinkOrder) {
        if (overflow <= 0) break

        const constraint = columnConstraints[columnId]
        if (!constraint) continue

        const reducible = widths[columnId] - constraint.min
        if (reducible <= 0) continue

        const reduction = Math.min(overflow, reducible)
        widths[columnId] -= reduction
        overflow -= reduction
      }
    }

    return sanitizeColumnSizing(widths, columnConstraints)
  }, [columnConstraints, columnOrder])

  const applyColumnSizing = useCallback((nextSizing: ColumnSizingState) => {
    columnSizingRef.current = nextSizing
    setColumnSizing((currentSizing) =>
      areColumnSizingStatesEqual(currentSizing, nextSizing) ? currentSizing : nextSizing,
    )
  }, [])

  const handleColumnSizingChange = useCallback<OnChangeFn<ColumnSizingState>>((updater) => {
    const previousSizing = columnSizingRef.current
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

    const nextSizing = fitColumnSizingToViewport(nextWidths, tableViewportWidth)

    applyColumnSizing(nextSizing)

    if (!areColumnSizingStatesEqual(previousSizing, nextSizing)) {
      onPersistColumnSizing?.(nextSizing)
    }
  }, [applyColumnSizing, columnConstraints, columnOrder, fitColumnSizingToViewport, onPersistColumnSizing, tableViewportWidth])

  const handleCancelEdit = useMemo(
    () => () => {
      setEditingRowId(null)
      setIsAddingNew(false)
      setNewTransaction(null)
      setIsSubmittingNew(false)
      setIsSubmittingEdit(null)
    },
    [],
  )

  const saveEditTransaction = useCallback(
    async (transaction: Transaction, recurrence: RecurrenceEditorValue) => {
      if (!onSaveTransaction) return
      setIsSubmittingEdit(transaction.id)

      try {
        await onSaveTransaction(transaction, recurrence)
        setEditingRowId(null)
        setIsSubmittingEdit(null)
      } catch {
        setIsSubmittingEdit(null)
      }
    },
    [onSaveTransaction],
  )

  const handleSaveEdit = useMemo(
    () => async (transaction: Transaction, recurrence: RecurrenceEditorValue) => {
      if (transaction.reconciled_at) {
        setPendingReconciledEdit({ transaction, recurrence })
        return
      }

      await saveEditTransaction(transaction, recurrence)
    },
    [saveEditTransaction],
  )

  const startNewRow = useCallback(
    (carryOver?: { date: string; account_id: string }) => {
      const today = toLocalDateString()
      const defaultAccountId = carryOver?.account_id || currentAccountId || (accounts.length > 0 ? accounts[0].id : '')
      const newTxn: Omit<Transaction, 'id'> = {
        ledger_id: '',
        account_id: defaultAccountId,
        date: carryOver?.date || today,
        payee: '',
        category_id: '',
        amount: 0,
        amount_minor: 0,
        memo: '',
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        display_payee: '',
        account_name: accounts.find((account) => account.id === defaultAccountId)?.name || '',
        category_display: 'Uncategorized',
        category_has_value: false,
        is_transfer: false,
        account_is_closed: false,
        transfer_account_id: null,
        transfer_account_name: '',
        transfer_account_is_closed: false,
        budget_impact: true,
        running_balance_minor: 0,
        import_id: null,
        recurring_occurrence_id: null,
        cleared_at: null,
        reconciled_at: null,
        transfer_pair_id: null,
        transfer_type: null,
      }

      setNewTransaction(newTxn)
      setIsAddingNew(true)
      setEditingRowId(null)
      // A fresh key resets the row's fields and refocuses the date with its calendar open.
      setNewRowKey((key) => key + 1)
    },
    [accounts, currentAccountId],
  )

  const handleAddNew = useCallback(() => startNewRow(), [startNewRow])

  useEffect(() => {
    if (triggerAddNew) {
      // Keep an in-progress new row instead of wiping what was typed.
      if (!isAddingNewRef.current) handleAddNew()
      onAddNewTriggered?.()
    }
  }, [triggerAddNew, handleAddNew, onAddNewTriggered])

  useEffect(() => {
    setEditingRowId(null)
    setIsAddingNew(false)
    setNewTransaction(null)
    setIsSubmittingNew(false)
    setIsSubmittingEdit(null)
  }, [currentAccountId, isAccountView])

  const saveNew = useCallback(
    async (transaction: Transaction, recurrence: RecurrenceEditorValue, addAnother: boolean) => {
      if (!onCreateTransaction) return
      setIsSubmittingNew(true)

      try {
        const { id: _id, ...transactionData } = transaction
        await onCreateTransaction(transactionData, recurrence)
        if (addAnother) {
          startNewRow({ date: transaction.date, account_id: transaction.account_id })
        } else {
          setNewTransaction(null)
          setIsAddingNew(false)
        }
        setIsSubmittingNew(false)
      } catch {
        setIsSubmittingNew(false)
      }
    },
    [onCreateTransaction, startNewRow],
  )

  const handleSaveNew = useCallback(
    (transaction: Transaction, recurrence: RecurrenceEditorValue) => saveNew(transaction, recurrence, false),
    [saveNew],
  )
  const handleSaveNewAndAddAnother = useCallback(
    (transaction: Transaction, recurrence: RecurrenceEditorValue) => saveNew(transaction, recurrence, true),
    [saveNew],
  )

  const stableHandlers = useMemo(
    () => ({
      handleStartEdit: (transactionId: string) => {
        setEditingRowId(transactionId)
        setIsAddingNew(false)
      },
    }),
    [],
  )

  const table = useReactTable({
    data: transactions,
    columns,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    enableRowSelection: (row) => getSystemTransactionKind(row.original, generatedPostingIds) === null,
    enableColumnResizing: true,
    columnResizeMode: 'onChange',
    getRowId: (row) => row.id,
    onSortingChange: setSorting,
    onColumnFiltersChange: setColumnFilters,
    onRowSelectionChange: setRowSelection,
    onColumnSizingChange: handleColumnSizingChange,
    onColumnSizingInfoChange: setColumnSizingInfo,
    filterFns: {
      ...tableFilters,
    },
    state: {
      sorting,
      columnFilters,
      rowSelection,
      columnSizing,
      columnSizingInfo,
    },
    meta: {
      dateFormat,
    },
  })

  const visibleColumns = table.getVisibleLeafColumns()
  const gridTemplateColumns = buildGridTemplateColumns(visibleColumns)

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

    const fittedSizing = fitColumnSizingToViewport(persistedColumnSizing ?? {}, tableViewportWidth)

    applyColumnSizing(fittedSizing)

    if (onPersistColumnSizing && !areColumnSizingStatesEqual(persistedColumnSizing ?? {}, fittedSizing)) {
      onPersistColumnSizing(fittedSizing)
    }
  }, [applyColumnSizing, columnSizingScopeKey, fitColumnSizingToViewport, onPersistColumnSizing, persistedColumnSizing, tableViewportWidth])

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

  const tableRows = table.getRowModel().rows

  const transactionGroups = useMemo(() => {
    if (!tableRows.length) return []
    if (effectiveTransactionGroupMode === 'none') {
      return [{ groupKey: '', rows: tableRows }]
    }

    const groups: { groupKey: string; rows: Row<Transaction>[] }[] = []
    let currentGroupKey = ''
    let currentGroup: Row<Transaction>[] = []

    tableRows.forEach((row) => {
      const rowGroupKey = getMonthKey(row.original.date)
      if (rowGroupKey !== currentGroupKey) {
        if (currentGroup.length > 0) {
          groups.push({ groupKey: currentGroupKey, rows: currentGroup })
        }
        currentGroupKey = rowGroupKey
        currentGroup = [row]
      } else {
        currentGroup.push(row)
      }
    })

    if (currentGroup.length > 0) {
      groups.push({ groupKey: currentGroupKey, rows: currentGroup })
    }

    return groups
  }, [effectiveTransactionGroupMode, tableRows])

  const flattenedRows = useMemo(() => {
    const result: VirtualRow[] = []
    let globalIndex = 0

    for (const group of transactionGroups) {
      if (effectiveTransactionGroupMode !== 'none') {
        result.push({
          type: 'group-header',
          groupKey: group.groupKey,
          transactions: group.rows.map((row) => row.original),
        })
      }

      for (const row of group.rows) {
        const isEditing = editingRowId === row.original.id && getSystemTransactionKind(row.original, generatedPostingIds) === null
        if (isEditing) {
          result.push({ type: 'edit-row', row, globalIndex })
        } else {
          result.push({ type: 'transaction', row, globalIndex })
        }
        globalIndex += 1
      }
    }

    return result
  }, [editingRowId, effectiveTransactionGroupMode, generatedPostingIds, transactionGroups])

  useEffect(() => {
    if (!mainScrollElement || !virtualizedBodyRef.current) return

    const updateScrollMargin = () => {
      if (!mainScrollElement || !virtualizedBodyRef.current) return

      const scrollRect = mainScrollElement.getBoundingClientRect()
      const bodyRect = virtualizedBodyRef.current.getBoundingClientRect()
      setScrollMargin(bodyRect.top - scrollRect.top + mainScrollElement.scrollTop)
    }

    updateScrollMargin()

    const resizeObserver = typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(updateScrollMargin)
      : null

    resizeObserver?.observe(mainScrollElement)
    resizeObserver?.observe(virtualizedBodyRef.current)
    window.addEventListener('resize', updateScrollMargin)

    return () => {
      resizeObserver?.disconnect()
      window.removeEventListener('resize', updateScrollMargin)
    }
  }, [mainScrollElement, effectiveTransactionGroupMode, isAddingNew, isLoading, transactions.length])

  const rowVirtualizer = useVirtualizer({
    count: flattenedRows.length,
    getScrollElement: () => mainScrollElement,
    estimateSize: (index) => {
      const item = flattenedRows[index]
      if (!item) return 42
      if (item.type === 'group-header') return 37
      if (item.type === 'edit-row') return isAccountView ? 44 : 83
      return 38
    },
    overscan: 5,
    scrollMargin,
    getItemKey: (index) => {
      const item = flattenedRows[index]
      if (!item) return index
      if (item.type === 'group-header') return `month-${item.groupKey}`
      if (item.type === 'edit-row') return `edit-${item.row.id}`
      return item.row.id
    },
  })

  const selectedTransactions = useMemo(() => {
    const rowsById = table.getRowModel().rowsById
    return Object.keys(rowSelection)
      .filter((id) => rowSelection[id] && rowsById[id])
      .map((id) => rowsById[id].original)
  }, [rowSelection, table, tableRows])

  const bulkActions = useBulkActions({
    selectedTransactions,
    setRowSelection,
    onBulkCategorize,
    onBulkMoveAccount,
    onBulkMakeTransfer,
    onBulkDelete,
  })

  const renderSkeletonRows = () =>
    Array.from({ length: 5 }, (_, index) => (
      <div
        key={`skeleton-${index}`}
        role="row"
        className="grid border-b border-slate-800"
        style={{ gridTemplateColumns }}
      >
        <div role="cell" className="flex items-center justify-center py-2">
          <Skeleton className="h-4 w-4 rounded bg-slate-800" />
        </div>
        {!isAccountView && (
          <div role="cell" className="flex items-center px-3 py-2">
            <Skeleton className="h-4 w-24 bg-slate-800" />
          </div>
        )}
        <div role="cell" className="flex items-center px-3 py-2">
          <Skeleton className="h-4 w-16 bg-slate-800" />
        </div>
        <div role="cell" className="flex min-w-0 items-center px-3 py-2">
          <Skeleton className="h-4 w-32 bg-slate-800" />
        </div>
        <div role="cell" className="flex min-w-0 items-center px-3 py-2">
          <Skeleton className="h-4 w-28 bg-slate-800" />
        </div>
        <div role="cell" className="flex min-w-0 items-center px-3 py-2">
          <Skeleton className="h-4 w-20 bg-slate-800" />
        </div>
        <div role="cell" className="flex items-center justify-end px-3 py-2">
          <Skeleton className="h-4 w-16 bg-slate-800" />
        </div>
        <div role="cell" className="flex items-center justify-end px-3 py-2">
          <Skeleton className="h-4 w-16 bg-slate-800" />
        </div>
        {isAccountView && (
          <div role="cell" className="flex items-center justify-end px-3 py-2">
            <Skeleton className="h-4 w-20 bg-slate-800" />
          </div>
        )}
      </div>
    ))

  const hasRows = flattenedRows.length > 0

  return (
    <div className="space-y-4">
      <BulkDeleteModal
        selectedTransactions={selectedTransactions}
        isOpen={showDeleteModal}
        onClose={() => setShowDeleteModal(false)}
        onConfirm={bulkActions.handleBulkDelete}
      />

      <BulkActionsToolbar
        selectedTransactions={selectedTransactions}
        onClearSelection={() => setRowSelection({})}
        onCategorize={bulkActions.handleBulkCategorize}
        onMakeTransfer={bulkActions.handleBulkMakeTransfer}
        onMoveAccount={bulkActions.handleBulkMoveAccount}
        onDelete={() => setShowDeleteModal(true)}
        onMarkCleared={onMarkCleared}
      />

      <ConfirmationDialog
        open={Boolean(bulkActions.pendingReconciledAction)}
        onOpenChange={(open) => {
          if (!open) bulkActions.cancelReconciledAction()
        }}
        title="Edit reconciled transactions?"
        description="Your selection includes reconciled transactions. You can still save changes, but the reconciled balance may no longer match your statement."
        confirmText="Save Changes"
        onConfirm={() => {
          void bulkActions.confirmReconciledAction().catch(() => {
            // Mutation hooks report failures; keep the selection available to retry.
          })
        }}
      />

      <ConfirmationDialog
        open={Boolean(pendingReconciledEdit)}
        onOpenChange={(open) => {
          if (!open) setPendingReconciledEdit(null)
        }}
        title="Edit reconciled transaction?"
        description="This transaction has already been reconciled. You can still save changes, but the reconciled balance may no longer match your statement."
        confirmText="Save Changes"
        onConfirm={() => {
          const pending = pendingReconciledEdit
          if (!pending) return
          setPendingReconciledEdit(null)
          void saveEditTransaction(pending.transaction, pending.recurrence)
        }}
      />

      <div className="overflow-hidden rounded-lg border border-slate-800">
        <div
          ref={tableViewportRef}
          className="overflow-x-auto"
          style={TRANSACTION_GRID_VARIABLE_STYLE(gridTemplateColumns)}
        >
          <div role="table" className="min-w-full text-sm" style={{ minWidth: table.getTotalSize(), width: '100%' }}>
          <div role="rowgroup" className="border-b border-slate-700">
            <div role="row" className="grid whitespace-nowrap bg-slate-800/80" style={TRANSACTION_GRID_STYLE}>
              {table.getHeaderGroups()[0]?.headers.map((header, index, headers) => {
                const isSelectColumn = header.id === 'select'
                const isCompactToggleColumn = header.id === 'cleared_status'
                const isNumericColumn = header.id === 'inflow' || header.id === 'outflow' || header.id === 'running_balance_minor'
                const selectAllHandler = isSelectColumn ? () => table.toggleAllPageRowsSelected() : undefined
                const canResize = header.column.getCanResize() && index < headers.length - 1
                const resizeLabel = `Resize ${COLUMN_LABELS[header.column.id] ?? header.column.id} column`
                return (
                  <div
                    role="columnheader"
                    key={header.id}
                    className={`relative group flex min-w-0 overflow-hidden whitespace-nowrap items-center py-2 text-left font-medium text-slate-300 ${
                      isSelectColumn
                        ? 'justify-center cursor-pointer'
                        : isCompactToggleColumn
                        ? 'justify-center px-0'
                        : isNumericColumn
                        ? 'justify-end px-3'
                        : 'px-3'
                    }`}
                    onClick={selectAllHandler}
                    onKeyDown={isSelectColumn ? (event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault()
                        selectAllHandler?.()
                      }
                    } : undefined}
                    tabIndex={isSelectColumn ? 0 : undefined}
                    aria-label={isSelectColumn ? 'Toggle select all rows' : undefined}
                  >
                    <div className={`min-w-0 overflow-hidden ${isSelectColumn || isCompactToggleColumn ? '' : isNumericColumn ? 'w-full pr-2 text-right' : 'pr-2'}`}>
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
                            header.column.getIsResizing()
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
          </div>

          <div role="rowgroup">
            {(recurringLoading
              || Boolean(recurringError)
              || recurringTransactions.length > 0
              || Boolean(recurringSweepStatus?.error)
              || Boolean(recurringSweepStatus?.result?.has_more_due)
              || Boolean(recurringSweepStatus?.result?.failed_rules.length))
              && onRetryRecurring
              && onRetryRecurringSweep
              && onUpdateRecurring
              && onStopRecurring
              && onEnterRecurring && (
                <RecurringTransactionRows
                  rules={recurringTransactions}
                  isLoading={recurringLoading}
                  error={recurringError}
                  sweepStatus={recurringSweepStatus}
                  isAccountView={isAccountView}
                  currentAccountId={currentAccountId}
                  dateFormat={dateFormat}
                  numberFormat={numberFormat}
                  minorUnit={minorUnit}
                  onRetry={onRetryRecurring}
                  onRetrySweep={onRetryRecurringSweep}
                  onUpdate={onUpdateRecurring}
                  onStop={onStopRecurring}
                  onEnter={onEnterRecurring}
                />
              )}

            {isAddingNew && newTransaction && (
              <TransactionRowEdit
                key={newRowKey}
                transaction={{ ...newTransaction, id: 'new' } as Transaction}
                onSave={handleSaveNew}
                onSaveAndAddAnother={handleSaveNewAndAddAnother}
                onCancel={handleCancelEdit}
                isAccountView={isAccountView}
                isLoading={isSubmittingNew}
                autoFocusDate
              />
            )}

            {isLoading ? (
              renderSkeletonRows()
            ) : hasRows ? (
              <div
                ref={virtualizedBodyRef}
                style={{ scrollbarGutter: 'stable' }}
              >
                <div
                  style={{
                    height: rowVirtualizer.getTotalSize(),
                    minWidth: table.getTotalSize(),
                    width: '100%',
                    position: 'relative',
                  }}
                >
                  {rowVirtualizer.getVirtualItems().map((virtualRow) => {
                    const item = flattenedRows[virtualRow.index]
                    if (!item) return null

                    return (
                      <div
                        key={virtualRow.key}
                        data-index={virtualRow.index}
                        style={{
                          position: 'absolute',
                          top: 0,
                          left: 0,
                          width: '100%',
                          transform: `translateY(${virtualRow.start - scrollMargin}px)`,
                        }}
                      >
                        {item.type === 'group-header' ? (
                          <TransactionGroupHeaderRow
                            groupKey={item.groupKey}
                            transactions={item.transactions}
                            numberFormat={numberFormat}
                            minorUnit={minorUnit}
                          />
                        ) : item.type === 'edit-row' ? (
                          <TransactionRowEdit
                            transaction={item.row.original}
                            onSave={handleSaveEdit}
                            onCancel={handleCancelEdit}
                            isAccountView={isAccountView}
                            isLoading={isSubmittingEdit === item.row.original.id}
                            allowRecurrence={!item.row.original.recurring_occurrence_id}
                            rowBackgroundClassName={getTransactionRowBackgroundClassName(item.globalIndex)}
                          />
                        ) : (
                          <MemoizedTransactionRow
                            row={item.row}
                            isSelected={item.row.getIsSelected()}
                            rowIndex={item.globalIndex}
                            onEdit={stableHandlers.handleStartEdit}
                            onViewGeneratedPosting={onViewGeneratedPosting}
                            onToggleCleared={onToggleCleared}
                            generatedPostingId={generatedPostingIds[item.row.original.id]}
                            canEdit={getSystemTransactionKind(item.row.original, generatedPostingIds) === null && !(item.row.original.account_is_closed) && !(item.row.original.is_transfer && item.row.original.transfer_account_is_closed)}
                          />
                        )}
                      </div>
                    )
                  })}
                </div>
              </div>
            ) : (
              <div role="row" className="border-slate-800">
                <div role="cell" className="min-h-[18rem] text-center flex items-center justify-center p-8">
                  <div className="flex flex-col items-center gap-4">
                    {accounts.length === 0 ? (
                      <>
                        <div className="w-12 h-12 rounded-xl bg-purple-950 flex items-center justify-center">
                          <Plus className="w-6 h-6 text-purple-500" />
                        </div>
                        <p className="text-slate-400">Create your first account to get started</p>
                        {onAddAccount && (
                          <div className="flex flex-col items-center gap-2">
                            <Button
                              onClick={onAddAccount}
                            >
                              <Plus className="w-4 h-4" />
                              Add Account
                            </Button>
                          </div>
                        )}
                      </>
                    ) : accounts.length > 0 && (allTransactions?.length || 0) === 0 ? (
                      <>
                        <div className="w-12 h-12 rounded-xl bg-purple-950 flex items-center justify-center">
                          <Plus className="w-6 h-6 text-purple-500" />
                        </div>
                        <p className="text-slate-400">No transactions yet</p>
                        {onAddTransaction && (
                          <div className="flex flex-col items-center gap-2">
                            <Button
                              onClick={onCreateTransaction ? handleAddNew : onAddTransaction}
                            >
                              <Plus className="w-4 h-4" />
                              Add Transaction
                            </Button>
                          </div>
                        )}
                      </>
                    ) : (
                      <>
                        <div className="w-12 h-12 rounded-xl bg-slate-900 flex items-center justify-center">
                          <FolderSearch2 className="w-12 h-12 text-slate-500" strokeWidth={1.5} />
                        </div>
                        <p className="text-slate-400">No transactions match your current filters</p>
                      </>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
        </div>
      </div>
      {/* Lets the last rows scroll above the floating bulk actions dock. */}
      {selectedTransactions.length > 0 && <div aria-hidden className="h-10" />}
    </div>
  )
}
