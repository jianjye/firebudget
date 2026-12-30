import { describe, expect, it } from 'vitest'
import type { Ledger } from '@/types'
import { sortLedgersByRecentUse } from '@/lib/ledgerOrdering'

const ledgers = [
  { id: 'never-used-1' },
  { id: 'older' },
  { id: 'recent' },
  { id: 'never-used-2' },
] as Ledger[]

describe('sortLedgersByRecentUse', () => {
  it('sorts used ledgers newest first and preserves never-used order', () => {
    expect(sortLedgersByRecentUse(ledgers, {
      older: 100,
      recent: 200,
    }).map((ledger) => ledger.id)).toEqual([
      'recent',
      'older',
      'never-used-1',
      'never-used-2',
    ])
  })

  it('does not mutate the backend ledger order', () => {
    sortLedgersByRecentUse(ledgers, { recent: 200 })

    expect(ledgers.map((ledger) => ledger.id)).toEqual([
      'never-used-1',
      'older',
      'recent',
      'never-used-2',
    ])
  })
})
