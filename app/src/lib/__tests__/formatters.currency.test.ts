import { describe, expect, it } from 'vitest'
import {
  formatCurrency,
  formatCurrencyFromMinor,
  parseAmountToMinor,
} from '@/lib/formatters'

function normalizeWhitespace(value: string): string {
  return value.replace(/\u00A0/g, ' ').replace(/\u202F/g, ' ')
}

describe('currency formatters', () => {
  it('formats USD with comma-dot separators and 2 decimals', () => {
    expect(normalizeWhitespace(formatCurrency(1234.56, 'USD', 'comma_dot', 2))).toContain('1,234.56')
  })

  it('formats EUR with dot-comma separators', () => {
    const formatted = normalizeWhitespace(formatCurrency(1234.56, 'EUR', 'dot_comma', 2))
    expect(formatted).toContain('1.234,56')
    expect(formatted).toContain('€')
  })

  it('formats JPY with zero decimals', () => {
    const formatted = normalizeWhitespace(formatCurrencyFromMinor(1234, 'JPY', 'comma_dot', 0))
    expect(formatted).toContain('1,234')
    expect(formatted).not.toContain('.')
  })

  it('formats KWD with 3 decimals', () => {
    expect(normalizeWhitespace(formatCurrencyFromMinor(12345, 'KWD', 'comma_dot', 3))).toContain('12.345')
  })

  it('parses comma-decimal and currency-specific minor units', () => {
    expect(parseAmountToMinor('1.234,56', 2, 'dot_comma')).toBe(123456)
    expect(parseAmountToMinor('1500', 0, 'comma_dot')).toBe(1500)
    expect(parseAmountToMinor('12.345', 3, 'comma_dot')).toBe(12345)
    expect(parseAmountToMinor('12.34', 0, 'comma_dot')).toBeNull()
  })
})
