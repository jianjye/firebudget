/**
 * React Query-based hooks for reports data
 * Aggregates transaction and budget data for visualization
 */

import { useMemo } from 'react'
import { minorToAmount } from '@/lib/formatters'
import { isInflowCategory } from '@/lib/systemCategories'
import { useTransactions } from './useTransactions'
import { useBudgetData } from './useBudgets'
import { useCategoryGroups } from './useCategories'
import { useAccounts } from './useAccounts'
import { useLedgerFormat } from './useLedgerFormat'
import type { Transaction, Category } from '@/types'

function transactionAmount(transaction: Transaction, minorUnit: number): number {
  return transaction.amount ?? minorToAmount(transaction.amount_minor, minorUnit)
}

interface DateRange {
  startDate: string
  endDate: string
  year: number
  month: number
}

interface CategorySpending {
  categoryId: string
  categoryName: string
  groupId: string
  groupName: string
  amount: number // positive value representing spending
  transactionCount: number
  color: string
}

interface GroupSpending {
  groupId: string
  groupName: string
  amount: number
  categories: CategorySpending[]
  color: string
}

// Chart colors — 12 hues ordered for maximum adjacent contrast (warm/cool alternation)
const CHART_COLORS = [
  '#A855F7', // 1  purple-500   (cool)  — purple anchor
  '#F97316', // 2  orange-500   (warm)  — high energy, contrasts purple
  '#06B6D4', // 3  cyan-500     (cool)  — clean separation from orange
  '#EC4899', // 4  pink-500     (warm)  — CVD-safe, distinct from emerald
  '#34D399', // 5  emerald-400  (cool)  — bright green, high luminance for CVD safety vs orange
  '#F59E0B', // 6  amber-500    (warm)  — golden, distinct from orange at position 2
  '#3B82F6', // 7  blue-500     (cool)  — classic blue, well separated from cyan/purple
  '#EF4444', // 8  red-500      (warm)  — moved from pos 4 to avoid red-green adjacency
  '#14B8A6', // 9  teal-500     (cool)  — blue-green, distinct from emerald and cyan
  '#F43F5E', // 10 rose-500     (warm)  — rosy red, distinct from red-500
  '#A3E635', // 11 lime-400     (warm)  — yellow-green pop, unique hue in the set
  '#818CF8', // 12 indigo-400   (cool)  — soft indigo, distinct from purple and blue
]

/**
 * Hook to get spending by category for a date range
 */
export function useSpendingByCategory(dateRange: DateRange) {
  const { minorUnit } = useLedgerFormat()
  const { data: transactions, isLoading: transactionsLoading } = useTransactions()
  const { groups, isLoading: categoriesLoading } = useCategoryGroups()

  const spendingData = useMemo(() => {
    if (!transactions || !groups) {
      return { byCategory: [], byGroup: [], totalSpending: 0 }
    }

    // Create category lookup map
    const categoryMap = new Map<string, { category: Category; groupName: string; groupId: string }>()
    for (const group of groups) {
      for (const category of group.categories || []) {
        categoryMap.set(category.id, {
          category,
          groupName: group.name,
          groupId: group.id
        })
      }
    }

    // Filter transactions for the date range
    // Only include budget-impacting outflows (negative amounts, not Inflow category)
    const filteredTransactions = transactions.filter((t: Transaction) => {
      if (!t.date || !t.budget_impact) return false
      if (t.date < dateRange.startDate || t.date > dateRange.endDate) return false
      if (!t.category_id) return false
      if (transactionAmount(t, minorUnit) >= 0) return false // Only outflows (negative amounts)

      // Exclude the built-in Available to Budget category
      const catInfo = categoryMap.get(t.category_id)
      if (catInfo?.category && isInflowCategory(catInfo.category)) return false

      return true
    })

    // Aggregate by category
    const categoryTotals = new Map<string, { amount: number; count: number }>()
    for (const t of filteredTransactions) {
      const categoryId = t.category_id!
      const amount = transactionAmount(t, minorUnit)
      const current = categoryTotals.get(categoryId) || { amount: 0, count: 0 }
      categoryTotals.set(categoryId, {
        amount: current.amount + Math.abs(amount), // Store as positive
        count: current.count + 1
      })
    }

    // Build category spending array with colors
    let colorIndex = 0
    const byCategory: CategorySpending[] = []
    for (const [categoryId, { amount, count }] of categoryTotals) {
      const catInfo = categoryMap.get(categoryId)
      if (catInfo) {
        byCategory.push({
          categoryId,
          categoryName: catInfo.category.name,
          groupId: catInfo.groupId,
          groupName: catInfo.groupName,
          amount,
          transactionCount: count,
          color: CHART_COLORS[colorIndex % CHART_COLORS.length]
        })
        colorIndex++
      }
    }

    // Sort by amount descending
    byCategory.sort((a, b) => b.amount - a.amount)

    // Aggregate by group
    const groupTotals = new Map<string, { groupName: string; amount: number; categories: CategorySpending[] }>()
    for (const cat of byCategory) {
      const current = groupTotals.get(cat.groupId) || {
        groupName: cat.groupName,
        amount: 0,
        categories: []
      }
      groupTotals.set(cat.groupId, {
        groupName: current.groupName,
        amount: current.amount + cat.amount,
        categories: [...current.categories, cat]
      })
    }

    // Build group spending array
    colorIndex = 0
    const byGroup: GroupSpending[] = []
    for (const [groupId, { groupName, amount, categories }] of groupTotals) {
      byGroup.push({
        groupId,
        groupName,
        amount,
        categories,
        color: CHART_COLORS[colorIndex % CHART_COLORS.length]
      })
      colorIndex++
    }

    // Sort groups by amount descending
    byGroup.sort((a, b) => b.amount - a.amount)

    const totalSpending = byCategory.reduce((sum, c) => sum + c.amount, 0)

    return { byCategory, byGroup, totalSpending }
  }, [transactions, groups, dateRange, minorUnit])

  return {
    ...spendingData,
    isLoading: transactionsLoading || categoriesLoading
  }
}

interface MonthlySpending {
  month: string // YYYY-MM
  year: number
  monthNum: number
  monthName: string
  total: number
  byCategory: Map<string, number>
}

/**
 * Hook to get spending over time (multiple months)
 */
export function useSpendingOverTime(endYear: number, endMonth: number, monthsCount: number = 6) {
  const { minorUnit } = useLedgerFormat()
  const { data: transactions, isLoading: transactionsLoading } = useTransactions()
  const { groups, isLoading: categoriesLoading } = useCategoryGroups()

  const spendingData = useMemo(() => {
    if (!transactions || !groups) {
      return { months: [], categories: [], totalByCategory: new Map() }
    }

    // Create category lookup
    const categoryMap = new Map<string, { name: string; groupName: string; isInflow: boolean }>()
    for (const group of groups) {
      for (const category of group.categories || []) {
        categoryMap.set(category.id, { name: category.name, groupName: group.name, isInflow: isInflowCategory(category) })
      }
    }

    // Calculate month range: selected month is the last month in the range
    const months: MonthlySpending[] = []

    for (let i = -(monthsCount - 1); i <= 0; i++) {
      let year = endYear
      let month = endMonth + i

      while (month < 1) {
        month += 12
        year -= 1
      }
      while (month > 12) {
        month -= 12
        year += 1
      }

      const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
      months.push({
        month: `${year}-${String(month).padStart(2, '0')}`,
        year,
        monthNum: month,
        monthName: monthNames[month - 1],
        total: 0,
        byCategory: new Map()
      })
    }

    // Aggregate transactions by month
    for (const t of transactions) {
      if (!t.date || !t.budget_impact || !t.category_id) continue
      const amount = transactionAmount(t, minorUnit)
      if (amount >= 0) continue

      // Exclude the built-in Available to Budget category
      const catInfo = categoryMap.get(t.category_id)
      if (catInfo?.isInflow) continue

      const txMonth = t.date.slice(0, 7) // YYYY-MM
      const monthData = months.find(m => m.month === txMonth)

      if (monthData) {
        const absAmount = Math.abs(amount)
        monthData.total += absAmount

        const currentCatAmount = monthData.byCategory.get(t.category_id) || 0
        monthData.byCategory.set(t.category_id, currentCatAmount + absAmount)
      }
    }

    // Get unique categories with spending
    const totalByCategory = new Map<string, { name: string; total: number; color: string }>()
    let colorIndex = 0

    for (const m of months) {
      for (const [catId, amount] of m.byCategory) {
        const catInfo = categoryMap.get(catId)
        if (catInfo) {
          const current = totalByCategory.get(catId)
          if (current) {
            totalByCategory.set(catId, { ...current, total: current.total + amount })
          } else {
            totalByCategory.set(catId, {
              name: catInfo.name,
              total: amount,
              color: CHART_COLORS[colorIndex % CHART_COLORS.length]
            })
            colorIndex++
          }
        }
      }
    }

    // Sort categories by total spending
    const sortedCategories = Array.from(totalByCategory.entries())
      .sort((a, b) => b[1].total - a[1].total)

    return {
      months,
      categories: sortedCategories.map(([id, info]) => ({
        id,
        name: info.name,
        color: info.color
      })),
      totalByCategory
    }
  }, [transactions, groups, endYear, endMonth, monthsCount, minorUnit])

  return {
    ...spendingData,
    isLoading: transactionsLoading || categoriesLoading
  }
}

interface BudgetComparison {
  categoryId: string
  categoryName: string
  groupName: string
  budgeted: number
  spent: number // positive value
  remaining: number // can be negative if overspent
  percentUsed: number
  isOverBudget: boolean
  color: string
}

/**
 * Hook to get budget vs actual spending comparison
 */
export function useBudgetVsActual(year: number, month: number) {
  const { budgetSummaries, isLoading: budgetLoading } = useBudgetData({
    year,
    month,
    monthView: 1,
    enabled: true
  })

  const comparisonData = useMemo(() => {
    if (!budgetSummaries || budgetSummaries.length === 0) {
      return { comparisons: [], totalBudgeted: 0, totalSpent: 0 }
    }

    const monthData = budgetSummaries[0]
    let colorIndex = 0
    const comparisons: BudgetComparison[] = []

    for (const catRow of monthData.categories || []) {
      if (!catRow.category || !catRow.budget) continue

      // Skip system categories like Inflow
      if (catRow.category.is_system_category) continue
      if (catRow.category.name === 'Inflow: Ready to Assign') continue

      const budgeted = catRow.budget.budgeted || 0
      const activity = catRow.budget.activity || 0
      const spent = Math.abs(activity < 0 ? activity : 0) // Only negative activity is spending
      const remaining = budgeted - spent

      // Only include categories that have budgets or spending
      if (budgeted === 0 && spent === 0) continue

      comparisons.push({
        categoryId: catRow.category.id,
        categoryName: catRow.category.name,
        groupName: catRow.group_name,
        budgeted,
        spent,
        remaining,
        percentUsed: budgeted > 0 ? (spent / budgeted) * 100 : (spent > 0 ? 100 : 0),
        isOverBudget: remaining < 0,
        color: CHART_COLORS[colorIndex % CHART_COLORS.length]
      })
      colorIndex++
    }

    // Sort by percent used (highest first)
    comparisons.sort((a, b) => b.percentUsed - a.percentUsed)

    const totalBudgeted = comparisons.reduce((sum, c) => sum + c.budgeted, 0)
    const totalSpent = comparisons.reduce((sum, c) => sum + c.spent, 0)

    return { comparisons, totalBudgeted, totalSpent }
  }, [budgetSummaries])

  return {
    ...comparisonData,
    isLoading: budgetLoading
  }
}

interface CashFlowMonth {
  month: string
  monthName: string
  year: number
  monthNum: number
  income: number
  expenses: number
  netFlow: number
  savingsRate: number
}

/**
 * Hook to get cash flow (income vs expenses) data
 */
export function useCashFlow(endYear: number, endMonth: number, monthsCount: number = 6) {
  const { minorUnit } = useLedgerFormat()
  const { data: transactions, isLoading: transactionsLoading } = useTransactions()
  const { groups, isLoading: categoriesLoading } = useCategoryGroups()

  const cashFlowData = useMemo(() => {
    if (!transactions || !groups) {
      return { months: [], totalIncome: 0, totalExpenses: 0, avgSavingsRate: 0 }
    }

    // Find Inflow category for income detection
    const inflowCategoryIds = new Set<string>()
    for (const group of groups) {
      if (group.name?.includes('Inflow') || group.is_system_category_group) {
        for (const cat of group.categories || []) {
          inflowCategoryIds.add(cat.id)
        }
      }
    }

    // Calculate month range: selected month is the last month in the range
    const months: CashFlowMonth[] = []

    for (let i = -(monthsCount - 1); i <= 0; i++) {
      let year = endYear
      let month = endMonth + i

      while (month < 1) {
        month += 12
        year -= 1
      }
      while (month > 12) {
        month -= 12
        year += 1
      }

      const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
      months.push({
        month: `${year}-${String(month).padStart(2, '0')}`,
        monthName: monthNames[month - 1],
        year,
        monthNum: month,
        income: 0,
        expenses: 0,
        netFlow: 0,
        savingsRate: 0
      })
    }

    // Aggregate transactions
    for (const t of transactions) {
      if (!t.date || !t.budget_impact) continue

      const txMonth = t.date.slice(0, 7)
      const monthData = months.find(m => m.month === txMonth)
      const amount = transactionAmount(t, minorUnit)

      if (monthData) {
        if (amount > 0 && t.category_id && inflowCategoryIds.has(t.category_id)) {
          // Income (positive inflow transactions)
          monthData.income += amount
        } else if (amount < 0) {
          // Expenses (negative transactions)
          monthData.expenses += Math.abs(amount)
        }
      }
    }

    // Calculate net flow and savings rate for each month
    for (const m of months) {
      m.netFlow = m.income - m.expenses
      m.savingsRate = m.income > 0 ? ((m.income - m.expenses) / m.income) * 100 : 0
    }

    const totalIncome = months.reduce((sum, m) => sum + m.income, 0)
    const totalExpenses = months.reduce((sum, m) => sum + m.expenses, 0)
    const avgSavingsRate = totalIncome > 0 ? ((totalIncome - totalExpenses) / totalIncome) * 100 : 0

    return { months, totalIncome, totalExpenses, avgSavingsRate }
  }, [transactions, groups, endYear, endMonth, monthsCount, minorUnit])

  return {
    ...cashFlowData,
    isLoading: transactionsLoading || categoriesLoading
  }
}

interface NetWorthSnapshot {
  month: string
  monthName: string
  year: number
  monthNum: number
  assets: number
  liabilities: number
  netWorth: number
  byAccountType: {
    cash: number
    credit: number
    loan: number
    tracking: number
  }
}

/**
 * Hook to calculate net worth from current account balances
 * Note: This uses current balances, not historical snapshots
 * For historical data, we would need to calculate from running_balance_minor
 */
export function useNetWorth() {
  const { accounts, isLoading: accountsLoading } = useAccounts()

  const netWorthData = useMemo(() => {
    if (!accounts || accounts.length === 0) {
      return {
        totalAssets: 0,
        totalLiabilities: 0,
        netWorth: 0,
        byType: { cash: 0, credit: 0, loan: 0, tracking: 0 },
        accountBreakdown: []
      }
    }

    const byType = { cash: 0, credit: 0, loan: 0, tracking: 0 }
    const accountBreakdown: Array<{
      id: string
      name: string
      type: string
      balance: number
      isAsset: boolean
      color: string
    }> = []

    let colorIndex = 0

    for (const account of accounts) {
      const balance = account.current_balance || 0
      const accountType = account.account_type as 'cash' | 'credit' | 'loan' | 'tracking'

      byType[accountType] = (byType[accountType] || 0) + balance

      // Determine if this is an asset or liability based on account type
      // Cash and tracking accounts with positive balances are assets
      // Credit and loan accounts are typically liabilities (negative balances)
      const isAsset = accountType === 'cash' || accountType === 'tracking'

      accountBreakdown.push({
        id: account.id,
        name: account.name,
        type: accountType,
        balance,
        isAsset,
        color: CHART_COLORS[colorIndex % CHART_COLORS.length]
      })
      colorIndex++
    }

    // Calculate totals
    // Assets: positive balances in cash/tracking accounts
    // Liabilities: negative balances in credit/loan accounts (stored as negative)
    const totalAssets = byType.cash + byType.tracking
    const totalLiabilities = Math.abs(byType.credit) + Math.abs(byType.loan)
    const netWorth = totalAssets - totalLiabilities

    // Sort accounts by absolute balance
    accountBreakdown.sort((a, b) => Math.abs(b.balance) - Math.abs(a.balance))

    return {
      totalAssets,
      totalLiabilities,
      netWorth,
      byType,
      accountBreakdown
    }
  }, [accounts])

  return {
    ...netWorthData,
    isLoading: accountsLoading
  }
}

interface NetWorthHistoryPoint {
  label: string
  assets: number
  liabilities: number
  netWorth: number
}

/**
 * Hook to compute net worth over time from transaction running balances.
 * Groups accounts into assets (cash+tracking) vs liabilities (credit+loan)
 * and sums monthly balances across all accounts.
 */
export function useNetWorthHistory(monthsCount: number = 6, endYear?: number, endMonth?: number) {
  const { minorUnit } = useLedgerFormat()
  const { data: transactions, isLoading: transactionsLoading } = useTransactions()
  const { accounts, isLoading: accountsLoading } = useAccounts()

  const historyData = useMemo(() => {
    if (!transactions || !accounts || accounts.length === 0) {
      return { history: [] as NetWorthHistoryPoint[], dateLabels: [] as string[] }
    }

    const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
    const refYear = endYear ?? new Date().getFullYear()
    const refMonth = endMonth ?? (new Date().getMonth() + 1)

    // Generate date labels ending at refYear/refMonth
    const dateLabels: string[] = []
    for (let i = -(monthsCount - 1); i <= 0; i++) {
      let y = refYear
      let m = refMonth + i
      while (m < 1) { m += 12; y -= 1 }
      while (m > 12) { m -= 12; y += 1 }
      dateLabels.push(`${monthNames[m - 1]} ${y}`)
    }

    // Build per-account monthly balances (same approach as useAccountBalanceHistory)
    const accountMonthlyBalances = new Map<string, Map<string, number>>()

    for (const account of accounts) {
      const accountTxns = transactions
        .filter((t: Transaction) => t.account_id === account.id)
        .sort((a: Transaction, b: Transaction) => a.date.localeCompare(b.date))

      const monthlyBalances = new Map<string, number>()
      for (const txn of accountTxns) {
        if (!txn.running_balance_minor) continue
        const txnDate = new Date(txn.date)
        const monthKey = `${monthNames[txnDate.getMonth()]} ${txnDate.getFullYear()}`
        monthlyBalances.set(monthKey, minorToAmount(txn.running_balance_minor, minorUnit))
      }

      accountMonthlyBalances.set(account.id, monthlyBalances)
    }

    // Sum across accounts per month
    const lastLabel = dateLabels[dateLabels.length - 1]
    const history: NetWorthHistoryPoint[] = dateLabels.map(label => {
      let assets = 0
      let liabilities = 0

      for (const account of accounts) {
        const accountType = account.account_type as 'cash' | 'credit' | 'loan' | 'tracking'

        // For the last (most recent) month, use live current_balance
        // to stay consistent with useNetWorth()
        let balance: number
        if (label === lastLabel) {
          balance = account.current_balance || 0
        } else {
          const monthlyBalances = accountMonthlyBalances.get(account.id)
          let found: number | undefined
          const labelIndex = dateLabels.indexOf(label)

          // Walk backwards to find the most recent known balance
          for (let i = labelIndex; i >= 0; i--) {
            found = monthlyBalances?.get(dateLabels[i])
            if (found !== undefined) break
          }

          // If no transaction history at all, use opening balance
          balance = found ?? minorToAmount(account.opening_balance_minor ?? 0, minorUnit)
        }

        const isAsset = accountType === 'cash' || accountType === 'tracking'
        if (isAsset) {
          assets += balance
        } else {
          liabilities += Math.abs(balance)
        }
      }

      return { label, assets, liabilities, netWorth: assets - liabilities }
    })

    return { history, dateLabels }
  }, [transactions, accounts, monthsCount, endYear, endMonth, minorUnit])

  return {
    ...historyData,
    isLoading: transactionsLoading || accountsLoading
  }
}

interface PayeeSpending {
  payee: string
  amount: number
  transactionCount: number
  color: string
  percentage: number
}

/**
 * Hook to get spending by payee for a date range
 */
export function useSpendingByPayee(dateRange: DateRange) {
  const { minorUnit } = useLedgerFormat()
  const { data: transactions, isLoading: transactionsLoading } = useTransactions()
  const { groups, isLoading: categoriesLoading } = useCategoryGroups()

  const spendingData = useMemo(() => {
    if (!transactions || !groups) {
      return { byPayee: [], totalSpending: 0 }
    }

    // Create set of system category IDs to exclude
    const systemCategoryIds = new Set<string>()
    for (const group of groups) {
      if (group.name?.includes('Inflow') || group.is_system_category_group) {
        for (const cat of group.categories || []) {
          systemCategoryIds.add(cat.id)
        }
      }
    }

    // Filter transactions for the date range
    const filteredTransactions = transactions.filter((t: Transaction) => {
      if (!t.date || !t.budget_impact) return false
      if (t.date < dateRange.startDate || t.date > dateRange.endDate) return false
      if (!t.category_id) return false
      if (transactionAmount(t, minorUnit) >= 0) return false // Only outflows
      if (systemCategoryIds.has(t.category_id)) return false // Exclude system categories
      if (t.is_transfer) return false // Exclude transfers
      return true
    })

    // Aggregate by payee
    const payeeTotals = new Map<string, { amount: number; count: number }>()
    for (const t of filteredTransactions) {
      const payee = t.payee?.trim() || 'Unknown Payee'
      const amount = transactionAmount(t, minorUnit)
      const current = payeeTotals.get(payee) || { amount: 0, count: 0 }
      payeeTotals.set(payee, {
        amount: current.amount + Math.abs(amount),
        count: current.count + 1
      })
    }

    // Build payee spending array
    const totalSpending = Array.from(payeeTotals.values()).reduce((sum, p) => sum + p.amount, 0)
    let colorIndex = 0
    const byPayee: PayeeSpending[] = []

    for (const [payee, { amount, count }] of payeeTotals) {
      byPayee.push({
        payee,
        amount,
        transactionCount: count,
        color: CHART_COLORS[colorIndex % CHART_COLORS.length],
        percentage: totalSpending > 0 ? (amount / totalSpending) * 100 : 0
      })
      colorIndex++
    }

    // Sort by amount descending
    byPayee.sort((a, b) => b.amount - a.amount)

    return { byPayee, totalSpending }
  }, [transactions, groups, dateRange, minorUnit])

  return {
    ...spendingData,
    isLoading: transactionsLoading || categoriesLoading
  }
}

interface AccountBalanceHistory {
  accountId: string
  accountName: string
  accountType: string
  color: string
  balanceHistory: Array<{
    date: string
    balance: number
  }>
  currentBalance: number
  startBalance: number
  change: number
  changePercent: number
}

/**
 * Hook to get account balance history from running_balance_minor
 * Calculates historical balances per account from transaction data
 */
export function useAccountBalanceHistory(accountIds: string[], monthsCount: number = 6, endYear?: number, endMonth?: number) {
  const { minorUnit } = useLedgerFormat()
  const { data: transactions, isLoading: transactionsLoading } = useTransactions()
  const { accounts, isLoading: accountsLoading } = useAccounts()

  const balanceData = useMemo(() => {
    if (!transactions || !accounts) {
      return { accountHistories: [], dateLabels: [] }
    }

    // Filter to selected accounts (or all if none specified)
    const targetAccounts = accountIds.length > 0
      ? accounts.filter((a: any) => accountIds.includes(a.id))
      : accounts

    // Generate date labels: selected month is the last month in the range
    const dateLabels: string[] = []
    const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
    const refYear = endYear ?? new Date().getFullYear()
    const refMonth = endMonth ?? (new Date().getMonth() + 1)

    for (let i = -(monthsCount - 1); i <= 0; i++) {
      let y = refYear
      let m = refMonth + i
      while (m < 1) { m += 12; y -= 1 }
      while (m > 12) { m -= 12; y += 1 }
      dateLabels.push(`${monthNames[m - 1]} ${y}`)
    }

    // Process each account
    const accountHistories: AccountBalanceHistory[] = []
    let colorIndex = 0

    for (const account of targetAccounts) {
      // Get transactions for this account, sorted by date
      const accountTxns = transactions
        .filter((t: Transaction) => t.account_id === account.id)
        .sort((a: Transaction, b: Transaction) => a.date.localeCompare(b.date))

      // Build monthly balance points using running_balance_minor
      const monthlyBalances: Map<string, number> = new Map()

      for (const txn of accountTxns) {
        if (!txn.running_balance_minor) continue

        const txnDate = new Date(txn.date)
        const monthKey = `${monthNames[txnDate.getMonth()]} ${txnDate.getFullYear()}`

        // Keep the last balance for each month
        monthlyBalances.set(monthKey, minorToAmount(txn.running_balance_minor, minorUnit))
      }

      // Build balance history array aligned with date labels
      const balanceHistory: Array<{ date: string; balance: number }> = []
      let lastKnownBalance = minorToAmount(account.opening_balance_minor ?? 0, minorUnit)

      for (const label of dateLabels) {
        const balance = monthlyBalances.get(label)
        if (balance !== undefined) {
          lastKnownBalance = balance
        }
        balanceHistory.push({ date: label, balance: lastKnownBalance })
      }

      const startBalance = balanceHistory[0]?.balance || 0
      const currentBalance = account.current_balance || 0
      const change = currentBalance - startBalance
      const changePercent = startBalance !== 0 ? (change / Math.abs(startBalance)) * 100 : 0

      accountHistories.push({
        accountId: account.id,
        accountName: account.name,
        accountType: account.account_type,
        color: CHART_COLORS[colorIndex % CHART_COLORS.length],
        balanceHistory,
        currentBalance,
        startBalance,
        change,
        changePercent
      })
      colorIndex++
    }

    return { accountHistories, dateLabels }
  }, [transactions, accounts, accountIds, monthsCount, endYear, endMonth, minorUnit])

  return {
    ...balanceData,
    isLoading: transactionsLoading || accountsLoading
  }
}

/**
 * Hook to get 6-month spending trend for a specific category
 * Used for sparklines on budget page
 */
export function useCategorySpendingTrend(categoryId: string, year: number, month: number) {
  const { data: transactions, isLoading: transactionsLoading } = useTransactions()

  const trendData = useMemo(() => {
    if (!transactions || !categoryId) {
      return { months: [], trend: 'stable' as const, avgSpending: 0 }
    }

    // Calculate 6-month range (5 months before current + current month)
    const monthsData: Array<{
      month: string
      monthName: string
      year: number
      monthNum: number
      spending: number
    }> = []

    const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

    for (let i = -5; i <= 0; i++) {
      let calcYear = year
      let calcMonth = month + i

      while (calcMonth < 1) {
        calcMonth += 12
        calcYear -= 1
      }
      while (calcMonth > 12) {
        calcMonth -= 12
        calcYear += 1
      }

      monthsData.push({
        month: `${calcYear}-${String(calcMonth).padStart(2, '0')}`,
        monthName: monthNames[calcMonth - 1],
        year: calcYear,
        monthNum: calcMonth,
        spending: 0
      })
    }

    // Aggregate transactions by month for this category
    for (const t of transactions) {
      if (!t.date || t.category_id !== categoryId) continue
      if (!t.budget_impact || (t.amount ?? 0) >= 0) continue // Only outflows with budget impact

      const txMonth = t.date.slice(0, 7) // YYYY-MM
      const monthData = monthsData.find(m => m.month === txMonth)

      if (monthData) {
        monthData.spending += Math.abs(t.amount ?? 0)
      }
    }

    // Calculate trend (comparing last 3 months to first 3 months)
    const firstHalf = monthsData.slice(0, 3).reduce((sum, m) => sum + m.spending, 0)
    const secondHalf = monthsData.slice(3).reduce((sum, m) => sum + m.spending, 0)

    let trend: 'increasing' | 'decreasing' | 'stable' = 'stable'
    if (secondHalf > firstHalf * 1.1) {
      trend = 'increasing'
    } else if (secondHalf < firstHalf * 0.9) {
      trend = 'decreasing'
    }

    const totalSpending = monthsData.reduce((sum, m) => sum + m.spending, 0)
    const avgSpending = totalSpending / monthsData.length

    return { months: monthsData, trend, avgSpending }
  }, [transactions, categoryId, year, month])

  return {
    ...trendData,
    isLoading: transactionsLoading
  }
}

export { CHART_COLORS }
export type { CategorySpending, GroupSpending, MonthlySpending, BudgetComparison, CashFlowMonth, DateRange, NetWorthSnapshot, PayeeSpending, AccountBalanceHistory }
