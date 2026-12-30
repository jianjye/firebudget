import {
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  redirect,
} from '@tanstack/react-router'

import { BootstrapGate } from '@/screens/BootstrapGate'
import { BudgetsScreen } from '@/screens/BudgetsScreen'
import { BudgetSettingsScreen } from '@/screens/BudgetSettingsScreen'
import { BudgetScreen } from '@/screens/BudgetScreen'
import { ReportsScreen } from '@/screens/ReportsScreen'
import { TransactionsScreen } from '@/screens/TransactionsScreen'
import { AppSettingsScreen } from '@/screens/SettingsScreen'
import { YnabImportScreen } from '@/screens/YnabImportScreen'

const rootRoute = createRootRoute({
  component: () => <Outlet />,
})

// Ledger-bound shell. Any screen that needs a ledger goes under this route
// so BootstrapGate can auto-select an active ledger before the screen renders.
const ledgerShellRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: 'ledger-shell',
  component: () => (
    <BootstrapGate>
      <Outlet />
    </BootstrapGate>
  ),
})

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  beforeLoad: () => {
    throw redirect({ to: '/budgets', replace: true })
  },
})

const budgetsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/budgets',
  component: BudgetsScreen,
})

const budgetRoute = createRoute({
  getParentRoute: () => ledgerShellRoute,
  path: '/budget',
  component: BudgetScreen,
})

const budgetSettingsRoute = createRoute({
  getParentRoute: () => ledgerShellRoute,
  path: '/budget/settings',
  component: BudgetSettingsScreen,
})

const reportsRoute = createRoute({
  getParentRoute: () => ledgerShellRoute,
  path: '/reports',
  component: ReportsScreen,
})

const allAccountsRoute = createRoute({
  getParentRoute: () => ledgerShellRoute,
  path: '/accounts/all',
  component: () => <TransactionsScreen accountId={null} />,
})

const accountRoute = createRoute({
  getParentRoute: () => ledgerShellRoute,
  path: '/accounts/$accountId',
  component: function AccountRouteComponent() {
    const { accountId } = accountRoute.useParams()
    return <TransactionsScreen accountId={accountId} />
  },
})

const settingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings',
  component: AppSettingsScreen,
})

const ynabImportRoute = createRoute({
  getParentRoute: () => ledgerShellRoute,
  path: '/import/ynab',
  component: YnabImportScreen,
})

const routeTree = rootRoute.addChildren([
  indexRoute,
  budgetsRoute,
  settingsRoute,
  ledgerShellRoute.addChildren([
    budgetRoute,
    budgetSettingsRoute,
    reportsRoute,
    allAccountsRoute,
    accountRoute,
    ynabImportRoute,
  ]),
])

export const router = createRouter({ routeTree })

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router
  }
}
