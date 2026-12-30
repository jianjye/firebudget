import { useMemo, useState } from 'react'
import { useAppStore } from '@/stores/appStore'
import {
  AlertCircle,
  CalendarClock,
  ChevronDown,
  ChevronRight,
  Ellipsis,
  Pencil,
  Play,
  RefreshCw,
  Square,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ConfirmationDialog } from '@/components/ui/confirmation-dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Skeleton } from '@/components/ui/skeleton'
import type { RecurringSweepStatus } from '@/hooks/useRecurringTransactions'
import { formatAmount, formatDate, minorToAmount } from '@/lib/formatters'
import type {
  DateFormat,
  NumberFormat,
  RecurringRule,
  Transaction,
  UpdateRecurringRuleInput,
} from '@/types'
import type { RecurrenceEditorValue } from './RecurrenceFields'
import { TransactionRowEdit } from './TransactionRowEdit'

const TRANSACTION_GRID_STYLE = {
  gridTemplateColumns: 'var(--transaction-grid-columns)',
} as const

interface RecurringTransactionRowsProps {
  rules: RecurringRule[]
  isLoading: boolean
  error: unknown
  sweepStatus?: RecurringSweepStatus
  isAccountView: boolean
  currentAccountId?: string
  dateFormat: DateFormat
  numberFormat: NumberFormat
  minorUnit: number
  onRetry: () => void | Promise<unknown>
  onRetrySweep: () => Promise<unknown>
  onUpdate: (id: string, input: UpdateRecurringRuleInput) => Promise<void>
  onStop: (id: string, expectedRevision: number) => Promise<void>
  onEnter: (id: string) => Promise<unknown>
}

// The end date is inclusive: a rule has ended once its next date is past it.
function hasEnded(rule: RecurringRule) {
  return Boolean(rule.end_date && rule.next_date > rule.end_date)
}

function cadenceLabel(rule: RecurringRule, dateFormat: DateFormat) {
  const unit = rule.interval_count === 1 ? rule.interval_unit : `${rule.interval_unit}s`
  const cadence = `Every ${rule.interval_count} ${unit}`
  if (!rule.end_date) return cadence
  const end = formatDate(rule.end_date, dateFormat)
  return hasEnded(rule) ? `${cadence} · ended ${end}` : `${cadence} · until ${end}`
}

function actionErrorMessage(error: unknown, fallback: string) {
  if (error instanceof Error && error.message) return error.message
  if (typeof error === 'string' && error.trim()) return error
  if (typeof error === 'object' && error !== null && 'message' in error) {
    const message = (error as { message?: unknown }).message
    if (typeof message === 'string' && message.trim()) return message
  }
  return fallback
}

function isBlocked(rule: RecurringRule) {
  return Boolean(rule.source_account_is_closed || rule.destination_account_is_closed)
}

function blockedAccountLabel(rule: RecurringRule) {
  const names = [
    rule.source_account_is_closed ? rule.source_account_name : null,
    rule.destination_account_is_closed ? rule.destination_account_name : null,
  ].filter((name): name is string => Boolean(name))
  return names.length ? `Blocked: ${names.join(', ')}` : null
}

function contextualAmount(rule: RecurringRule, currentAccountId?: string) {
  if (rule.rule_kind === 'regular') return rule.amount_minor
  return currentAccountId && currentAccountId === rule.destination_account_id
    ? Math.abs(rule.amount_minor)
    : -Math.abs(rule.amount_minor)
}

function contextualPayee(rule: RecurringRule, currentAccountId?: string) {
  if (rule.rule_kind === 'regular') return rule.payee
  if (currentAccountId && currentAccountId === rule.destination_account_id) {
    return `Transfer from ${rule.source_account_name ?? 'account'}`
  }
  return `Transfer to ${rule.destination_account_name ?? 'account'}`
}

function asTransaction(
  rule: RecurringRule,
  minorUnit: number,
  currentAccountId?: string,
): Transaction {
  const isTransfer = rule.rule_kind === 'transfer'
  const showDestinationSide = isTransfer && currentAccountId === rule.destination_account_id
  const amountMinor = showDestinationSide
    ? Math.abs(rule.amount_minor)
    : isTransfer
      ? -Math.abs(rule.amount_minor)
      : rule.amount_minor
  return {
    id: rule.id,
    ledger_id: rule.ledger_id,
    account_id: showDestinationSide
      ? rule.destination_account_id ?? rule.source_account_id
      : rule.source_account_id,
    category_id: rule.category_id,
    category_has_value: Boolean(rule.category_id),
    payee: isTransfer
      ? `Transfer: ${showDestinationSide
        ? rule.source_account_name ?? 'Source'
        : rule.destination_account_name ?? 'Destination'}`
      : rule.payee,
    memo: rule.memo,
    amount_minor: amountMinor,
    amount: minorToAmount(amountMinor, minorUnit),
    date: rule.next_date,
    transfer_pair_id: isTransfer ? `projected-${rule.id}` : null,
    transfer_account_id: showDestinationSide
      ? rule.source_account_id
      : rule.destination_account_id,
    transfer_type: isTransfer ? 'regular_transfer' : null,
    budget_impact: false,
    running_balance_minor: 0,
    import_id: null,
    recurring_occurrence_id: null,
    cleared_at: null,
    reconciled_at: null,
    account_name: showDestinationSide
      ? rule.destination_account_name ?? ''
      : rule.source_account_name ?? '',
    category_display: rule.category_display ?? (rule.category_id ? 'Unknown category' : 'Uncategorized'),
    display_payee: contextualPayee(rule, currentAccountId),
    account_is_closed: showDestinationSide
      ? rule.destination_account_is_closed ?? false
      : rule.source_account_is_closed ?? false,
    transfer_account_name: showDestinationSide
      ? rule.source_account_name ?? ''
      : rule.destination_account_name ?? '',
    transfer_account_is_closed: showDestinationSide
      ? rule.source_account_is_closed ?? false
      : rule.destination_account_is_closed ?? false,
    to_account_id: showDestinationSide
      ? rule.source_account_id
      : rule.destination_account_id ?? undefined,
    is_transfer: isTransfer,
    created_at: rule.created_at,
    updated_at: rule.updated_at,
  }
}

export function RecurringTransactionRows({
  rules,
  isLoading,
  error,
  sweepStatus,
  isAccountView,
  currentAccountId,
  dateFormat,
  numberFormat,
  minorUnit,
  onRetry,
  onRetrySweep,
  onUpdate,
  onStop,
  onEnter,
}: RecurringTransactionRowsProps) {
  const activeLedgerId = useAppStore((state) => state.activeLedgerId)
  const scopeKey = `${activeLedgerId ?? 'no-ledger'}:${currentAccountId ?? 'all'}`
  const expanded = useAppStore((state) => state.transactionViews[scopeKey]?.recurringExpanded ?? false)
  const updateTransactionView = useAppStore((state) => state.updateTransactionView)
  const [editingRuleId, setEditingRuleId] = useState<string | null>(null)
  const [editingExpectedRevision, setEditingExpectedRevision] = useState<number | null>(null)
  const [pendingStop, setPendingStop] = useState<RecurringRule | null>(null)
  const [pendingActionId, setPendingActionId] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const editingRule = useMemo(
    () => rules.find((rule) => rule.id === editingRuleId) ?? null,
    [editingRuleId, rules],
  )
  const warning = sweepStatus?.error
    ?? (sweepStatus?.result?.has_more_due
      ? 'More overdue recurring transactions remain to be generated.'
      : sweepStatus?.result?.failed_rules.length
        ? `${sweepStatus.result.failed_rules.length} recurring schedule${sweepStatus.result.failed_rules.length === 1 ? '' : 's'} could not be generated.`
        : null)

  const startEditing = (rule: RecurringRule) => {
    setEditingRuleId(rule.id)
    setEditingExpectedRevision(rule.revision)
  }

  const stopEditing = () => {
    setEditingRuleId(null)
    setEditingExpectedRevision(null)
  }

  const handleEnter = async (rule: RecurringRule) => {
    setActionError(null)
    setPendingActionId(rule.id)
    try {
      await onEnter(rule.id)
    } catch (error) {
      setActionError(actionErrorMessage(error, 'Failed to enter recurring transaction.'))
    } finally {
      setPendingActionId(null)
    }
  }

  const handleStop = async () => {
    if (!pendingStop) return
    setActionError(null)
    setPendingActionId(pendingStop.id)
    try {
      await onStop(pendingStop.id, pendingStop.revision)
      setPendingStop(null)
      if (editingRuleId === pendingStop.id) stopEditing()
    } catch (error) {
      setActionError(actionErrorMessage(error, 'Failed to stop recurring transaction.'))
      setPendingStop(null)
      try {
        await onRetry()
      } catch {
        // The action error remains visible; a later manual retry can refetch again.
      }
    } finally {
      setPendingActionId(null)
    }
  }

  const handleRetrySweep = async () => {
    setActionError(null)
    try {
      await onRetrySweep()
    } catch (error) {
      setActionError(actionErrorMessage(error, 'Failed to retry recurring transactions.'))
    }
  }

  const renderAmount = (amountMinor: number, mode: 'inflow' | 'outflow') => {
    const value = minorToAmount(amountMinor, minorUnit)
    const visible = mode === 'inflow' ? value > 0 : value < 0
    if (!visible) return null
    return (
      <span className={`font-mono text-xs font-extralight tabular-nums ${mode === 'inflow' ? 'text-emerald-400' : 'text-red-400'}`}>
        {formatAmount(Math.abs(value), numberFormat, minorUnit)}
      </span>
    )
  }

  return (
    <>
      <ConfirmationDialog
        open={Boolean(pendingStop)}
        onOpenChange={(open) => {
          if (!open && !pendingActionId) setPendingStop(null)
        }}
        title="Stop recurring transaction?"
        description="No future transactions will be generated. Transactions already created will stay unchanged."
        confirmText="Stop Recurring"
        variant="destructive"
        isLoading={Boolean(pendingStop && pendingActionId === pendingStop.id)}
        onConfirm={() => void handleStop()}
      />

      <div
        role="row"
        className="grid border-b border-slate-700 bg-slate-800/80"
        style={TRANSACTION_GRID_STYLE}
      >
        <div role="cell" className="col-[1/-1] flex items-center justify-between px-3 py-2">
          <button
            type="button"
            className="flex cursor-pointer items-center gap-2 text-left text-xs font-semibold text-slate-100"
            onClick={() => updateTransactionView(scopeKey, { recurringExpanded: !expanded })}
            aria-expanded={expanded}
            aria-label={isLoading ? 'Recurring' : `Recurring ${rules.length}`}
          >
            {expanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
            <CalendarClock className="h-3.5 w-3.5 text-purple-400" />
            Recurring
            {!isLoading && (
              <span className="rounded-full bg-slate-700 px-1.5 py-0.5 text-[10px] font-medium text-slate-300">
                {rules.length}
              </span>
            )}
          </button>
          {warning && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 gap-1.5 text-[11px] text-amber-300 hover:text-amber-200"
              onClick={() => void handleRetrySweep()}
            >
              <RefreshCw className="h-3 w-3" />
              Retry catch-up
            </Button>
          )}
        </div>
      </div>

      {expanded && warning && (
        <div role="row" className="grid border-b border-amber-900/60 bg-amber-950/30" style={TRANSACTION_GRID_STYLE}>
          <div role="cell" className="col-[1/-1] flex items-center gap-2 px-4 py-2 text-xs text-amber-200">
            <AlertCircle className="h-3.5 w-3.5 shrink-0" />
            {warning}
          </div>
        </div>
      )}

      {expanded && actionError && (
        <div role="row" className="grid border-b border-red-900/50 bg-red-950/20" style={TRANSACTION_GRID_STYLE}>
          <div role="alert" className="col-[1/-1] flex items-center gap-2 px-4 py-2 text-xs text-red-300">
            <AlertCircle className="h-3.5 w-3.5 shrink-0" />
            {actionError}
          </div>
        </div>
      )}

      {expanded && error && (
        <div role="row" className="grid border-b border-red-900/50 bg-red-950/20" style={TRANSACTION_GRID_STYLE}>
          <div role="cell" className="col-[1/-1] flex items-center justify-between px-4 py-2 text-xs text-red-300">
            <span>Recurring transactions could not be loaded.</span>
            <Button type="button" variant="ghost" size="sm" className="h-7" onClick={onRetry}>Retry</Button>
          </div>
        </div>
      )}

      {expanded && isLoading && Array.from({ length: 2 }, (_, index) => (
        <div key={index} role="row" className="grid border-b border-slate-800 bg-slate-900/60" style={TRANSACTION_GRID_STYLE}>
          <div role="cell" className="col-[1/-1] px-4 py-2"><Skeleton className="h-4 w-2/3 bg-slate-800" /></div>
        </div>
      ))}

      {expanded && !isLoading && !error && rules.map((rule, index) => {
        if (editingRule?.id === rule.id) {
          const recurrence: RecurrenceEditorValue = {
            enabled: true,
            interval_count: rule.interval_count,
            interval_unit: rule.interval_unit,
            end_date: rule.end_date,
          }
          return (
            <TransactionRowEdit
              key={rule.id}
              transaction={asTransaction(rule, minorUnit, currentAccountId)}
              initialRecurrence={recurrence}
              recurrenceCanDisable={false}
              lockTransferKind
              onCancel={stopEditing}
              isAccountView={isAccountView}
              isLoading={pendingActionId === rule.id}
              rowBackgroundClassName={index % 2 === 0 ? 'bg-purple-950/20' : 'bg-purple-950/10'}
              onSave={async (transaction, nextRecurrence) => {
                setPendingActionId(rule.id)
                try {
                  const editingDestinationSide = rule.rule_kind === 'transfer'
                    && currentAccountId === rule.destination_account_id
                  await onUpdate(rule.id, {
                    source_account_id: editingDestinationSide
                      ? transaction.to_account_id ?? transaction.transfer_account_id ?? rule.source_account_id
                      : transaction.account_id,
                    destination_account_id: rule.rule_kind === 'transfer'
                      ? editingDestinationSide
                        ? transaction.account_id
                        : transaction.to_account_id ?? transaction.transfer_account_id
                      : null,
                    category_id: rule.rule_kind === 'regular' ? transaction.category_id : null,
                    payee: rule.rule_kind === 'regular' ? transaction.payee : '',
                    memo: transaction.memo,
                    amount_minor: rule.rule_kind === 'transfer'
                      ? Math.abs(transaction.amount_minor)
                      : transaction.amount_minor,
                    start_date: transaction.date,
                    interval_count: nextRecurrence.interval_count,
                    interval_unit: nextRecurrence.interval_unit,
                    end_date: nextRecurrence.end_date,
                    expected_revision: editingExpectedRevision ?? rule.revision,
                  })
                  stopEditing()
                } finally {
                  setPendingActionId(null)
                }
              }}
            />
          )
        }

        const amountMinor = contextualAmount(rule, currentAccountId)
        const blocked = isBlocked(rule)
        const ended = hasEnded(rule)
        const failure = sweepStatus?.result?.failed_rules.find(
          (failedRule) => failedRule.recurring_transaction_id === rule.id,
        )
        return (
          <div
            key={rule.id}
            role="row"
            className={`grid cursor-pointer border-b border-slate-800 transition-colors hover:bg-purple-950/20 ${index % 2 === 0 ? 'bg-purple-950/10' : 'bg-slate-900/30'}`}
            style={TRANSACTION_GRID_STYLE}
            onClick={() => startEditing(rule)}
          >
            <div role="cell" className="flex items-center justify-center px-0 py-2 text-purple-400">
              <CalendarClock className="h-3.5 w-3.5" />
            </div>
            {!isAccountView && (
              <div role="cell" className="min-w-0 truncate px-3 py-2 text-xs text-slate-300">
                {rule.rule_kind === 'transfer'
                  ? `${rule.source_account_name ?? 'Account'} → ${rule.destination_account_name ?? 'Account'}`
                  : rule.source_account_name}
              </div>
            )}
            <div role="cell" className="px-3 py-2 font-mono text-xs text-slate-300">
              {ended ? <span className="font-sans text-slate-500">Ended</span> : formatDate(rule.next_date, dateFormat)}
            </div>
            <div role="cell" className="min-w-0 px-3 py-2">
              <div className="truncate text-xs font-medium text-slate-100">{contextualPayee(rule, currentAccountId)}</div>
              <div className={`truncate text-[10px] ${blocked || failure ? 'text-amber-300' : 'text-purple-300'}`}>
                {blockedAccountLabel(rule) ?? (failure ? `Needs attention: ${failure.message}` : cadenceLabel(rule, dateFormat))}
              </div>
            </div>
            <div role="cell" className="min-w-0 truncate px-3 py-2 text-xs text-slate-400">
              {rule.rule_kind === 'transfer' ? 'Transfer' : rule.category_display ?? 'Uncategorized'}
            </div>
            <div role="cell" className="min-w-0 truncate px-3 py-2 text-xs text-slate-500">
              {rule.memo ?? ''}
            </div>
            <div role="cell" className="flex items-center justify-end px-3 py-2">
              {renderAmount(amountMinor, 'outflow')}
            </div>
            <div role="cell" className="flex items-center justify-end px-3 py-2">
              {renderAmount(amountMinor, 'inflow')}
            </div>
            {isAccountView && <div role="cell" />}
            <div role="cell" className="flex items-center justify-center px-0 py-2">
              <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button
                      type="button"
                      className="cursor-pointer rounded p-1 text-slate-500 hover:bg-slate-800 hover:text-slate-200"
                      aria-label={`Recurring actions for ${contextualPayee(rule, currentAccountId)}`}
                      onClick={(event) => event.stopPropagation()}
                    >
                      <Ellipsis className="h-3.5 w-3.5" />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent
                    align="end"
                    className="min-w-40"
                    onClick={(event) => event.stopPropagation()}
                  >
                    <DropdownMenuItem className="cursor-pointer" onSelect={() => startEditing(rule)}>
                      <Pencil className="h-3.5 w-3.5" /> Edit schedule
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      className="cursor-pointer"
                      disabled={blocked || ended || pendingActionId === rule.id}
                      onSelect={() => void handleEnter(rule)}
                    >
                      <Play className="h-3.5 w-3.5" /> Enter transaction
                    </DropdownMenuItem>
                    <DropdownMenuItem className="cursor-pointer text-red-400 focus:text-red-300" onSelect={() => setPendingStop(rule)}>
                      <Square className="h-3.5 w-3.5" /> Stop recurring
                    </DropdownMenuItem>
                  </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>
        )
      })}
    </>
  )
}
