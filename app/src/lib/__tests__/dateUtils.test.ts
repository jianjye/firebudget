import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getTrailingMonthsRange, toLocalDateString } from '../dateUtils'

describe('toLocalDateString', () => {
  const originalTz = process.env.TZ

  beforeEach(() => {
    process.env.TZ = 'Asia/Kuala_Lumpur'
  })

  afterEach(() => {
    vi.useRealTimers()
    process.env.TZ = originalTz
  })

  it('uses the local date just after local midnight, when UTC is still on the previous day', () => {
    vi.useFakeTimers()
    // 00:30 on 26 Sep in UTC+8 is still 25 Sep in UTC.
    vi.setSystemTime(new Date('2026-09-25T16:30:00Z'))

    expect(new Date().toISOString().slice(0, 10)).toBe('2026-09-25')
    expect(toLocalDateString()).toBe('2026-09-26')
  })

  it('formats a given local date with zero padding', () => {
    expect(toLocalDateString(new Date(2026, 0, 5))).toBe('2026-01-05')
  })
})

describe('getTrailingMonthsRange', () => {
  const originalTz = process.env.TZ

  beforeEach(() => {
    process.env.TZ = 'Asia/Kuala_Lumpur'
  })

  afterEach(() => {
    process.env.TZ = originalTz
  })

  it('covers whole local months in a time zone ahead of UTC', () => {
    expect(getTrailingMonthsRange(2026, 4, 12)).toEqual({ startDate: '2025-05-01', endDate: '2026-04-30' })
  })

  it('handles a range that starts in the previous year', () => {
    expect(getTrailingMonthsRange(2026, 1, 12)).toEqual({ startDate: '2025-02-01', endDate: '2026-01-31' })
  })
})
