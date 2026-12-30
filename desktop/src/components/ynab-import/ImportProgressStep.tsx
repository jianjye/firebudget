import { useState, useEffect, useRef } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Loader2, CheckCircle2, AlertCircle, ArrowRight, ArrowLeftRight, BookOpenCheck, Landmark, Layers, Tag } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Link } from '@tanstack/react-router'
import type {
  YnabParseResult,
  YnabAccountConfig,
  YnabImportExecuteResult,
} from '@/types'
import { apiClient } from '@/lib/api'
import { ledgerKeys } from '@/hooks/useLedgers'

interface ImportProgressStepProps {
  ledgerId: string
  ledgerName: string
  parseResult: YnabParseResult
  accountConfigs: YnabAccountConfig[]
  onRetry: () => void
}

type ImportStatus = 'importing' | 'success' | 'error'

export function ImportProgressStep({
  ledgerId,
  ledgerName,
  parseResult,
  accountConfigs,
  onRetry,
}: ImportProgressStepProps) {
  const queryClient = useQueryClient()
  const [status, setStatus] = useState<ImportStatus>('importing')
  const [result, setResult] = useState<YnabImportExecuteResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const importInitiatedRef = useRef(false)

  useEffect(() => {
    if (importInitiatedRef.current) return
    importInitiatedRef.current = true

    const executeImport = async () => {
      try {
        const allTransactions = [
          ...parseResult.transactions.regular,
          ...parseResult.transactions.unmatched_transfers,
        ]

        const transferTransactions = parseResult.transactions.transfers.flatMap(
          (pair) => [pair.outflow, pair.inflow],
        )

        const importResult = await apiClient.executeYnabImport({
          ledger_id: ledgerId,
          category_groups: parseResult.category_groups.map((group) => ({
            name: group.name,
            is_hidden: group.is_hidden,
          })),
          categories: parseResult.categories.map((category) => ({
            name: category.name,
            group_name: category.group_name,
            is_hidden: category.is_hidden,
          })),
          accounts: accountConfigs,
          transactions: allTransactions,
          starting_balances: parseResult.transactions.starting_balances,
          transfer_transactions: transferTransactions,
          budgets: parseResult.budgets,
        })

        if (!importResult.success) {
          setError(importResult.errors?.join(', ') || 'Import failed')
          setStatus('error')
          return
        }

        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ['accounts'] }),
          queryClient.invalidateQueries({ queryKey: ['categories'] }),
          queryClient.invalidateQueries({ queryKey: ['categoryGroups'] }),
          queryClient.invalidateQueries({ queryKey: ['transactions'] }),
          queryClient.invalidateQueries({ queryKey: ledgerKeys.all }),
          queryClient.invalidateQueries({ queryKey: ledgerKeys.detail(ledgerId) }),
        ])
        if ((importResult.affected_months?.length ?? 0) > 0) {
          await Promise.all(importResult.affected_months!.map((month) =>
            queryClient.invalidateQueries({ queryKey: ['budgets', ledgerId, 'month', month.year, month.month] })
          ))
          await queryClient.invalidateQueries({
            predicate: (query) =>
              Array.isArray(query.queryKey)
              && query.queryKey[0] === 'budgets'
              && query.queryKey[1] === ledgerId
              && query.queryKey[2] === 'multiMonth',
          })
        } else {
          await queryClient.invalidateQueries({ queryKey: ['budgets'] })
        }

        setResult(importResult)
        setStatus('success')
      } catch (err: any) {
        setError(err.message || 'An unexpected error occurred')
        setStatus('error')
      }
    }

    void executeImport()
  }, [ledgerId, parseResult, accountConfigs, queryClient])

  if (status === 'importing') {
    return (
      <div className="flex flex-col items-center justify-center py-12 space-y-4">
        <Loader2 className="h-12 w-12 text-purple-400 animate-spin" />
        <div className="text-center">
          <p className="text-lg font-medium text-slate-100">Importing your data...</p>
          <p className="text-sm text-slate-400 mt-1">
            This may take a moment depending on the amount of data.
          </p>
        </div>
      </div>
    )
  }

  if (status === 'success' && result?.stats) {
    return (
      <div className="space-y-6">
        <div className="flex flex-col items-center text-center py-8">
          <CheckCircle2 className="h-16 w-16 text-emerald-500 mb-4" />
          <h2 className="text-2xl font-bold text-slate-100 mb-2">
            Import Complete!
          </h2>
          <p className="text-slate-400">
            Your YNAB data has been successfully imported.
          </p>
        </div>

        <div className="rounded-lg border border-slate-700 bg-slate-800 p-4">
          <h3 className="text-sm font-medium text-slate-100 mb-3">
            What was imported:
          </h3>
          <div className="grid grid-cols-2 gap-2 text-center sm:grid-cols-4">
            {[
              { label: 'Accounts', value: result.stats.accounts_created, icon: <Landmark className="h-4 w-4 text-slate-400" /> },
              { label: 'Groups', value: result.stats.category_groups_created, icon: <Layers className="h-4 w-4 text-slate-400" /> },
              { label: 'Categories', value: result.stats.categories_created, icon: <Tag className="h-4 w-4 text-slate-400" /> },
              { label: 'Budget entries', value: result.stats.budgets_created, icon: <BookOpenCheck className="h-4 w-4 text-slate-400" /> },
            ].map((stat) => (
              <div key={stat.label} className="rounded-md border border-slate-700 bg-slate-900/50 px-1 py-3">
                <div className="flex justify-center mb-1.5">{stat.icon}</div>
                <div className="text-xl font-semibold text-slate-100 tabular-nums">{stat.value.toLocaleString()}</div>
                <div className="text-xs text-slate-400">{stat.label}</div>
              </div>
            ))}
          </div>
        </div>

        <div className="rounded-lg border border-slate-700 bg-slate-800 p-4">
          <h3 className="text-sm font-medium text-slate-100">Transactions created</h3>
          <p className="mt-1 text-xs text-slate-300">
            FireBudget reports regular and unmatched rows separately from matched
            transfer pairs and starting balances.
          </p>
          <div className="mt-3 grid grid-cols-1 gap-2 text-center sm:grid-cols-3">
            {[
              {
                label: 'Regular & unmatched',
                value: result.stats.transactions_created,
              },
              {
                label: 'Matched transfer pairs',
                value: parseResult.transactions.transfers.length,
              },
              {
                label: 'Starting balances',
                value: parseResult.transactions.starting_balances.length,
              },
            ].map((stat) => (
              <div key={stat.label} className="rounded-md border border-slate-700 bg-slate-900/50 px-2 py-3">
                <ArrowLeftRight className="mx-auto mb-1.5 h-4 w-4 text-slate-300" />
                <div className="text-xl font-semibold tabular-nums text-slate-100">
                  {stat.value.toLocaleString()}
                </div>
                <div className="text-xs text-slate-300">{stat.label}</div>
              </div>
            ))}
          </div>
          <p className="mt-3 text-xs text-slate-400">
            Each matched transfer pair creates two linked transaction rows.
          </p>
        </div>

        <div className="flex justify-center">
          <Link to="/budget">
            <Button size="lg" className="gap-2">
              Go to {ledgerName}
              <ArrowRight className="h-4 w-4" />
            </Button>
          </Link>
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col items-center text-center py-8">
        <AlertCircle className="h-16 w-16 text-red-500 mb-4" />
        <h2 className="text-2xl font-bold text-slate-100 mb-2">Import Failed</h2>
        <p className="text-slate-400">
          Something went wrong during the import.
        </p>
      </div>

      <Alert variant="destructive">
        <AlertCircle className="h-4 w-4" />
        <AlertTitle>Error</AlertTitle>
        <AlertDescription>{error || 'An unknown error occurred'}</AlertDescription>
      </Alert>

      <div className="flex justify-center gap-4">
        <Button variant="outline" onClick={onRetry}>
          Try Again
        </Button>
        <Link to="/budget">
          <Button variant="ghost">Back to Budget</Button>
        </Link>
      </div>
    </div>
  )
}
