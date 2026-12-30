import { useMemo } from 'react'
import {
  CheckCircle2,
  AlertCircle,
  AlertTriangle,
  ArrowLeftRight,
  BookOpenCheck,
  Landmark,
  Tag,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import type {
  YnabParseResult,
  YnabAccountConfig,
  YnabParseError,
} from '@/types'

interface ImportSummaryStepProps {
  ledgerName: string
  parseResult: YnabParseResult
  accountConfigs: YnabAccountConfig[]
  onConfirm: () => void
  onBack: () => void
}

const MAX_VISIBLE_ERRORS = 10
const ERROR_THRESHOLD_PERCENT = 10

export function ImportSummaryStep({
  ledgerName,
  parseResult,
  accountConfigs,
  onConfirm,
  onBack,
}: ImportSummaryStepProps) {
  const stats = useMemo(() => {
    const totalTransactions =
      parseResult.transactions.regular.length +
      parseResult.transactions.transfers.length * 2 +
      parseResult.transactions.unmatched_transfers.length +
      parseResult.transactions.starting_balances.length

    const allDates = [
      ...parseResult.transactions.regular,
      ...parseResult.transactions.starting_balances,
      ...parseResult.transactions.unmatched_transfers,
    ]
      .map((transaction) => transaction.date)
      .filter(Boolean)
      .sort()

    const dateRange =
      allDates.length > 0
        ? { start: allDates[0], end: allDates[allDates.length - 1] }
        : null

    const totalErrors =
      parseResult.errors.register.length + parseResult.errors.plan.length
    const totalRows =
      parseResult.stats.register.total_rows + parseResult.stats.plan.total_rows
    const errorRate = totalRows > 0 ? (totalErrors / totalRows) * 100 : 0

    return {
      accounts: accountConfigs.length,
      categoryGroups: parseResult.category_groups.length,
      categories: parseResult.categories.length,
      transactions: totalTransactions,
      budgets: parseResult.budgets.length,
      dateRange,
      totalErrors,
      errorRate,
      transferPairs: parseResult.transactions.transfers.length,
      unmatchedTransfers: parseResult.transactions.unmatched_transfers.length,
      startingBalances: parseResult.transactions.starting_balances.length,
    }
  }, [parseResult, accountConfigs])

  const allErrors = useMemo(
    () => [
      ...parseResult.errors.register.map((error) => ({ ...error, source: 'Register.csv' })),
      ...parseResult.errors.plan.map((error) => ({ ...error, source: 'Plan.csv' })),
    ],
    [parseResult.errors],
  )

  const showThresholdWarning = stats.errorRate > ERROR_THRESHOLD_PERCENT

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-semibold text-slate-100 mb-2">
          Import Summary
        </h2>
        <p className="text-sm text-slate-300">
          Review the import summary before proceeding.
        </p>
      </div>

      <Alert className="border-sky-700 bg-sky-950/70">
        <AlertCircle className="h-4 w-4 text-sky-400" />
        <AlertDescription className="text-sm text-sky-100">
          This import will add data only to “{ledgerName}”. Your other FireBudget budgets
          will not be merged into or overwritten.
        </AlertDescription>
      </Alert>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <StatCard icon={<Landmark className="h-5 w-5 text-slate-400" />} label="Accounts" value={stats.accounts} />
        <StatCard icon={<Tag className="h-5 w-5 text-slate-400" />} label="Categories" value={stats.categories} />
        <StatCard icon={<ArrowLeftRight className="h-5 w-5 text-slate-400" />} label="Transactions" value={stats.transactions} />
        <StatCard icon={<BookOpenCheck className="h-5 w-5 text-slate-400" />} label="Budget Entries" value={stats.budgets} />
      </div>

      {stats.dateRange && (
        <div className="bg-slate-800 rounded-lg p-3">
          <p className="text-xs text-slate-400 mb-1">Data Date Range</p>
          <p className="text-sm text-slate-100">
            {formatDate(stats.dateRange.start)} - {formatDate(stats.dateRange.end)}
          </p>
        </div>
      )}

      <div className="bg-slate-800 rounded-lg p-3 space-y-2">
        <p className="text-sm font-medium text-slate-100">Transfer Details</p>
        <div className="grid grid-cols-3 gap-3 text-center">
          <div>
            <p className="text-lg font-semibold text-slate-100">{stats.transferPairs}</p>
            <p className="text-xs text-slate-400">Matched Pairs</p>
          </div>
          <div>
            <p className="text-lg font-semibold text-slate-100">{stats.unmatchedTransfers}</p>
            <p className="text-xs text-slate-400">Unmatched</p>
          </div>
          <div>
            <p className="text-lg font-semibold text-slate-100">{stats.startingBalances}</p>
            <p className="text-xs text-slate-400">Starting Balances</p>
          </div>
        </div>
      </div>

      {stats.totalErrors > 0 && (
        <div className="space-y-3">
          <div className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 text-amber-500" />
            <p className="text-sm font-medium text-amber-400">
              {stats.totalErrors} row(s) with issues
            </p>
          </div>

          {showThresholdWarning && (
            <Alert className="bg-amber-950 border-amber-800">
              <AlertTriangle className="h-4 w-4 text-amber-500" />
              <AlertTitle className="text-amber-300">High Error Rate</AlertTitle>
              <AlertDescription className="text-amber-200 text-sm">
                Error rate of {stats.errorRate.toFixed(0)}% may indicate a file
                problem. Consider re-exporting from YNAB if results seem incomplete.
              </AlertDescription>
            </Alert>
          )}

          <div className="bg-slate-800 rounded-lg p-3 max-h-[200px] overflow-y-auto">
            <div className="space-y-2">
              {allErrors.slice(0, MAX_VISIBLE_ERRORS).map((error, index) => (
                <ErrorRow key={`${error.source}-${index}`} error={error} />
              ))}
              {allErrors.length > MAX_VISIBLE_ERRORS && (
                <p className="text-xs text-slate-500 pt-2">
                  ...and {allErrors.length - MAX_VISIBLE_ERRORS} more with similar issues
                </p>
              )}
            </div>
          </div>
        </div>
      )}

      {stats.totalErrors === 0 && (
        <div className="flex items-center gap-2 rounded-lg border border-emerald-800 bg-emerald-950 p-4">
          <CheckCircle2 className="h-4 w-4 text-emerald-500 shrink-0" />
          <span className="text-emerald-200 text-sm">
            All data parsed successfully. Ready to import!
          </span>
        </div>
      )}

      <div className="flex justify-between">
        <Button variant="ghost" onClick={onBack}>
          Back
        </Button>
        <Button onClick={onConfirm}>Start Import</Button>
      </div>
    </div>
  )
}

function StatCard({ icon, label, value }: { icon: React.ReactNode; label: string; value: number }) {
  return (
    <div className="rounded-lg border border-slate-700 bg-slate-800 p-3 text-center">
      <div className="flex justify-center mb-2">{icon}</div>
      <p className="text-lg font-semibold text-slate-100">{value.toLocaleString()}</p>
      <p className="text-xs text-slate-400">{label}</p>
    </div>
  )
}

function ErrorRow({ error }: { error: YnabParseError & { source: string } }) {
  return (
    <div className="text-xs flex gap-2">
      <span className="text-slate-500 min-w-[80px]">{error.source}</span>
      <span className="text-slate-400">Row {error.row_number}:</span>
      <span className="text-red-400">{error.error}</span>
    </div>
  )
}

function formatDate(dateStr: string): string {
  try {
    const date = new Date(dateStr)
    return date.toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    })
  } catch {
    return dateStr
  }
}
