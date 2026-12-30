export type BudgetMonthView = 1 | 3 | 6

export const BUDGET_MONTH_VIEWS: readonly BudgetMonthView[] = [1, 3, 6]

/** Months shown before the selected month in each view. */
const MONTHS_BEFORE_SELECTED: Record<BudgetMonthView, number> = {
  1: 0,
  3: 1,
  // Four months of history, the selected month, then one month ahead.
  6: 4,
}

export function shiftMonth(year: number, month: number, delta: number): { year: number; month: number } {
  const zeroBased = year * 12 + (month - 1) + delta
  return { year: Math.floor(zeroBased / 12), month: (((zeroBased % 12) + 12) % 12) + 1 }
}

/** The months a view shows for a selected month, oldest first. */
export function getVisibleMonths(year: number, month: number, monthView: number): Array<[number, number]> {
  const before = MONTHS_BEFORE_SELECTED[monthView as BudgetMonthView] ?? 0

  return Array.from({ length: monthView }, (_, index) => {
    const shifted = shiftMonth(year, month, index - before)
    return [shifted.year, shifted.month] as [number, number]
  })
}

/** How far the page-jump buttons move: a full screen of months, and never less than three. */
export function getMonthPageSize(monthView: number): number {
  return Math.max(monthView, 3)
}
