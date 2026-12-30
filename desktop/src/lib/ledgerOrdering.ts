import type { Ledger } from '@/types'

export function sortLedgersByRecentUse(
  ledgers: Ledger[],
  ledgerLastUsedAt: Record<string, number>,
): Ledger[] {
  return ledgers
    .map((ledger, index) => ({ ledger, index }))
    .sort((left, right) => {
      const lastUsedDifference = (ledgerLastUsedAt[right.ledger.id] ?? 0)
        - (ledgerLastUsedAt[left.ledger.id] ?? 0)
      return lastUsedDifference || left.index - right.index
    })
    .map(({ ledger }) => ledger)
}
