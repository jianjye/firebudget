import type { Transaction } from '@/types'

export function filterAndSortTransactions(
  transactions: Transaction[],
  filters: {
    search?: string
    categoryIds?: string[]
    accountIds?: string[]
    dateFrom?: Date
    dateTo?: Date
    amountMin?: number
    amountMax?: number
  },
) {
  if (transactions.length === 0) return []

  let filtered = [...transactions]

  if (filters.search) {
    const searchLower = filters.search.toLowerCase()
    filtered = filtered.filter(
      (transaction) =>
        transaction.payee.toLowerCase().includes(searchLower) ||
        (transaction.category_display ?? '').toLowerCase().includes(searchLower) ||
        (transaction.memo ?? '').toLowerCase().includes(searchLower),
    )
  }

  if (filters.categoryIds?.length) {
    filtered = filtered.filter((transaction) =>
      filters.categoryIds!.includes(transaction.category_id ?? ''),
    )
  }

  if (filters.accountIds?.length) {
    filtered = filtered.filter((transaction) => filters.accountIds!.includes(transaction.account_id))
  }

  if (filters.dateFrom) {
    filtered = filtered.filter((transaction) => new Date(transaction.date) >= filters.dateFrom!)
  }

  if (filters.dateTo) {
    filtered = filtered.filter((transaction) => new Date(transaction.date) <= filters.dateTo!)
  }

  if (filters.amountMin !== undefined) {
    filtered = filtered.filter((transaction) => (transaction.amount ?? 0) >= filters.amountMin!)
  }

  if (filters.amountMax !== undefined) {
    filtered = filtered.filter((transaction) => (transaction.amount ?? 0) <= filters.amountMax!)
  }

  return filtered
}
