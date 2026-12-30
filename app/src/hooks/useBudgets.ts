import { useEffect, useMemo } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { apiClient } from '@/lib/api'
import { getVisibleMonths, shiftMonth } from '@/lib/budgetMonthRange'
import { useLedgerContext } from './useLedgerContext'
import type { Budget, BudgetSummary, BudgetUpdateResponse, CategoryGroup, MultiMonthBudgetSummary } from '@/types'

export const budgetKeys = {
  all: (ledgerId: string) => ['budgets', ledgerId] as const,
  multiMonth: (
    ledgerId: string,
    startYear: number,
    startMonth: number,
    endYear: number,
    endMonth: number,
  ) => ['budgets', ledgerId, 'multiMonth', startYear, startMonth, endYear, endMonth] as const,
  month: (ledgerId: string, year: number, month: number) =>
    ['budgets', ledgerId, 'month', year, month] as const,
  threeMonth: (ledgerId: string, year: number, month: number) =>
    ['budgets', ledgerId, 'threeMonth', year, month] as const,
}

interface UseBudgetDataOptions {
  year: number
  month: number
  monthView: number
  categoryGroups?: CategoryGroup[]
  enabled?: boolean
}

interface UseBudgetDataReturn {
  budgetSummaries: BudgetSummary[]
  isLoading: boolean
  isPartiallyLoaded: boolean
  loadingProgress: number
  hasError: boolean
  errors: Error[]
  totalMonthsNeeded: number
  loadedMonthsCount: number
  loadingMonths: Array<[number, number]>
}

function calculateMonthRange(
  year: number,
  month: number,
  monthView: number,
): {
  startYear: number
  startMonth: number
  endYear: number
  endMonth: number
  monthsNeeded: Array<[number, number]>
} {
  const monthsNeeded = getVisibleMonths(year, month, monthView)
  const [startYear, startMonth] = monthsNeeded[0]
  const [endYear, endMonth] = monthsNeeded[monthsNeeded.length - 1]

  return { startYear, startMonth, endYear, endMonth, monthsNeeded }
}

function primeMonthBudgetCaches(
  queryClient: ReturnType<typeof useQueryClient>,
  ledgerId: string,
  data: MultiMonthBudgetSummary,
) {
  data.months.forEach((summary) => {
    queryClient.setQueryData<MultiMonthBudgetSummary>(
      budgetKeys.month(ledgerId, summary.year, summary.month),
      {
        months: [summary],
        start_year: summary.year,
        start_month: summary.month,
        month_count: 1,
      },
    )
  })
}

async function fetchAndPrimeMultiMonthBudget(
  queryClient: ReturnType<typeof useQueryClient>,
  ledgerId: string,
  startYear: number,
  startMonth: number,
  endYear: number,
  endMonth: number,
) {
  const data = await apiClient.getMultiMonthBudget(ledgerId, startYear, startMonth, endYear, endMonth)
  primeMonthBudgetCaches(queryClient, ledgerId, data)
  return data
}

export function useBudgetData({
  year,
  month,
  monthView,
  categoryGroups = [],
  enabled = true,
}: UseBudgetDataOptions): UseBudgetDataReturn {
  const ledgerId = useLedgerContext()
  const queryClient = useQueryClient()

  const { startYear, startMonth, endYear, endMonth, monthsNeeded } = useMemo(
    () => calculateMonthRange(year, month, monthView),
    [year, month, monthView],
  )

  const query = useQuery({
    queryKey: budgetKeys.multiMonth(ledgerId, startYear, startMonth, endYear, endMonth),
    queryFn: () => fetchAndPrimeMultiMonthBudget(queryClient, ledgerId, startYear, startMonth, endYear, endMonth),
    enabled: enabled && !!ledgerId,
    staleTime: 30000,
  })

  const loadedBudgetSummaries = useMemo(() => {
    const summaryMap = new Map(
      (query.data?.months ?? []).map((summary) => [`${summary.year}-${summary.month}`, summary] as const),
    )

    return monthsNeeded
      .map(([targetYear, targetMonth]) => {
        const monthKey = `${targetYear}-${targetMonth}` as const
        const rangeSummary = summaryMap.get(monthKey)

        if (rangeSummary) return rangeSummary

        const cachedMonthData = queryClient.getQueryData<MultiMonthBudgetSummary>(
          budgetKeys.month(ledgerId, targetYear, targetMonth),
        )

        return cachedMonthData?.months?.[0]
      })
      .filter((summary): summary is BudgetSummary => summary !== undefined)
  }, [ledgerId, monthsNeeded, query.data?.months, queryClient])

  useEffect(() => {
    if (!query.data || !ledgerId) return
    primeMonthBudgetCaches(queryClient, ledgerId, query.data)
  }, [ledgerId, query.data, queryClient])

  useEffect(() => {
    if (!ledgerId || !enabled || !query.data) return

    const adjacentCenters = [-1, 1].map((delta) => shiftMonth(year, month, delta))

    adjacentCenters.forEach(({ year: adjacentYear, month: adjacentMonth }) => {
      const adjacentRange = calculateMonthRange(adjacentYear, adjacentMonth, monthView)
      queryClient.prefetchQuery({
        queryKey: budgetKeys.multiMonth(
          ledgerId,
          adjacentRange.startYear,
          adjacentRange.startMonth,
          adjacentRange.endYear,
          adjacentRange.endMonth,
        ),
        queryFn: () => fetchAndPrimeMultiMonthBudget(
          queryClient,
          ledgerId,
          adjacentRange.startYear,
          adjacentRange.startMonth,
          adjacentRange.endYear,
          adjacentRange.endMonth,
        ),
        staleTime: 30000,
      })
    })
  }, [enabled, ledgerId, month, monthView, query.data, queryClient, year])

  const budgetSummaries = useMemo(
    () => normalizeBudgetSummaries(loadedBudgetSummaries, monthsNeeded, categoryGroups),
    [loadedBudgetSummaries, monthsNeeded, categoryGroups],
  )

  const loadingMonths = useMemo(() => {
    if (!query.isLoading || loadedBudgetSummaries.length === monthsNeeded.length) return []

    const loadedMonthKeys = new Set(loadedBudgetSummaries.map((summary) => `${summary.year}-${summary.month}`))
    return monthsNeeded.filter(([targetYear, targetMonth]) => !loadedMonthKeys.has(`${targetYear}-${targetMonth}`))
  }, [query.isLoading, loadedBudgetSummaries, monthsNeeded])

  const loadedMonthsCount = loadedBudgetSummaries.length
  const totalMonthsNeeded = monthsNeeded.length
  const loadingProgress = totalMonthsNeeded > 0 ? (loadedMonthsCount / totalMonthsNeeded) * 100 : 0

  return {
    budgetSummaries,
    isLoading: query.isLoading,
    isPartiallyLoaded: loadedMonthsCount > 0 && loadedMonthsCount < totalMonthsNeeded,
    loadingProgress,
    hasError: query.isError,
    errors: query.error ? [query.error] : [],
    totalMonthsNeeded,
    loadedMonthsCount,
    loadingMonths,
  }
}

export function useBudget(year: number, month: number) {
  const ledgerId = useLedgerContext()

  return useQuery({
    queryKey: budgetKeys.month(ledgerId, year, month),
    queryFn: () => apiClient.getMultiMonthBudget(ledgerId, year, month, year, month),
    enabled: !!ledgerId && !!year && !!month,
    staleTime: 30000,
    select: (data) => data.months?.[0] || null,
  })
}

export function useBudgetMutations() {
  const ledgerId = useLedgerContext()
  const queryClient = useQueryClient()

  const invalidateBudgetQueries = () => {
    queryClient.invalidateQueries({ queryKey: budgetKeys.all(ledgerId) })
    queryClient.invalidateQueries({ queryKey: ['categoryDeletionInfo', ledgerId] })
  }

  const updateBudgetMutation = useMutation({
    mutationFn: async ({
      year,
      month,
      categoryId,
      amount,
    }: {
      year: number
      month: number
      categoryId: string
      amount: number
    }): Promise<BudgetUpdateResponse> => apiClient.updateBudgetAmount(ledgerId, year, month, categoryId, amount),
    onMutate: async ({ year, month, categoryId, amount }) => {
      await queryClient.cancelQueries({ queryKey: budgetKeys.all(ledgerId) })

      const previousData = queryClient.getQueriesData({ queryKey: budgetKeys.all(ledgerId) })

      queryClient.setQueriesData(
        { queryKey: budgetKeys.all(ledgerId) },
        (old: any) => {
          if (!old?.months) return old

          return {
            ...old,
            months: old.months.map((monthData: BudgetSummary) => {
              if (monthData.year !== year || monthData.month !== month) return monthData

              return {
                ...monthData,
                categories: monthData.categories.map((categoryBudget: any) => {
                  if (categoryBudget.category.id !== categoryId) return categoryBudget

                  const oldBudgeted = categoryBudget.budget?.budgeted || 0
                  const diff = amount - oldBudgeted

                  return {
                    ...categoryBudget,
                    budget: {
                      ...categoryBudget.budget,
                      budgeted: amount,
                      available: (categoryBudget.budget?.available || 0) + diff,
                    },
                  }
                }),
              }
            }),
          }
        },
      )

      return { previousData }
    },
    onError: (_error, _variables, context) => {
      if (context?.previousData) {
        context.previousData.forEach(([queryKey, data]) => {
          queryClient.setQueryData(queryKey, data)
        })
      }
      toast.error('Failed to update budget. Please try again.')
    },
    onSettled: () => {
      invalidateBudgetQueries()
    },
  })

  const copyFromPreviousMutation = useMutation({
    mutationFn: async ({ year, month }: { year: number; month: number }) =>
      apiClient.copyBudgetFromPrevious(ledgerId, year, month),
    onSuccess: (result) => {
      toast.success(`Copied ${result.copied_count} budget entries from previous month`)
    },
    onError: () => {
      toast.error('Failed to copy budget from previous month')
    },
    onSettled: () => {
      invalidateBudgetQueries()
    },
  })

  const calculateHistoricalMutation = useMutation({
    mutationFn: async ({
      categoryId,
      calculationType,
      year,
      month,
    }: {
      categoryId: string
      calculationType: string
      year: number
      month: number
    }) => apiClient.calculateHistoricalBudget(ledgerId, categoryId, calculationType, year, month),
    onSuccess: () => {
      invalidateBudgetQueries()
    },
    onError: () => {
      toast.error('Failed to calculate budget')
    },
  })

  const bulkCalculateHistoricalMutation = useMutation({
    mutationFn: async ({
      calculationType,
      year,
      month,
    }: {
      calculationType: string
      year: number
      month: number
    }) => apiClient.bulkCalculateHistorical(ledgerId, calculationType, year, month),
    onSuccess: (result) => {
      toast.success(`Updated ${result.successful_updates} budget entries`)
    },
    onError: () => {
      toast.error('Failed to calculate budgets')
    },
    onSettled: () => {
      invalidateBudgetQueries()
    },
  })

  return {
    updateBudget: (year: number, month: number, categoryId: string, amount: number) =>
      updateBudgetMutation.mutateAsync({ year, month, categoryId, amount }),
    copyFromPrevious: (year: number, month: number) =>
      copyFromPreviousMutation.mutateAsync({ year, month }),
    calculateHistorical: (categoryId: string, calculationType: string, year: number, month: number) =>
      calculateHistoricalMutation.mutateAsync({ categoryId, calculationType, year, month }),
    bulkCalculateHistorical: (calculationType: string, year: number, month: number) =>
      bulkCalculateHistoricalMutation.mutateAsync({ calculationType, year, month }),
    isUpdating: updateBudgetMutation.isPending,
    isCopying: copyFromPreviousMutation.isPending,
    isCalculating: calculateHistoricalMutation.isPending,
    isBulkCalculating: bulkCalculateHistoricalMutation.isPending,
    updateError: updateBudgetMutation.error,
    copyError: copyFromPreviousMutation.error,
  }
}

export function generatePlaceholderMonth(
  year: number,
  month: number,
  categoryGroups: CategoryGroup[],
): BudgetSummary {
  const categories = categoryGroups.flatMap((group) =>
    (group.categories || []).map((category: any) => ({
      category,
      budget: {
        id: '',
        ledger_id: '',
        category_id: category.id,
        month,
        year,
        budgeted: 0,
        activity: 0,
        available: 0,
        budgeted_minor: 0,
        activity_minor: 0,
        available_minor: 0,
        created_at: '',
        updated_at: '',
      } as Budget,
      group_name: group.name,
    })),
  )

  return {
    year,
    month,
    total_budgeted: 0,
    total_outflows: 0,
    total_balance: 0,
    available_to_budget: 0,
    categories,
    hidden_categories_summary: {
      count: 0,
      totals: {
        budgeted: 0,
        activity: 0,
        available: 0,
      },
      budgeted_minor: 0,
      activity_minor: 0,
      available_minor: 0,
    },
  }
}

function normalizeBudgetSummaries(
  loadedSummaries: BudgetSummary[],
  monthsNeeded: Array<[number, number]>,
  categoryGroups: CategoryGroup[],
): BudgetSummary[] {
  const summaryMap = new Map(
    (loadedSummaries ?? []).map((summary) => [`${summary.year}-${summary.month}`, summary] as const),
  )

  return monthsNeeded.map(([targetYear, targetMonth]) =>
    summaryMap.get(`${targetYear}-${targetMonth}`) ??
    generatePlaceholderMonth(targetYear, targetMonth, categoryGroups),
  )
}
