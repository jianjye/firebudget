import type { FilterFn } from '@tanstack/react-table'
import type { Transaction } from '@/types'
import { getDateRange, type DateRangeType } from './dateUtils'

export const nullFilter: FilterFn<Transaction> = (row, columnId, filterValue) => {
  if (filterValue === null) {
    const value = row.getValue(columnId)
    return value == null || value === ''
  }

  return row.getValue(columnId) === filterValue
}

export interface DateFilterValue {
  type: 'preset' | 'custom'
  preset?: DateRangeType
  customRange?: {
    from: Date
    to: Date
  }
}

export const dateFilter: FilterFn<Transaction> = (row, columnId, filterValue: DateFilterValue) => {
  const transactionDate = new Date(row.getValue(columnId) as string)

  if (filterValue.type === 'preset' && filterValue.preset) {
    if (filterValue.preset === 'allDates') {
      return true
    }

    const dateRange = getDateRange(filterValue.preset)
    if (dateRange.startDate && dateRange.endDate) {
      const startDate = new Date(dateRange.startDate)
      const endDate = new Date(dateRange.endDate)
      return transactionDate >= startDate && transactionDate <= endDate
    }

    return true
  }

  if (filterValue.type === 'custom' && filterValue.customRange) {
    const fromDate = filterValue.customRange.from instanceof Date
      ? filterValue.customRange.from
      : new Date(filterValue.customRange.from)
    const toDate = filterValue.customRange.to instanceof Date
      ? filterValue.customRange.to
      : new Date(filterValue.customRange.to)

    if (Number.isNaN(fromDate.getTime()) || Number.isNaN(toDate.getTime())) {
      return true
    }

    const startOfDayUtc = new Date(Date.UTC(
      fromDate.getFullYear(),
      fromDate.getMonth(),
      fromDate.getDate(),
      0,
      0,
      0,
      0,
    ))

    const endOfDayUtc = new Date(Date.UTC(
      toDate.getFullYear(),
      toDate.getMonth(),
      toDate.getDate(),
      23,
      59,
      59,
      999,
    ))

    return transactionDate >= startOfDayUtc && transactionDate <= endOfDayUtc
  }

  return true
}

export const tableFilters = {
  nullFilter,
  dateFilter,
}
