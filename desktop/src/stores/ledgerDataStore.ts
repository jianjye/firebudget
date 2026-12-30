/**
 * Ledger data store — O(1) account lookups, synced from React Query.
 */

import { create } from 'zustand'
import type { Account } from '@/types'

interface LedgerDataStore {
  accountsMap: Map<string, Account>
  allAccountsArray: Account[]
  totalActiveBalance: number

  syncAccounts: (accounts: Account[]) => void
  getAccount: (id: string) => Account | undefined
  getAccountsByType: (type: string) => Account[]
  clear: () => void
}

export const useLedgerDataStore = create<LedgerDataStore>((set, get) => ({
  accountsMap: new Map(),
  allAccountsArray: [],
  totalActiveBalance: 0,

  syncAccounts: (accounts) => {
    const map = new Map<string, Account>()
    for (const account of accounts) {
      map.set(account.id, account)
    }

    const openAccounts = accounts.filter((a) => !a.closed_at)
    const totalBalance = openAccounts.reduce(
      (sum, a) => sum + (a.current_balance_minor ?? 0),
      0
    )

    set({
      accountsMap: map,
      allAccountsArray: accounts,
      totalActiveBalance: totalBalance,
    })
  },

  getAccount: (id) => get().accountsMap.get(id),

  getAccountsByType: (type) =>
    get().allAccountsArray.filter((a) => a.account_type === type),

  clear: () =>
    set({
      accountsMap: new Map(),
      allAccountsArray: [],
      totalActiveBalance: 0,
    }),
}))
