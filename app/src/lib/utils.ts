import { type ClassValue, clsx } from "clsx"
import { twMerge } from "tailwind-merge"
import type { Account } from "@/types"

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}


// Account sorting utilities for consistent ordering across all components
export const sortAccountsByName = <T extends { name: string }>(accounts: T[]): T[] => 
  accounts.sort((a, b) => a.name.localeCompare(b.name))

export const sortAccountsByTypeAndName = (accounts: Account[]): Account[] =>
  accounts.sort((a, b) => {
    // First by account type, then by name within type
    if (a.account_type !== b.account_type) {
      return a.account_type.localeCompare(b.account_type)
    }
    return a.name.localeCompare(b.name)
  })

// Group accounts by type and sort each group by name
export const groupAndSortAccountsByType = (accounts: Account[]): Record<string, Account[]> => {
  const groups: Record<string, Account[]> = {}
  
  accounts.forEach(account => {
    if (!groups[account.account_type]) {
      groups[account.account_type] = []
    }
    groups[account.account_type].push(account)
  })
  
  // Sort accounts within each group by name
  Object.keys(groups).forEach(type => {
    groups[type].sort((a, b) => a.name.localeCompare(b.name))
  })
  
  return groups
}