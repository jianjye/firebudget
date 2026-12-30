import { useEffect, useRef, type ReactNode } from 'react'
import { useNavigate, useRouterState } from '@tanstack/react-router'
import { useLedgers } from '@/hooks/useLedgers'
import { useAppStore } from '@/stores/appStore'
import { RecurringLifecycleCoordinator } from '@/providers/RecurringLifecycleCoordinator'
import { Layout } from '@/components/layout/Layout'
import { Button } from '@/components/ui/button'

/**
 * Gate every ledger-bound screen on a usable active ledger.
 *
 * - Zero ledgers anywhere → redirect to `/budgets` so the user can create one.
 * - Ledgers exist but `activeLedgerId` is null or stale → redirect to the
 *   budget selector instead of silently switching context.
 * - Renders children only once a valid active ledger is in place, so
 *   `useLedgerContext()` is safe to call downstream.
 */
export function BootstrapGate({ children }: { children: ReactNode }) {
  const { ledgers, isLoading } = useLedgers()
  const activeLedgerId = useAppStore((s) => s.activeLedgerId)
  const navigate = useNavigate()
  const pathname = useRouterState({ select: (state) => state.location.pathname })

  const activeLedgerValid = !!activeLedgerId && ledgers.some((l) => l.id === activeLedgerId)
  const activeLedger = ledgers.find((ledger) => ledger.id === activeLedgerId)
  const activeLedgerSetupStatus = activeLedger?.setup_status
  const importRoute = pathname === '/import/ynab'
  const pendingImportSessionLedgerIdRef = useRef<string | null>(
    importRoute && activeLedger?.setup_status === 'ynab_import_pending' ? activeLedger.id : null,
  )
  if (!importRoute) {
    pendingImportSessionLedgerIdRef.current = null
  } else if (
    activeLedgerSetupStatus === 'ynab_import_pending'
    && pendingImportSessionLedgerIdRef.current !== activeLedgerId
  ) {
    pendingImportSessionLedgerIdRef.current = activeLedgerId
  }

  useEffect(() => {
    if (isLoading) return
    if (ledgers.length === 0 || !activeLedgerValid) {
      navigate({ to: '/budgets' })
      return
    }
    if (
      importRoute
      && activeLedgerSetupStatus === 'ready'
      && pendingImportSessionLedgerIdRef.current !== activeLedgerId
    ) {
      navigate({ to: '/budget', replace: true })
    }
  }, [isLoading, ledgers.length, activeLedgerValid, activeLedgerId, activeLedgerSetupStatus, importRoute, navigate])

  if (isLoading) {
    return <LoadingShell label="Loading FireBudget…" />
  }
  if (ledgers.length === 0 || !activeLedgerValid || !activeLedger) {
    // Heading to /budgets. Render a neutral loading shell rather than letting
    // a screen crash on useLedgerContext().
    return <LoadingShell label="Preparing ledger…" />
  }

  if (activeLedgerSetupStatus === 'ynab_import_pending') {
    if (importRoute) return children
    return (
      <div className="min-h-screen flex items-center justify-center surface-gradient-warm p-6">
        <div className="w-full max-w-md rounded-xl border border-slate-700 bg-slate-900 p-6 text-center">
          <h1 className="text-xl font-semibold text-slate-100">Setup incomplete</h1>
          <p className="mt-2 text-sm text-slate-300">
            Resume the YNAB import to finish setting up “{activeLedger.name}”.
          </p>
          <div className="mt-6 flex justify-center gap-3">
            <Button onClick={() => navigate({ to: '/import/ynab' })}>Resume YNAB import</Button>
            <Button variant="outline" onClick={() => navigate({ to: '/budgets' })}>Return to budgets</Button>
          </div>
        </div>
      </div>
    )
  }

  if (importRoute && pendingImportSessionLedgerIdRef.current !== activeLedgerId) {
    return <LoadingShell label="Opening budget…" />
  }
  if (importRoute && pendingImportSessionLedgerIdRef.current === activeLedgerId) {
    return children
  }

  return (
    <RecurringLifecycleCoordinator key={activeLedgerId}>
      <Layout>{children}</Layout>
    </RecurringLifecycleCoordinator>
  )
}

function LoadingShell({ label }: { label: string }) {
  return (
    <div className="min-h-screen flex items-center justify-center surface-gradient-warm">
      <div className="text-slate-400 text-sm">{label}</div>
    </div>
  )
}
