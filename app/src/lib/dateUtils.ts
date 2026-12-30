export type DateRangeType = 'thisMonth' | 'latest3Months' | 'thisYear' | 'lastYear' | 'allDates'

export interface DateRange {
  startDate?: string
  endDate?: string
}

export function getDateRange(type: DateRangeType): DateRange {
  const now = new Date()
  const currentYear = now.getFullYear()
  const currentMonth = now.getMonth()

  switch (type) {
    case 'thisMonth': {
      const startOfMonth = new Date(currentYear, currentMonth, 1)
      const endOfMonth = new Date(currentYear, currentMonth + 1, 0)
      return {
        startDate: toLocalDateString(startOfMonth),
        endDate: toLocalDateString(endOfMonth),
      }
    }
    case 'latest3Months': {
      const threeMonthsAgo = new Date(currentYear, currentMonth - 2, 1)
      const endOfCurrentMonth = new Date(currentYear, currentMonth + 1, 0)
      return {
        startDate: toLocalDateString(threeMonthsAgo),
        endDate: toLocalDateString(endOfCurrentMonth),
      }
    }
    case 'thisYear': {
      const startOfYear = new Date(currentYear, 0, 1)
      const endOfYear = new Date(currentYear, 11, 31)
      return {
        startDate: toLocalDateString(startOfYear),
        endDate: toLocalDateString(endOfYear),
      }
    }
    case 'lastYear': {
      const lastYear = currentYear - 1
      const startOfLastYear = new Date(lastYear, 0, 1)
      const endOfLastYear = new Date(lastYear, 11, 31)
      return {
        startDate: toLocalDateString(startOfLastYear),
        endDate: toLocalDateString(endOfLastYear),
      }
    }
    case 'allDates':
    default:
      return {}
  }
}

/** `YYYY-MM-DD` for the date in the user's local time zone (unlike `toISOString`, which is UTC). */
export function toLocalDateString(date: Date = new Date()): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

export function getDateRangeLabel(type: DateRangeType): string {
  switch (type) {
    case 'thisMonth':
      return 'This Month'
    case 'latest3Months':
      return 'Latest 3 Months'
    case 'thisYear':
      return 'This Year'
    case 'lastYear':
      return 'Last Year'
    case 'allDates':
    default:
      return 'All Dates'
  }
}

/** Local `YYYY-MM-DD` bounds for the `count` months ending with `month` (1-12) of `year`. */
export function getTrailingMonthsRange(year: number, month: number, count: number): { startDate: string; endDate: string } {
  return {
    startDate: toLocalDateString(new Date(year, month - count, 1)),
    endDate: toLocalDateString(new Date(year, month, 0)),
  }
}
