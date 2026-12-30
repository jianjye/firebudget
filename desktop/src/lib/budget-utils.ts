import type { BudgetSummary } from '@/types'

export function getAffectedCellKeys(
  categoryId: string,
  year: number,
  month: number,
  budgetSummaries: BudgetSummary[],
): string[] {
  const affectedCellKeys: string[] = []
  const editedYearMonth = year * 12 + month

  budgetSummaries.forEach((summary) => {
    const summaryYearMonth = summary.year * 12 + summary.month

    if (summaryYearMonth >= editedYearMonth) {
      affectedCellKeys.push(`${categoryId}-${summary.year}-${summary.month}`)
    }
  })

  return affectedCellKeys
}
