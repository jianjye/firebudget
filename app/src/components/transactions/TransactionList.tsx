import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react'
import type { ColumnFiltersState } from '@tanstack/react-table'
import type { DateRange } from 'react-day-picker'
import {
  Banknote,
  Calendar as CalendarIcon,
  CreditCard,
  Gem,
  Handshake,
  PackageSearch,
  Rows4,
  Settings,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { toast } from 'sonner'
import { Calendar } from '@/components/ui/calendar'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { AccountFormModal } from '@/components/accounts/AccountFormModal'
import { SimpleCsvImportModal } from '@/components/csv-import/SimpleCsvImportModal'
import { useAccounts, useAccount } from '@/hooks/useAccounts'
import { useLedgerFormat } from '@/hooks/useLedgerFormat'
import { useTransactions, useAccountTransactions, useReconciliationSummary, useTransactionMutations } from '@/hooks/useTransactions'
import {
  useRecurringMutations,
  useRecurringSweepStatus,
  useRecurringTransactions,
} from '@/hooks/useRecurringTransactions'
import { filterAndSortTransactions } from '@/lib/arquero-utils'
import { type DateRangeType } from '@/lib/dateUtils'
import type { DateFilterValue } from '@/lib/tableFilters'
import { amountToMinor, formatCurrency, formatCurrencyFromMinor } from '@/lib/formatters'
import { normalizeTransferDirection } from '@/lib/transferUtils'
import { pickCsvFile } from '@/lib/fileDialogs'
import {
  normalizeTransactionViewState,
  type TransactionGroupMode,
  useAppStore,
} from '@/stores/appStore'
import { cn } from '@/lib/utils'
import {
  ErrorState,
  LoadingState,
  LoanInterestMatchStatementDialog,
  LoanInterestPostingDetailDialog,
  LoanInterestRateChangeDialog,
  LoanInterestRecalculationDialog,
  LoanInterestSettingsOverview,
  LoanInterestSetupDialog,
  formatRate,
  localDateIso,
} from '@/components/loan-interest'
import { useCmdShortcut } from '@/hooks/useCmdShortcut'
import { useLoanInterest, useLoanInterestMutations, useLoanInterestProjection, useLoanInterestRecalculationPreview, useLoanInterestSweepStatus } from '@/hooks/useLoanInterest'
import { SearchInput } from './SearchInput'
import { TransactionTable } from './TransactionTable'
import type { RecurrenceEditorValue } from './RecurrenceFields'

interface TransactionListProps {
  accountId: string | null
}

function formatStoredDate(date: Date): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function parseStoredDate(date: string | null): Date | undefined {
  if (!date) return undefined
  return new Date(`${date}T00:00:00`)
}

export function TransactionList({ accountId }: TransactionListProps) {
  const { currency: ledgerCurrency, numberFormat, minorUnit } = useLedgerFormat()
  const activeLedgerId = useAppStore((state) => state.activeLedgerId)
  const updateTransactionView = useAppStore((state) => state.updateTransactionView)
  const { accounts: openAccounts = [], closedAccounts = [], totalActiveBalance } = useAccounts()
  const { account: specificAccount } = useAccount(accountId ?? '')
  const {
    createTransaction,
    updateTransaction,
    bulkUpdateTransactions,
    bulkDeleteTransactions,
    bulkMakeTransfer,
    setTransactionCleared,
    bulkSetTransactionsCleared,
    reconcileClearedTransactions,
  } = useTransactionMutations()
  const {
    createRecurring,
    updateRecurring,
    stopRecurring,
    enterRecurring,
    materializeDue,
  } = useRecurringMutations()

  const [showAccountForm, setShowAccountForm] = useState(false)
  const [showCreateAccountModal, setShowCreateAccountModal] = useState(false)
  const [triggerAddNew, setTriggerAddNew] = useState(false)
  const [csvImportFile, setCsvImportFile] = useState<{ path: string; name: string } | null>(null)
  const [showDateRangePopover, setShowDateRangePopover] = useState(false)
  const [customDateRangeDraft, setCustomDateRangeDraft] = useState<DateRange | undefined>(undefined)
  const [showReconcileConfirm, setShowReconcileConfirm] = useState(false)
  const [showLoanSetup, setShowLoanSetup] = useState(false)
  const [showLoanInterestDetails, setShowLoanInterestDetails] = useState(false)
  const [showLoanRateChange, setShowLoanRateChange] = useState(false)
  const [showLoanRecalculation, setShowLoanRecalculation] = useState(false)
  const [showLoanStatementMatch, setShowLoanStatementMatch] = useState(false)
  const [loanPostingId, setLoanPostingId] = useState<string | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  void fileInputRef

  const transactionViewScopeKey = `${activeLedgerId ?? 'no-ledger'}:${accountId ?? 'all'}`
  const storedTransactionView = useAppStore(
    (state) => state.transactionViews[transactionViewScopeKey],
  )
  const transactionView = useMemo(
    () => normalizeTransactionViewState(storedTransactionView),
    [storedTransactionView, transactionViewScopeKey],
  )
  const {
    selectedDateRange,
    isCustomRangeMode,
    customDateRange,
    globalSearch,
    transactionGroupMode,
    uncategorizedOnly,
    columnSizing,
  } = transactionView

  const deferredGlobalSearch = useDeferredValue(globalSearch)
  const isAccountView = Boolean(accountId)
  const allAccounts = useMemo(() => [...openAccounts, ...closedAccounts], [openAccounts, closedAccounts])

  useEffect(() => {
    setCustomDateRangeDraft(undefined)
  }, [transactionViewScopeKey])

  const activeCustomDateRange = useMemo(() => {
    const from = parseStoredDate(customDateRange.from)
    const to = parseStoredDate(customDateRange.to)
    if (!from || !to) return undefined
    return { from, to } satisfies DateRange
  }, [customDateRange.from, customDateRange.to])

  const displayedCustomDateRange = customDateRangeDraft ?? activeCustomDateRange

  const columnFilters = useMemo<ColumnFiltersState>(() => {
    const filters: ColumnFiltersState = []

    if (isCustomRangeMode && customDateRange.from && customDateRange.to) {
      filters.push({
        id: 'date',
        value: {
          type: 'custom',
          customRange: {
            from: parseStoredDate(customDateRange.from) ?? new Date(),
            to: parseStoredDate(customDateRange.to) ?? new Date(),
          },
        } satisfies DateFilterValue,
      })
    } else if (selectedDateRange !== 'allDates') {
      filters.push({
        id: 'date',
        value: {
          type: 'preset',
          preset: selectedDateRange,
        } satisfies DateFilterValue,
      })
    }

    if (uncategorizedOnly) {
      filters.push({ id: 'category_id', value: null })
    }

    return filters
  }, [customDateRange.from, customDateRange.to, isCustomRangeMode, selectedDateRange, uncategorizedOnly])

  const accountTransactionsQuery = useAccountTransactions(accountId ?? undefined)
  const allTransactionsQuery = useTransactions({ enabled: !accountId })
  const transactionsQuery = isAccountView ? accountTransactionsQuery : allTransactionsQuery
  const recurringQuery = useRecurringTransactions(accountId ?? undefined)
  const recurringSweepStatus = useRecurringSweepStatus()

  const allTransactions = transactionsQuery.data ?? []
  const uncategorizedCount = useMemo(
    () => allTransactions.filter((transaction) => !transaction.category_id).length,
    [allTransactions],
  )
  const transactionsLoading = transactionsQuery.isLoading
  const transactionsError = transactionsQuery.error

  const transactions = useMemo(() => {
    return filterAndSortTransactions(allTransactions, {
      search: deferredGlobalSearch || undefined,
    })
  }, [allTransactions, deferredGlobalSearch])

  const currentAccount = isAccountView ? specificAccount : null
  const currentBalance = isAccountView ? (specificAccount?.current_balance ?? 0) : totalActiveBalance
  const canUseNewTransactionShortcut = isAccountView && Boolean(currentAccount) && !currentAccount?.is_closed
  useCmdShortcut('n', canUseNewTransactionShortcut, () => setTriggerAddNew(true))
  const isLoanAccount = currentAccount?.account_type === 'loan'
  const loanInterestQuery = useLoanInterest(isLoanAccount ? accountId ?? undefined : undefined)
  const loanSweepStatus = useLoanInterestSweepStatus()
  const loanSweepFailure = loanSweepStatus.data?.result?.failures.find(
    (failure) => failure.account_id === accountId,
  )
  const {
    materializeLoanInterestDue,
    materializeMutation,
  } = useLoanInterestMutations()
  const loanInterestDetails = loanInterestQuery.data
  const loanRecalculationPreview = useLoanInterestRecalculationPreview(
    isLoanAccount ? accountId ?? undefined : undefined,
    Boolean(loanInterestDetails?.settings?.enabled),
  )
  const generatedPostingIds = useMemo(
    () => Object.fromEntries(
      allTransactions
        .filter((transaction) => transaction.loan_interest_posting_id)
        .map((transaction) => [transaction.id, transaction.loan_interest_posting_id as string]),
    ),
    [allTransactions],
  )
  const currentLoanMonth = useMemo(() => {
    const now = new Date()
    return { year: now.getFullYear(), month: now.getMonth() + 1 }
  }, [])
  const currentLoanRate = useMemo(() => {
    if (!loanInterestDetails) return undefined
    const today = localDateIso()
    return [...loanInterestDetails.rates]
      .filter((rate) => rate.effective_date <= today)
      .sort((left, right) => right.effective_date.localeCompare(left.effective_date))[0]
  }, [loanInterestDetails])
  const interestProjection = useLoanInterestProjection(
    isLoanAccount && loanInterestDetails?.settings?.enabled ? accountId ?? undefined : undefined,
    currentLoanMonth.year,
    currentLoanMonth.month,
  )
  const projectedInterestLabel = interestProjection.data
    ? formatCurrencyFromMinor(interestProjection.data.interest_amount_minor, ledgerCurrency, numberFormat, minorUnit)
    : null
  const { data: reconciliationSummary } = useReconciliationSummary(accountId ?? undefined)
  // Show a placeholder rather than a misleading $0.00 while loading or on error.
  const clearedBalanceLabel = reconciliationSummary
    ? formatCurrencyFromMinor(reconciliationSummary.cleared_balance_minor, ledgerCurrency, numberFormat, minorUnit)
    : '—'
  const unclearedBalanceLabel = reconciliationSummary
    ? formatCurrencyFromMinor(
      amountToMinor(currentBalance, minorUnit) - reconciliationSummary.cleared_balance_minor,
      ledgerCurrency,
      numberFormat,
      minorUnit,
    )
    : '—'
  const readyToLockCount = reconciliationSummary?.ready_to_lock_count ?? 0
  const canReconcile = readyToLockCount > 0
  useCmdShortcut('l', canReconcile, () => setShowReconcileConfirm(true))

  const handleSearchChange = useCallback((event: ChangeEvent<HTMLInputElement>) => {
    updateTransactionView(transactionViewScopeKey, { globalSearch: event.target.value })
  }, [transactionViewScopeKey, updateTransactionView])

  const handleSearchClear = useCallback(() => {
    updateTransactionView(transactionViewScopeKey, { globalSearch: '' })
  }, [transactionViewScopeKey, updateTransactionView])

  const handleUncategorizedFilter = useCallback(() => {
    updateTransactionView(transactionViewScopeKey, { uncategorizedOnly: !uncategorizedOnly })
  }, [transactionViewScopeKey, uncategorizedOnly, updateTransactionView])

  const handleMonthlyGroupsToggle = useCallback(() => {
    const nextMode: TransactionGroupMode = transactionGroupMode === 'month' ? 'none' : 'month'
    updateTransactionView(transactionViewScopeKey, { transactionGroupMode: nextMode })
  }, [transactionGroupMode, transactionViewScopeKey, updateTransactionView])

  const handlePresetDateRangeSelect = useCallback((preset: DateRangeType) => {
    updateTransactionView(transactionViewScopeKey, {
      selectedDateRange: preset,
      isCustomRangeMode: false,
      customDateRange: {
        from: null,
        to: null,
      },
    })
    setCustomDateRangeDraft(undefined)
  }, [transactionViewScopeKey, updateTransactionView])

  const handleApplyCustomDateRange = useCallback(() => {
    if (!customDateRangeDraft?.from || !customDateRangeDraft?.to) return

    updateTransactionView(transactionViewScopeKey, {
      isCustomRangeMode: true,
      customDateRange: {
        from: formatStoredDate(customDateRangeDraft.from),
        to: formatStoredDate(customDateRangeDraft.to),
      },
    })
    setShowDateRangePopover(false)
  }, [customDateRangeDraft, transactionViewScopeKey, updateTransactionView])

  const handleClearCustomDateRange = useCallback(() => {
    setCustomDateRangeDraft(undefined)
    updateTransactionView(transactionViewScopeKey, {
      selectedDateRange: 'allDates',
      isCustomRangeMode: false,
      customDateRange: {
        from: null,
        to: null,
      },
    })
  }, [transactionViewScopeKey, updateTransactionView])

  const handleCsvImport = async () => {
    try {
      const selectedFile = await pickCsvFile()
      if (!selectedFile) return
      setCsvImportFile(selectedFile)
    } catch (error: any) {
      toast.error(error?.message || 'Unable to open the file picker')
    }
  }

  const handleBulkCategorize = useCallback(async (transactionIds: string[], categoryId: string) => {
    await bulkUpdateTransactions(transactionIds, { category_id: categoryId })
  }, [bulkUpdateTransactions])

  const handleBulkMoveAccount = useCallback(async (transactionIds: string[], nextAccountId: string) => {
    await bulkUpdateTransactions(transactionIds, { account_id: nextAccountId })
  }, [bulkUpdateTransactions])

  const handleBulkMakeTransfer = useCallback(async (transactionIds: string[], destinationAccountId: string) => {
    await bulkMakeTransfer(transactionIds, destinationAccountId)
  }, [bulkMakeTransfer])

  const handleBulkDelete = useCallback(async (transactionIds: string[]) => {
    await bulkDeleteTransactions(transactionIds)
  }, [bulkDeleteTransactions])

  const handleToggleCleared = useCallback(async (transactionId: string, cleared: boolean) => {
    await setTransactionCleared(transactionId, cleared)
  }, [setTransactionCleared])

  const handleMarkCleared = useCallback(async (transactionIds: string[]) => {
    await bulkSetTransactionsCleared(transactionIds)
  }, [bulkSetTransactionsCleared])

  const handleReconcileCleared = useCallback(async () => {
    if (readyToLockCount === 0) return

    const result = await reconcileClearedTransactions(accountId ?? undefined)
    setShowReconcileConfirm(false)
    toast.success(`${result.locked_count} cleared transaction${result.locked_count === 1 ? '' : 's'} locked`)
  }, [accountId, reconcileClearedTransactions, readyToLockCount])

  const handlePersistColumnSizing = useCallback((nextColumnSizing: Record<string, number>) => {
    updateTransactionView(transactionViewScopeKey, { columnSizing: nextColumnSizing })
  }, [transactionViewScopeKey, updateTransactionView])

  const customDateLabel = displayedCustomDateRange?.from && displayedCustomDateRange?.to
    ? `${displayedCustomDateRange.from.toLocaleDateString()} - ${displayedCustomDateRange.to.toLocaleDateString()}`
    : 'Custom'

  const handleRetryLoanSweep = useCallback(async () => {
    try {
      await materializeLoanInterestDue()
    } catch {
      // The mutation stores the lifecycle error and displays its own toast.
    }
  }, [materializeLoanInterestDue])

  if (transactionsLoading) {
    return (
      <div className="text-center p-8">
        <p className="text-sm text-slate-400">Loading transactions...</p>
      </div>
    )
  }

  if (transactionsError) {
    return (
      <div className="text-center p-8">
        <p className="text-red-400">Error loading transactions</p>
        <p className="text-sm text-slate-400 mt-2">
          {transactionsError instanceof Error ? transactionsError.message : 'Unknown error'}
        </p>
      </div>
    )
  }

  const formatAccountType = (accountType: string) => {
    switch (accountType) {
      case 'cash':
        return 'Cash'
      case 'credit':
        return 'Credit'
      case 'loan':
        return 'Loan'
      case 'tracking':
        return 'Tracking'
      default:
        return accountType.charAt(0).toUpperCase() + accountType.slice(1)
    }
  }

  return (
    <div className="space-y-4 animate-fade-in">
      <div className="page-header px-6 pt-5 pb-4">
        <div className="flex flex-wrap justify-between items-start gap-4">
          <div className="flex items-center gap-5">
            <div className={`account-icon ${
              isAccountView && currentAccount
                ? currentAccount.account_type === 'credit'
                  ? 'account-icon-credit'
                  : currentAccount.account_type === 'loan'
                    ? 'account-icon-loan'
                    : currentAccount.account_type === 'tracking'
                      ? 'account-icon-tracking'
                      : ''
                : ''
            }`}>
              {isAccountView && currentAccount ? (
                currentAccount.account_type === 'credit' ? (
                  <CreditCard className="w-7 h-7 text-white" />
                ) : currentAccount.account_type === 'loan' ? (
                  <Handshake className="w-7 h-7 text-white" />
                ) : currentAccount.account_type === 'tracking' ? (
                  <Gem className="w-7 h-7 text-white" />
                ) : (
                  <Banknote className="w-7 h-7 text-white" />
                )
              ) : (
                <Banknote className="w-7 h-7 text-white" />
              )}
            </div>

            <div>
              <div className="flex items-center gap-3">
                <h1 className="text-2xl font-semibold text-slate-50 tracking-tight" style={{ fontFamily: 'Outfit Variable, Outfit, system-ui, sans-serif' }}>
                  {isAccountView ? currentAccount?.name || 'Account' : 'All Accounts'}
                </h1>
                {isAccountView && currentAccount && (
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => setShowAccountForm(true)}
                      className="p-1.5 rounded-lg text-slate-500 hover:text-slate-200 hover:bg-slate-800 transition-all"
                      title="Account Settings"
                    >
                      <Settings className="w-4 h-4" />
                    </button>
                  </div>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2 mt-2">
                <span className={`pill ${
                  isAccountView && currentAccount
                    ? currentAccount.account_type === 'credit'
                      ? 'pill-danger'
                      : currentAccount.account_type === 'loan'
                        ? 'pill-warning'
                        : currentAccount.account_type === 'tracking'
                          ? 'pill-accent'
                          : 'pill-brand'
                    : 'pill-brand'
                }`}>
                  {isAccountView && currentAccount
                    ? formatAccountType(currentAccount.account_type)
                    : `${openAccounts.length} accounts`}
                </span>
                {isLoanAccount && !loanInterestQuery.isLoading && !loanInterestQuery.error && !loanInterestDetails?.settings ? (
                  <Button type="button" variant="outline" size="sm" className="h-7 rounded-full text-xs" onClick={() => setShowLoanSetup(true)}>
                    Set up interest
                  </Button>
                ) : null}
                {isLoanAccount && loanInterestDetails?.settings ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-7 gap-1.5 rounded-full text-xs"
                    title="Loan interest settings"
                    onClick={() => setShowLoanInterestDetails(true)}
                    aria-haspopup="dialog"
                  >
                    <span className="sr-only">Loan interest: </span>
                    {currentLoanRate ? (
                      <span className="font-mono tabular-nums">{formatRate(currentLoanRate.annual_rate_micropct)}</span>
                    ) : (
                      <span className="text-amber-300">No rate</span>
                    )}
                    {loanInterestDetails.settings.enabled && projectedInterestLabel ? (
                      <>
                        <span className="text-slate-600" aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums text-amber-300">{projectedInterestLabel}</span>
                      </>
                    ) : null}
                    {!loanInterestDetails.settings.enabled ? (
                      <>
                        <span className="text-slate-600" aria-hidden="true">·</span>
                        <span className="text-slate-400">paused</span>
                      </>
                    ) : null}
                  </Button>
                ) : null}
              </div>
            </div>
          </div>

          <div className="ml-auto text-right">
            <div className="grid grid-cols-[auto_auto_auto_auto_auto] items-end justify-end gap-x-2 whitespace-nowrap tabular-nums">
              <p className="text-right text-[10px] uppercase tracking-[0.1em] text-slate-500">Cleared</p>
              <span aria-hidden="true" />
              <p className="text-right text-[10px] uppercase tracking-[0.1em] text-slate-500">Uncleared</p>
              <span aria-hidden="true" />
              <p className="text-right text-[10px] uppercase tracking-[0.1em] text-slate-500">Balance</p>

              <p className="mt-1 text-right font-mono text-sm font-extralight text-slate-200">
                {clearedBalanceLabel}
              </p>
              <span className="mt-1 text-sm font-semibold text-slate-300">+</span>
              <p className="mt-1 text-right font-mono text-sm font-extralight text-slate-200">
                {unclearedBalanceLabel}
              </p>
              <span className="mt-1 text-sm font-semibold text-slate-300">=</span>
              <p
                className={`mt-1 text-right font-mono text-xl font-medium tracking-tight ${
                  currentBalance >= 0 ? 'text-emerald-400' : 'text-red-400'
                }`}
              >
                {formatCurrency(currentBalance, ledgerCurrency, numberFormat, minorUnit)}
              </p>
            </div>
          </div>
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => setTriggerAddNew(true)}
            disabled={isAccountView && currentAccount?.is_closed}
            title={isAccountView && currentAccount?.is_closed ? 'Cannot add transactions to closed accounts' : canUseNewTransactionShortcut ? 'Add a new transaction (⌘ N)' : 'Add a new transaction'}
          >
            Add Transaction
            {canUseNewTransactionShortcut && (
              <kbd className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 text-[11px] font-normal text-slate-400"><span className="text-base leading-none">⌘</span><span className="leading-none">N</span></kbd>
            )}
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={isAccountView ? currentAccount?.is_closed : openAccounts.length === 0}
            onClick={handleCsvImport}
            title={isAccountView && currentAccount?.is_closed ? 'Cannot import transactions to closed accounts' : 'Import transactions from file'}
          >
            Import from File
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => setShowReconcileConfirm(true)}
            disabled={!canReconcile}
            title={canReconcile ? 'Lock cleared transactions (⌘ L)' : 'Clear transactions before reconciling'}
          >
            Reconcile
            <kbd className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-800 px-1.5 py-0.5 text-[11px] font-normal text-slate-400"><span className="text-base leading-none">⌘</span><span className="leading-none">L</span></kbd>
          </Button>
        </div>

        <div className="border-t border-slate-800 pt-3 mt-3">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <SearchInput
                value={globalSearch}
                onChange={handleSearchChange}
                onClear={handleSearchClear}
                placeholder="Search transactions..."
                className="flex-1 min-w-[140px] max-w-64"
              />

              <TooltipProvider delayDuration={300}>
                <div className="inline-flex h-9 overflow-hidden rounded-md border border-slate-700 bg-slate-950 divide-x divide-slate-800">
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        variant="ghost"
                        size="icon"
                        onClick={handleUncategorizedFilter}
                        aria-pressed={uncategorizedOnly}
                        aria-label={
                          uncategorizedCount > 0
                            ? `Uncategorized transactions (${uncategorizedCount})`
                            : 'Uncategorized transactions'
                        }
                        className={cn(
                          'h-9 w-9 rounded-none border-0 hover:ring-0',
                          uncategorizedOnly
                            ? 'bg-purple-700 text-white hover:bg-purple-600'
                            : 'text-slate-300 hover:bg-slate-800 hover:text-slate-100',
                        )}
                      >
                        <PackageSearch className="h-3.5 w-3.5" />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent side="top">
                      {uncategorizedCount > 0
                        ? `Uncategorized (${uncategorizedCount})`
                        : 'Uncategorized'}
                    </TooltipContent>
                  </Tooltip>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        variant="ghost"
                        size="icon"
                        onClick={handleMonthlyGroupsToggle}
                        aria-pressed={transactionGroupMode === 'month'}
                        aria-label="Monthly groups"
                        className={cn(
                          'h-9 w-9 rounded-none border-0 hover:ring-0',
                          transactionGroupMode === 'month'
                            ? 'bg-purple-700 text-white hover:bg-purple-600'
                            : 'text-slate-300 hover:bg-slate-800 hover:text-slate-100',
                        )}
                      >
                        <Rows4 className="h-3.5 w-3.5" />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent side="top">Monthly groups</TooltipContent>
                  </Tooltip>
                </div>
              </TooltipProvider>
            </div>

            <div className="flex shrink-0 items-center gap-2 justify-end">
              <Tabs
                value={isCustomRangeMode ? 'custom' : selectedDateRange}
                onValueChange={(value) => {
                  if (value !== 'custom') {
                    handlePresetDateRangeSelect(value as DateRangeType)
                  }
                }}
              >
                <TabsList className="h-9 rounded-md border border-slate-700 bg-slate-950 p-0.5 gap-0.5">
                  <TabsTrigger
                    className="h-8 px-2 xl:px-3 text-xs hover:my-0.5 hover:h-7 data-[state=active]:my-0.5 data-[state=active]:h-7"
                    value="thisMonth"
                  >
                    This Month
                  </TabsTrigger>
                  <TabsTrigger
                    className="h-8 px-2 xl:px-3 text-xs hover:my-0.5 hover:h-7 data-[state=active]:my-0.5 data-[state=active]:h-7"
                    value="latest3Months"
                  >
                    3 Months
                  </TabsTrigger>
                  <TabsTrigger
                    className="h-8 px-2 xl:px-3 text-xs hover:my-0.5 hover:h-7 data-[state=active]:my-0.5 data-[state=active]:h-7"
                    value="thisYear"
                  >
                    This Year
                  </TabsTrigger>
                  <TabsTrigger
                    className="h-8 px-2 xl:px-3 text-xs hover:my-0.5 hover:h-7 data-[state=active]:my-0.5 data-[state=active]:h-7"
                    value="allDates"
                  >
                    All Dates
                  </TabsTrigger>
                  <Popover open={showDateRangePopover} onOpenChange={setShowDateRangePopover}>
                    <PopoverTrigger asChild>
                      <button
                        type="button"
                        title="Custom date range"
                        aria-label={customDateLabel}
                        className={cn(
                          'inline-flex h-8 items-center justify-center gap-1.5 whitespace-nowrap rounded-sm px-2 xl:px-3 text-xs font-medium transition-all cursor-pointer hover:my-0.5 hover:h-7',
                          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-purple-600 focus-visible:ring-offset-2',
                          isCustomRangeMode
                            ? 'my-0.5 h-7 bg-slate-800 text-slate-100 shadow-sm'
                            : 'text-slate-100 hover:bg-slate-800',
                        )}
                      >
                        <CalendarIcon className="w-3.5 h-3.5" />
                        <span className={cn('font-medium', !isCustomRangeMode && 'hidden xl:inline')}>{customDateLabel}</span>
                      </button>
                    </PopoverTrigger>
                    <PopoverContent className="w-auto p-0" align="end">
                      <div className="p-3">
                        <Calendar
                          mode="range"
                          selected={displayedCustomDateRange}
                          onSelect={setCustomDateRangeDraft}
                          numberOfMonths={2}
                        />
                        <div className="flex justify-between pt-3">
                          <Button variant="ghost" size="sm" onClick={handleClearCustomDateRange}>
                            Clear
                          </Button>
                          <Button size="sm" onClick={handleApplyCustomDateRange}>
                            Apply
                          </Button>
                        </div>
                      </div>
                    </PopoverContent>
                  </Popover>
                </TabsList>
              </Tabs>
            </div>
          </div>
        </div>
      </div>

      {isLoanAccount && accountId ? (
        <div className="space-y-3 empty:hidden">
          {loanSweepStatus.data?.error ? (
            <ErrorState
              message={loanSweepStatus.data.error}
              onRetry={() => void handleRetryLoanSweep()}
              retrying={materializeMutation.isPending}
            />
          ) : null}
          {loanSweepFailure ? (
            <ErrorState
              message={loanSweepFailure.message}
              onRetry={() => void handleRetryLoanSweep()}
              retrying={materializeMutation.isPending}
            />
          ) : null}
          {loanSweepStatus.data?.result?.has_more_due ? (
            <ErrorState
              message="Some completed loan-interest periods still need to be generated."
              onRetry={() => void handleRetryLoanSweep()}
              retrying={materializeMutation.isPending}
            />
          ) : null}
          {loanInterestQuery.isLoading ? (
            <LoadingState label="Loading loan-interest settings" />
          ) : loanInterestQuery.error ? (
            <ErrorState
              message="Unable to load loan-interest settings."
              onRetry={() => void loanInterestQuery.refetch()}
            />
          ) : null}
          {loanInterestDetails?.settings?.enabled && loanRecalculationPreview.data?.has_changes ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-amber-900 bg-amber-950 px-3 py-2 text-sm text-amber-200" role="status">
              <span>Loan interest needs refresh.</span>
              <Button type="button" size="sm" onClick={() => setShowLoanRecalculation(true)}>Review refresh</Button>
            </div>
          ) : null}
          {loanInterestDetails?.settings?.enabled && interestProjection.error ? (
            <ErrorState
              message="Unable to load projected interest."
              onRetry={() => void interestProjection.refetch()}
              retrying={interestProjection.isFetching}
            />
          ) : null}
        </div>
      ) : null}

      <TransactionTable
        transactions={transactions}
        allTransactions={allTransactions}
        accounts={allAccounts}
        currentAccountId={accountId ?? undefined}
        isAccountView={isAccountView}
        isLoading={transactionsLoading}
        recurringTransactions={recurringQuery.data ?? []}
        recurringLoading={recurringQuery.isLoading}
        recurringError={recurringQuery.error}
        recurringSweepStatus={recurringSweepStatus.data}
        onRetryRecurring={() => recurringQuery.refetch()}
        onRetryRecurringSweep={() => materializeDue()}
        onUpdateRecurring={async (id, input) => {
          await updateRecurring({ id, input })
        }}
        onStopRecurring={async (id, expectedRevision) => {
          await stopRecurring({ id, expectedRevision })
        }}
        onEnterRecurring={enterRecurring}
        generatedPostingIds={generatedPostingIds}
        onViewGeneratedPosting={(postingId) => setLoanPostingId(postingId)}
        onSaveTransaction={async (transaction, recurrence) => {
          const { id, ...rest } = transaction
          if (recurrence.enabled) {
            const existingTransfer = Boolean(transaction.transfer_pair_id)
            const recurringTransfer = existingTransfer || Boolean(rest.to_account_id)
            const transferAccountId = rest.to_account_id ?? rest.transfer_account_id
            const transfer = recurringTransfer && transferAccountId
              ? normalizeTransferDirection(
                  rest.account_id,
                  transferAccountId,
                  amountToMinor(rest.amount ?? 0, minorUnit),
                )
              : null

            await createRecurring({
              rule_kind: recurringTransfer ? 'transfer' : 'regular',
              source_account_id: transfer?.fromAccountId ?? rest.account_id,
              destination_account_id: transfer?.toAccountId ?? null,
              category_id: recurringTransfer ? null : rest.category_id,
              payee: rest.payee,
              memo: rest.memo,
              amount_minor: transfer?.amountMinor ?? amountToMinor(rest.amount ?? 0, minorUnit),
              start_date: rest.date,
              interval_count: recurrence.interval_count,
              interval_unit: recurrence.interval_unit,
              end_date: recurrence.end_date,
              existing_transaction_id: id,
            })
            return
          }

          await updateTransaction(
            id,
            {
              account_id: rest.account_id,
              category_id: rest.category_id ?? undefined,
              payee: rest.payee,
              memo: rest.memo ?? undefined,
              amount_minor: amountToMinor(rest.amount ?? 0, minorUnit),
              date: rest.date,
              to_account_id: rest.to_account_id,
              convert_to_regular: !!transaction.transfer_pair_id && !rest.to_account_id,
            },
            transaction,
          )
        }}
        onCreateTransaction={async (transaction, recurrence: RecurrenceEditorValue) => {
          const amountMinor = amountToMinor(transaction.amount ?? 0, minorUnit)
          const transfer = transaction.to_account_id
            ? normalizeTransferDirection(transaction.account_id, transaction.to_account_id, amountMinor)
            : null
          if (recurrence.enabled) {
            await createRecurring({
              rule_kind: transaction.to_account_id ? 'transfer' : 'regular',
              source_account_id: transfer?.fromAccountId ?? transaction.account_id,
              destination_account_id: transfer?.toAccountId ?? null,
              category_id: transaction.to_account_id ? null : transaction.category_id,
              payee: transaction.payee,
              memo: transaction.memo,
              amount_minor: transfer?.amountMinor ?? amountMinor,
              start_date: transaction.date,
              interval_count: recurrence.interval_count,
              interval_unit: recurrence.interval_unit,
              end_date: recurrence.end_date,
              existing_transaction_id: null,
            })
            return
          }
          await createTransaction({
            account_id: transaction.account_id,
            category_id: transaction.to_account_id ? undefined : transaction.category_id ?? undefined,
            payee: transaction.payee,
            memo: transaction.memo ?? undefined,
            amount_minor: amountMinor,
            date: transaction.date,
            to_account_id: transaction.to_account_id,
          })
        }}
        triggerAddNew={triggerAddNew}
        onAddNewTriggered={() => setTriggerAddNew(false)}
        onAddTransaction={() => setTriggerAddNew(true)}
        onAddAccount={() => setShowCreateAccountModal(true)}
        onBulkCategorize={handleBulkCategorize}
        onBulkMoveAccount={handleBulkMoveAccount}
        onBulkMakeTransfer={handleBulkMakeTransfer}
        onBulkDelete={handleBulkDelete}
        onToggleCleared={handleToggleCleared}
        onMarkCleared={handleMarkCleared}
        columnFilters={columnFilters}
        transactionGroupMode={transactionGroupMode}
        columnSizingScopeKey={transactionViewScopeKey}
        persistedColumnSizing={columnSizing}
        onPersistColumnSizing={handlePersistColumnSizing}
      />

      <Dialog open={showReconcileConfirm} onOpenChange={setShowReconcileConfirm}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Reconcile transactions</DialogTitle>
            <DialogDescription>
              Lock the cleared transactions that have not been reconciled yet.
            </DialogDescription>
          </DialogHeader>

          <div className="rounded-lg border border-slate-800 bg-slate-950 px-4 py-3">
            <p className="text-[10px] font-medium uppercase tracking-[0.1em] text-slate-500">
              Cleared Balance
            </p>
            <p className="mt-1 font-mono text-sm text-slate-100" data-testid="reconcile-cleared-balance">
              {clearedBalanceLabel}
            </p>
            <p className="mt-2 text-xs text-slate-400">
              Should match your statement balance. {readyToLockCount} transaction{readyToLockCount === 1 ? '' : 's'} will be locked.
            </p>
          </div>

          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setShowReconcileConfirm(false)}
            >
              Cancel
            </Button>
            <Button
              autoFocus
              onClick={handleReconcileCleared}
              disabled={readyToLockCount === 0}
              className="bg-purple-700 text-white hover:bg-purple-600"
            >
              Reconcile
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AccountFormModal
        open={showCreateAccountModal}
        onClose={() => setShowCreateAccountModal(false)}
      />

      <AccountFormModal
        open={showAccountForm}
        onClose={() => setShowAccountForm(false)}
        account={specificAccount}
      />

      {isLoanAccount && accountId ? (
        <>
          <LoanInterestSetupDialog
            open={showLoanSetup}
            onOpenChange={setShowLoanSetup}
            accountId={accountId}
            accountName={currentAccount?.name}
            initialRateMicropct={currentLoanRate?.annual_rate_micropct}
          />
          {loanInterestDetails?.settings ? (
            <Dialog open={showLoanInterestDetails} onOpenChange={setShowLoanInterestDetails}>
              <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
                <DialogHeader className="sr-only">
                  <DialogTitle>Loan interest</DialogTitle>
                  <DialogDescription>Review the rate history and manage interest automation.</DialogDescription>
                </DialogHeader>
                <LoanInterestSettingsOverview
                  details={loanInterestDetails}
                  onAddRate={() => { setShowLoanInterestDetails(false); setShowLoanRateChange(true) }}
                  onRecalculate={() => { setShowLoanInterestDetails(false); setShowLoanRecalculation(true) }}
                  onMatchStatement={() => { setShowLoanInterestDetails(false); setShowLoanStatementMatch(true) }}
                  isActionPending={loanInterestQuery.isFetching}
                />
              </DialogContent>
            </Dialog>
          ) : null}
          <LoanInterestRateChangeDialog
            open={showLoanRateChange}
            onOpenChange={setShowLoanRateChange}
            accountId={accountId}
            currentRateMicropct={currentLoanRate?.annual_rate_micropct}
          />
          <LoanInterestRecalculationDialog
            open={showLoanRecalculation}
            onOpenChange={setShowLoanRecalculation}
            accountId={accountId}
          />
          <LoanInterestMatchStatementDialog
            open={showLoanStatementMatch}
            onOpenChange={setShowLoanStatementMatch}
            accountId={accountId}
            currentBalanceMinor={currentAccount?.current_balance_minor ?? 0}
          />
          <LoanInterestPostingDetailDialog
            open={loanPostingId !== null}
            onOpenChange={(open) => {
              if (!open) setLoanPostingId(null)
            }}
            accountId={accountId}
            postingId={loanPostingId ?? undefined}
          />
        </>
      ) : null}

      {csvImportFile && (
        <SimpleCsvImportModal
          isOpen={!!csvImportFile}
          onClose={() => setCsvImportFile(null)}
          filePath={csvImportFile.path}
          fileName={csvImportFile.name}
          accountId={accountId ?? undefined}
          accountName={currentAccount?.name}
          accounts={allAccounts}
        />
      )}
    </div>
  )
}
