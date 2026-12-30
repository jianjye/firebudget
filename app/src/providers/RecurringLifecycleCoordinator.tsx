import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { useQueryClient, type QueryClient } from '@tanstack/react-query'
import * as api from '@/lib/desktopApi'
import {
  recurringKeys,
  type RecurringSweepStatus,
} from '@/hooks/useRecurringTransactions'
import {
  loanInterestKeys,
  type LoanInterestSweepStatus,
} from '@/hooks/useLoanInterest'
import { useLedgerContext } from '@/hooks/useLedgerContext'

/**
 * Keep the recurring and loan sweeps independently in flight. A broken or
 * slow loan provider must not hold the recurring lifecycle (or the initial
 * ledger gate) open, while a focus event still must not issue duplicate calls
 * for either operation.
 */
const inFlightRecurringSweeps = new Map<string, Promise<void>>()
const inFlightLoanSweeps = new Map<string, Promise<void>>()

async function invalidateRecurringEffects(queryClient: QueryClient, ledgerId: string) {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: recurringKeys.projectedRoot(ledgerId) }),
    queryClient.invalidateQueries({ queryKey: ['transactions', ledgerId] }),
    queryClient.invalidateQueries({ queryKey: ['accounts', 'all', ledgerId] }),
    queryClient.invalidateQueries({ queryKey: ['budgets', ledgerId] }),
    queryClient.invalidateQueries({ queryKey: ['categoryDeletionInfo', ledgerId] }),
  ])
}

async function invalidateLoanInterestEffects(queryClient: QueryClient, ledgerId: string) {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: ['loanInterest'] }),
    queryClient.invalidateQueries({ queryKey: ['transactions', ledgerId] }),
    queryClient.invalidateQueries({ queryKey: ['accounts', 'all', ledgerId] }),
    queryClient.invalidateQueries({ queryKey: ['budgets', ledgerId] }),
  ])
}

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) return error.message
  if (typeof error === 'string' && error.trim()) return error
  return fallback
}

function runRecurringSweep(ledgerId: string, queryClient: QueryClient) {
  const existing = inFlightRecurringSweeps.get(ledgerId)
  if (existing) return existing

  const apiPending = api.recurringTransactionMaterializeDue(ledgerId)
  const pending = (async () => {
    try {
      const result = await apiPending
      queryClient.setQueryData<RecurringSweepStatus>(
        recurringKeys.sweepStatus(ledgerId),
        { result, error: null },
      )
      await invalidateRecurringEffects(queryClient, ledgerId)
    } catch (error) {
      queryClient.setQueryData<RecurringSweepStatus>(
        recurringKeys.sweepStatus(ledgerId),
        {
          result: null,
          error: errorMessage(error, 'Recurring transactions could not be updated.'),
        },
      )
    }
  })()
  inFlightRecurringSweeps.set(ledgerId, pending)
  const clear = () => {
    if (inFlightRecurringSweeps.get(ledgerId) === pending) {
      inFlightRecurringSweeps.delete(ledgerId)
    }
  }
  // Match the existing recurring lifecycle semantics: dedupe the native
  // materialization call, but do not let query invalidation work keep the
  // ledger marked in-flight across an unmount or ledger switch.
  void apiPending.then(clear, clear)
  return pending
}

function runLoanInterestSweep(ledgerId: string, queryClient: QueryClient) {
  const existing = inFlightLoanSweeps.get(ledgerId)
  if (existing) return existing

  const apiPending = api.loanInterestMaterializeDue(ledgerId)
  const pending = (async () => {
    try {
      const result = await apiPending
      queryClient.setQueryData<LoanInterestSweepStatus>(
        loanInterestKeys.sweepStatus(ledgerId),
        { result, error: null },
      )
      await invalidateLoanInterestEffects(queryClient, ledgerId)
    } catch (error) {
      // Loan materialization is deliberately independent from the recurring
      // gate. Surface its failure through its own status query, but leave the
      // ledger usable and let the next lifecycle event retry it.
      queryClient.setQueryData<LoanInterestSweepStatus>(
        loanInterestKeys.sweepStatus(ledgerId),
        {
          result: null,
          error: errorMessage(error, 'Some loan interest could not be generated.'),
        },
      )
    }
  })()
  inFlightLoanSweeps.set(ledgerId, pending)
  const clear = () => {
    if (inFlightLoanSweeps.get(ledgerId) === pending) {
      inFlightLoanSweeps.delete(ledgerId)
    }
  }
  void apiPending.then(clear, clear)
  return pending
}

interface LifecycleSweep {
  recurring: Promise<void>
  loanInterest: Promise<void>
}

function runSweep(ledgerId: string, queryClient: QueryClient): LifecycleSweep {
  return {
    recurring: runRecurringSweep(ledgerId, queryClient),
    loanInterest: runLoanInterestSweep(ledgerId, queryClient),
  }
}

function millisecondsUntilNextLocalDay() {
  const now = new Date()
  const nextDay = new Date(now)
  nextDay.setHours(24, 0, 1, 0)
  return Math.max(1_000, nextDay.getTime() - now.getTime())
}

export function RecurringLifecycleCoordinator({ children }: { children: ReactNode }) {
  const ledgerId = useLedgerContext()
  const queryClient = useQueryClient()
  const [initialSweepComplete, setInitialSweepComplete] = useState(false)

  const sweep = useCallback(
    () => runSweep(ledgerId, queryClient),
    [ledgerId, queryClient],
  )

  useEffect(() => {
    setInitialSweepComplete(false)
    let cancelled = false
    // Only recurring materialization gates the ledger. Loan interest is a
    // best-effort background refresh and exposes failures independently.
    void sweep().recurring.finally(() => {
      if (!cancelled) setInitialSweepComplete(true)
    })
    return () => {
      cancelled = true
    }
  }, [sweep])

  useEffect(() => {
    const handleFocus = () => {
      const lifecycle = sweep()
      void lifecycle.loanInterest
      void lifecycle.recurring
    }
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        const lifecycle = sweep()
        void lifecycle.loanInterest
        void lifecycle.recurring
      }
    }

    window.addEventListener('focus', handleFocus)
    document.addEventListener('visibilitychange', handleVisibilityChange)
    return () => {
      window.removeEventListener('focus', handleFocus)
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
  }, [sweep])

  useEffect(() => {
    let timer: number | undefined
    let cancelled = false
    const schedule = () => {
      timer = window.setTimeout(() => {
        const lifecycle = sweep()
        void Promise.all([lifecycle.recurring, lifecycle.loanInterest]).finally(() => {
          if (!cancelled) schedule()
        })
      }, millisecondsUntilNextLocalDay())
    }
    schedule()
    return () => {
      cancelled = true
      if (timer !== undefined) window.clearTimeout(timer)
    }
  }, [sweep])

  if (!initialSweepComplete) {
    return (
      <div className="min-h-screen flex items-center justify-center surface-gradient-warm">
        <div className="text-slate-400 text-sm" role="status">
          Updating recurring transactions…
        </div>
      </div>
    )
  }

  return <>{children}</>
}
