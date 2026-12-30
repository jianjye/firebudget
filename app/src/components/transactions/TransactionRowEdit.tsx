import { useCallback, useEffect, useState } from 'react'
import { ArrowRightLeft, Check, CreditCard, Handshake, Landmark, Loader2, RotateCw, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { useAccounts } from '@/hooks/useAccounts'
import { useCategoriesWithGroups } from '@/hooks/useCategories'
import { useLedgerFormat } from '@/hooks/useLedgerFormat'
import { amountToMinor, minorToAmount } from '@/lib/formatters'
import type { Transaction } from '@/types'
import { isSystemCategory } from '@/lib/systemCategories'
import { getTransferCategoryId, isGeneratedTransferPayee, isStartingBalance, logTransferType } from '@/lib/transferUtils'
import { AccountCellEditable } from './AccountCellEditable'
import { AmountCellEditable } from './AmountCellEditable'
import { CategoryCellEditable } from './CategoryCellEditable'
import { DateCellEditable } from './DateCellEditable'
import { MemoCellEditable } from './MemoCellEditable'
import { PayeeCellEditable } from './PayeeCellEditable'
import type { RecurrenceEditorValue } from './RecurrenceFields'

interface TransactionRowEditProps {
  transaction: Transaction
  onSave: (transaction: Transaction, recurrence: RecurrenceEditorValue) => Promise<void>
  /** New rows only: save, then start another new row. */
  onSaveAndAddAnother?: (transaction: Transaction, recurrence: RecurrenceEditorValue) => Promise<void>
  onCancel: () => void
  isAccountView?: boolean
  isLoading?: boolean
  rowBackgroundClassName?: string
  initialRecurrence?: RecurrenceEditorValue
  allowRecurrence?: boolean
  recurrenceCanDisable?: boolean
  lockTransferKind?: boolean
  autoFocusDate?: boolean
}

const STARTING_BALANCE_LOCK_TITLE = 'Starting Balance keeps its payee, category, and account. Edit the date or amount instead.'

function LockedCellValue({ value }: { value: string }) {
  return (
    <div
      className="flex items-center px-1.5 py-2 text-xs h-8 w-full min-w-0 rounded-md border border-slate-700 bg-slate-950 text-slate-400"
      title={STARTING_BALANCE_LOCK_TITLE}
    >
      <span className="truncate">{value}</span>
    </div>
  )
}

function RowActionTooltip({ label, shortcut, children }: { label: string; shortcut: string; children: React.ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side="top" className="flex items-center gap-2 px-2 py-1 text-xs">
        {label}
        <kbd className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 text-[11px] leading-none text-slate-400">
          {shortcut.split(' ').map((key) => (
            <span key={key} className={key === '⌘' ? 'text-sm leading-none' : undefined}>{key}</span>
          ))}
        </kbd>
      </TooltipContent>
    </Tooltip>
  )
}

const TRANSACTION_GRID_STYLE = {
  gridTemplateColumns: 'var(--transaction-grid-columns)',
} as const

interface TransactionFormData {
  id: string
  account_id: string
  to_account_id?: string
  date: string
  payee: string
  category_id: string
  amount: number
  memo: string
}

interface ValidationErrors {
  account_id?: string
  date?: string
  payee?: string
  category_id?: string
  amount?: string
  memo?: string
}

function saveErrorMessage(error: unknown) {
  if (error instanceof Error && error.message) return error.message
  if (typeof error === 'string' && error.trim()) return error
  if (typeof error === 'object' && error !== null && 'message' in error) {
    const message = (error as { message?: unknown }).message
    if (typeof message === 'string' && message.trim()) return message
  }
  return 'Unable to save this transaction. Please try again.'
}

export function TransactionRowEdit({
  transaction,
  onSave,
  onSaveAndAddAnother,
  onCancel,
  isAccountView = false,
  isLoading = false,
  rowBackgroundClassName = 'bg-slate-900',
  initialRecurrence,
  allowRecurrence = true,
  recurrenceCanDisable = true,
  lockTransferKind = false,
  autoFocusDate = false,
}: TransactionRowEditProps) {
  const { accounts = [] } = useAccounts()
  const { minorUnit } = useLedgerFormat()
  const { categories: categoriesArray = [] } = useCategoriesWithGroups()
  const startingBalanceLocked = isStartingBalance(transaction)
  const canRecur = allowRecurrence && !startingBalanceLocked
  const [formData, setFormData] = useState<TransactionFormData>({
    id: transaction.id,
    account_id: transaction.account_id,
    to_account_id: transaction.transfer_account_id || undefined,
    date: transaction.date,
    payee: transaction.payee || '',
    category_id: transaction.category_id || '',
    amount: transaction.amount ?? minorToAmount(transaction.amount_minor, minorUnit),
    memo: transaction.memo || '',
  })
  const [errors, setErrors] = useState<ValidationErrors>({})
  const [saveError, setSaveError] = useState<string | null>(null)
  const [isSaving, setIsSaving] = useState(false)
  const [isTransfer, setIsTransfer] = useState(
    Boolean(transaction.transfer_pair_id) || isGeneratedTransferPayee(transaction.payee),
  )
  const [recurrence, setRecurrence] = useState<RecurrenceEditorValue>(
    initialRecurrence ?? { enabled: false, interval_count: 1, interval_unit: 'month', end_date: null },
  )
  const transferDirection = formData.amount >= 0 ? 'inflow' : 'outflow'

  const getTransferIcon = () => {
    if (!isTransfer) return null

    switch (transaction.transfer_type) {
      case 'loan_payment':
        return <Handshake className="h-3 w-3 text-emerald-400" />
      case 'loan_draw':
        return <CreditCard className="h-3 w-3 text-amber-400" />
      case 'loan_to_loan':
        return <Landmark className="h-3 w-3 text-sky-400" />
      case 'regular_transfer':
      default:
        return <ArrowRightLeft className="h-3 w-3 text-purple-400" />
    }
  }

  const updateField = useCallback((field: keyof TransactionFormData, value: string | number | undefined) => {
    setFormData((current) => ({ ...current, [field]: value }))
    if (errors[field as keyof ValidationErrors]) {
      setErrors((current) => ({ ...current, [field]: undefined }))
    }
  }, [errors])

  const handlePayeeChange = useCallback((value: string, transferFlag?: boolean, selectedAccountId?: string) => {
    updateField('payee', value)
    const isTransferByFormat = isGeneratedTransferPayee(value)
    setIsTransfer(!!transferFlag || isTransferByFormat)

    let effectiveAccountId = selectedAccountId
    if (isTransferByFormat && !selectedAccountId && transaction.transfer_account_id) {
      effectiveAccountId = transaction.transfer_account_id
    }

    if ((transferFlag || isTransferByFormat) && effectiveAccountId) {
      updateField('to_account_id', effectiveAccountId)

      const sourceAccount = accounts.find((account) => account.id === formData.account_id)
      const destinationAccount = accounts.find((account) => account.id === effectiveAccountId)
      const transferCategoryId = getTransferCategoryId(sourceAccount, destinationAccount)

      if (transferCategoryId) {
        updateField('category_id', transferCategoryId)
        logTransferType(sourceAccount, destinationAccount, 'Form UI', transferCategoryId)
      } else {
        const transferCategory = categoriesArray.find((category) => isSystemCategory(category, 'transfer'))
        if (transferCategory) {
          updateField('category_id', transferCategory.id)
          logTransferType(sourceAccount, destinationAccount, 'Form UI', transferCategory.id)
        }
      }
    } else {
      updateField('to_account_id', undefined)
      const currentCategory = categoriesArray.find((category) => category.id === formData.category_id)
      if (currentCategory && isSystemCategory(currentCategory, 'transfer')) {
        updateField('category_id', '')
      }
    }
  }, [accounts, categoriesArray, formData.account_id, formData.category_id, transaction.transfer_account_id, updateField])

  // A known payee pre-fills the category it was last used with, but never replaces one already
  // chosen. Hidden, deleted, and account-activity categories (other than inflow) are skipped.
  // The lookup is async, so it is dropped if the payee has changed since.
  const handlePayeeCategory = useCallback((payee: string, categoryId: string) => {
    const category = categoriesArray.find((candidate) => candidate.id === categoryId)
    if (!category || (category.is_system_category && !isSystemCategory(category, 'inflow'))) return
    const normalizedPayee = payee.trim().toLowerCase()
    setFormData((current) => (
      current.category_id || current.payee.trim().toLowerCase() !== normalizedPayee
        ? current
        : { ...current, category_id: categoryId }
    ))
  }, [categoriesArray])

  useEffect(() => {
    if (formData.category_id && errors.category_id) setErrors((current) => ({ ...current, category_id: undefined }))
  }, [errors.category_id, formData.category_id])

  const validateForm = useCallback(() => {
    const nextErrors: ValidationErrors = {}
    if (!formData.account_id) nextErrors.account_id = 'Account is required'
    if (!formData.date) {
      nextErrors.date = 'Date is required'
    } else if (!/^\d{4}-\d{2}-\d{2}$/.test(formData.date)) {
      nextErrors.date = 'Invalid date format'
    }
    if (!formData.payee.trim()) nextErrors.payee = 'Payee is required'
    if (!formData.category_id && !isTransfer) nextErrors.category_id = 'Category is required'

    setErrors(nextErrors)
    return Object.keys(nextErrors).length === 0
  }, [formData, isTransfer])

  const saveTransaction = useCallback(async (addAnother: boolean) => {
    if (!validateForm() || isSaving) return
    const save = addAnother && onSaveAndAddAnother ? onSaveAndAddAnother : onSave
    setIsSaving(true)
    setSaveError(null)
    try {
      const transactionData: Transaction = {
        ...transaction,
        id: formData.id,
        account_id: formData.account_id,
        category_id: formData.category_id,
        date: formData.date,
        payee: formData.payee,
        amount: formData.amount,
        amount_minor: amountToMinor(formData.amount, minorUnit),
        memo: formData.memo,
        transfer_account_id: null,
        to_account_id: formData.to_account_id || undefined,
      }

      await save(transactionData, recurrence)
    } catch (error) {
      setSaveError(saveErrorMessage(error))
    } finally {
      setIsSaving(false)
    }
  }, [formData, isSaving, minorUnit, onSave, onSaveAndAddAnother, recurrence, transaction, validateForm])

  const handleSave = useCallback(() => saveTransaction(false), [saveTransaction])
  const handleSaveAndAddAnother = useCallback(() => saveTransaction(true), [saveTransaction])

  useEffect(() => {
    const handleEscapeKey = (event: KeyboardEvent) => {
      // Radix marks Escape handled when it closes a calendar, dropdown, or select; a second Escape cancels the row.
      if (event.key !== 'Escape' || event.defaultPrevented) return

      const hasOpenOverlay = document.querySelector('[data-radix-popper-content-wrapper], [role="listbox"]')
      if (!hasOpenOverlay) {
        onCancel()
      }
    }

    document.addEventListener('keydown', handleEscapeKey)
    return () => document.removeEventListener('keydown', handleEscapeKey)
  }, [onCancel])

  const handleKeyDownCapture = useCallback((event: React.KeyboardEvent) => {
    // Cmd+Enter anywhere in a new row (fields, action buttons, or the All Accounts footer)
    // saves it and starts another, before fields handle Enter.
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && onSaveAndAddAnother) {
      event.preventDefault()
      event.stopPropagation()
      handleSaveAndAddAnother()
    }
  }, [handleSaveAndAddAnother, onSaveAndAddAnother])

  const handleKeyDown = useCallback((event: React.KeyboardEvent) => {
    // Buttons (Cancel, Save and add another, select triggers) handle their own Enter.
    if (event.target instanceof HTMLButtonElement) return
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      handleSave()
    }
  }, [handleSave])

  const rowActions = (
    <TooltipProvider delayDuration={300}>
      <div className="flex items-center justify-end gap-1 w-full">
        <RowActionTooltip label="Save" shortcut="Enter">
          <Button
            size="icon"
            className="h-7 w-7 bg-purple-700 hover:bg-purple-600 text-white"
            onClick={handleSave}
            disabled={isSaving || isLoading}
            aria-label="Save"
          >
            {isSaving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
          </Button>
        </RowActionTooltip>
        {onSaveAndAddAnother && (
          <RowActionTooltip label="Save and add another" shortcut="⌘ Enter">
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7 border border-purple-700/70 text-purple-300 hover:bg-purple-950 hover:border-purple-500 hover:text-purple-100"
              onClick={handleSaveAndAddAnother}
              disabled={isSaving || isLoading}
              aria-label="Save and add another"
            >
              <RotateCw className="h-3.5 w-3.5" />
            </Button>
          </RowActionTooltip>
        )}
        <RowActionTooltip label="Cancel" shortcut="Esc">
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7 border border-slate-700 text-slate-400 hover:bg-slate-800 hover:border-slate-600 hover:text-slate-200"
            onClick={onCancel}
            disabled={isSaving || isLoading}
            aria-label="Cancel editing"
          >
            <X className="h-3.5 w-3.5" />
          </Button>
        </RowActionTooltip>
      </div>
    </TooltipProvider>
  )

  return (
    <div onKeyDownCapture={handleKeyDownCapture}>
      <div
        role="row"
        className={`grid border-b-0 ${rowBackgroundClassName}`}
        style={TRANSACTION_GRID_STYLE}
        onKeyDown={handleKeyDown}
      >
        <div role="cell" className="flex overflow-hidden items-center justify-center px-0.5 py-1.5" />

        {!isAccountView && (
          <div role="cell" className="flex min-w-0 overflow-hidden items-center px-0.5 py-1.5">
            {startingBalanceLocked ? (
              <LockedCellValue value={transaction.account_name ?? ''} />
            ) : (
              <AccountCellEditable
                value={formData.account_id}
                onChange={(value) => updateField('account_id', value)}
                accounts={accounts}
                error={errors.account_id}
                disabled={isSaving}
              />
            )}
          </div>
        )}

        <div
          role="cell"
          className="flex min-w-0 overflow-hidden items-center px-0.5 py-1.5"
        >
          <DateCellEditable
            value={formData.date}
            onChange={(value) => updateField('date', value)}
            error={errors.date}
            disabled={isSaving}
            recurrence={canRecur ? recurrence : undefined}
            onRecurrenceChange={canRecur ? setRecurrence : undefined}
            recurrenceCanDisable={recurrenceCanDisable}
            autoFocus={autoFocusDate}
          />
        </div>

        <div role="cell" className="flex min-w-0 overflow-hidden items-center px-0.5 py-1.5">
          <div className="flex items-center gap-2 w-full">
            {isTransfer && <div className="flex-shrink-0">{getTransferIcon()}</div>}
            <div className="min-w-0 flex-1">
              {startingBalanceLocked ? (
                <LockedCellValue value={transaction.payee} />
              ) : (
                <PayeeCellEditable
                  value={formData.payee}
                  onChange={handlePayeeChange}
                  error={errors.payee}
                  disabled={isSaving}
                  currentAccountId={formData.account_id}
                  transferDirection={transferDirection}
                  amount={formData.amount}
                  onEnterSave={handleSave}
                  onEscapeCancel={onCancel}
                  transferMode={lockTransferKind ? (isTransfer ? 'transfer-only' : 'regular-only') : 'flexible'}
                  onPayeeCategory={handlePayeeCategory}
                />
              )}
            </div>
          </div>
        </div>

        <div role="cell" className="flex min-w-0 overflow-hidden items-center px-0.5 py-1.5">
          {startingBalanceLocked ? (
            <LockedCellValue value={transaction.category_display ?? ''} />
          ) : (
            <CategoryCellEditable
              value={formData.category_id}
              onChange={(value) => updateField('category_id', value)}
              categories={categoriesArray}
              error={errors.category_id}
              disabled={isSaving}
              isTransfer={isTransfer}
            />
          )}
        </div>

        <div role="cell" className="flex min-w-0 overflow-hidden items-center px-0.5 py-1.5">
          <MemoCellEditable
            value={formData.memo}
            onChange={(value) => updateField('memo', value)}
            error={errors.memo}
            disabled={isSaving}
            onEnterSave={handleSave}
            onEscapeCancel={onCancel}
          />
        </div>

        <div role="cell" className="flex min-w-0 overflow-hidden items-center justify-end px-0.5 py-1.5">
          <AmountCellEditable
            mode="outflow"
            value={formData.amount}
            onChange={(value) => updateField('amount', value)}
            error={errors.amount}
            disabled={isSaving}
            onEnterSave={handleSave}
            onEscapeCancel={onCancel}
          />
        </div>

        <div role="cell" className="flex min-w-0 overflow-hidden items-center justify-end px-0.5 py-1.5">
          <AmountCellEditable
            mode="inflow"
            value={formData.amount}
            onChange={(value) => updateField('amount', value)}
            error={errors.amount}
            disabled={isSaving}
            onEnterSave={handleSave}
            onEscapeCancel={onCancel}
          />
        </div>

        {isAccountView && (
          <div
            role="cell"
            className="flex items-center justify-end pl-0.5 pr-2 py-1.5"
          >
            {rowActions}
          </div>
        )}
      </div>

      {!isAccountView && (
        <div role="row" className="border-b border-slate-800 bg-slate-900/30">
          <TooltipProvider delayDuration={300}>
            <div className="flex items-center justify-end gap-1.5 py-1.5 px-4">
              <RowActionTooltip label="Save" shortcut="Enter">
                <Button
                  size="sm"
                  className="h-7 gap-1.5 border border-transparent pl-2.5 pr-3 text-xs bg-purple-700 hover:bg-purple-600 text-white"
                  onClick={handleSave}
                  disabled={isSaving || isLoading}
                >
                  {isSaving ? <Loader2 className="size-3.5 animate-spin" /> : <Check className="size-3.5" />}
                  {isSaving ? 'Saving...' : 'Save'}
                </Button>
              </RowActionTooltip>
              {onSaveAndAddAnother && (
                <RowActionTooltip label="Save and add another" shortcut="⌘ Enter">
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-7 gap-1.5 pl-2.5 pr-3 text-xs border border-purple-700/70 text-purple-300 hover:bg-purple-950 hover:border-purple-500 hover:text-purple-100"
                    onClick={handleSaveAndAddAnother}
                    disabled={isSaving || isLoading}
                  >
                    <RotateCw className="size-3.5" />
                    Save & add another
                  </Button>
                </RowActionTooltip>
              )}
              <RowActionTooltip label="Cancel" shortcut="Esc">
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 gap-1.5 pl-2.5 pr-3 text-xs border border-slate-700 text-slate-400 hover:bg-slate-800 hover:border-slate-600 hover:text-slate-200"
                  onClick={onCancel}
                  disabled={isSaving || isLoading}
                >
                  <X className="size-3.5" />
                  Cancel
                </Button>
              </RowActionTooltip>
            </div>
          </TooltipProvider>
        </div>
      )}

      {saveError && (
        <div
          role="alert"
          className="border-b border-red-900/60 bg-red-950/30 px-4 py-2 text-xs text-red-300"
        >
          {saveError}
        </div>
      )}
    </div>
  )
}
