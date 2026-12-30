import { describe, expect, it } from 'vitest'
import { getMonthPageSize, getVisibleMonths, shiftMonth } from '../budgetMonthRange'

describe('shiftMonth', () => {
  it('crosses year boundaries in both directions', () => {
    expect(shiftMonth(2026, 1, -1)).toEqual({ year: 2025, month: 12 })
    expect(shiftMonth(2025, 12, 1)).toEqual({ year: 2026, month: 1 })
    expect(shiftMonth(2026, 2, -6)).toEqual({ year: 2025, month: 8 })
    expect(shiftMonth(2026, 11, 14)).toEqual({ year: 2028, month: 1 })
    expect(shiftMonth(2026, 12, -12)).toEqual({ year: 2025, month: 12 })
  })
})

describe('getVisibleMonths', () => {
  it('shows only the selected month in the 1-month view', () => {
    expect(getVisibleMonths(2026, 4, 1)).toEqual([[2026, 4]])
  })

  it('centres the selected month in the 3-month view', () => {
    expect(getVisibleMonths(2026, 1, 3)).toEqual([[2025, 12], [2026, 1], [2026, 2]])
  })

  it('puts the selected month second from the right in the 6-month view', () => {
    expect(getVisibleMonths(2026, 2, 6)).toEqual([
      [2025, 10], [2025, 11], [2025, 12], [2026, 1], [2026, 2], [2026, 3],
    ])
  })
})

describe('getMonthPageSize', () => {
  it('jumps a full screen of months, and three in the 1-month view', () => {
    expect(getMonthPageSize(1)).toBe(3)
    expect(getMonthPageSize(3)).toBe(3)
    expect(getMonthPageSize(6)).toBe(6)
  })
})
