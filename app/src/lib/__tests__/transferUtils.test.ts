import { describe, expect, it } from 'vitest'
import { normalizeTransferDirection } from '../transferUtils'

describe('normalizeTransferDirection', () => {
  it('keeps an outflow directed from the current account', () => {
    expect(normalizeTransferDirection('checking', 'loan', -50_000)).toEqual({
      fromAccountId: 'checking',
      toAccountId: 'loan',
      amountMinor: 50_000,
    })
  })

  it('reverses an inflow so the current account is the destination', () => {
    expect(normalizeTransferDirection('loan', 'checking', 50_000)).toEqual({
      fromAccountId: 'checking',
      toAccountId: 'loan',
      amountMinor: 50_000,
    })
  })
})
