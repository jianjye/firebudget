/**
 * Desktop Events layer — Tauri event subscriptions.
 *
 * Event names match the EVENT_* constants in desktop/src-tauri/src/events/mod.rs.
 */

import { nativeApi, type NativeUnlisten } from '@/native'
import type { RecurringMaterializationResult, Transaction } from '@/types'

// Event names matching Rust events/mod.rs
export const EVENTS = {
  RUNNING_BALANCES_UPDATED: 'running_balances_updated',
  BUDGETS_UPDATED: 'budgets_updated',
  CATEGORY_BUDGET_UPDATED: 'category_budget_updated',
  TRANSACTION_CREATED: 'transaction_created',
  TRANSACTION_UPDATED: 'transaction_updated',
  TRANSACTION_DELETED: 'transaction_deleted',
  IMPORT_COMPLETE: 'import_complete',
  CATEGORY_DELETED: 'category_deleted',
  CATEGORIES_CHANGED: 'categories_changed',
  CATEGORY_GROUP_DELETED: 'category_group_deleted',
  RECURRING_TRANSACTIONS_CHANGED: 'recurring_transactions_changed',
} as const

// Payload types matching Rust event payloads in events/payloads.rs
// plus the BudgetsInvalidatedPayload defined in events/mod.rs.

export interface RunningBalanceUpdatePayload {
  account_id: string
  transactions: { id: string; running_balance_minor: number }[]
}

/**
 * Emitted by every mutation command that affects budgets. Acts as a cache
 * invalidation signal — consumers refetch the month summary on receipt.
 */
export interface BudgetsUpdatedPayload {
  ledger_id: string
  year: number
  month: number
}

export interface CategoryBudgetUpdatedPayload {
  year: number
  month: number
  category: {
    category_id: string
    category_name: string
    group_id: string
    budget_id: string | null
    budgeted_minor: number
    activity_minor: number
    available_minor: number
  }
  summary: {
    available_to_budget: number
    total_budgeted: number
    total_outflows: number
  }
}

export interface TransactionCreatedPayload {
  transaction: Transaction
}

export interface TransactionUpdatedPayload {
  transaction: Transaction
}

export interface TransactionDeletedPayload {
  transaction_id: string
}

export interface ImportCompletePayload {
  ledger_id: string
  affected_months: Array<{ year: number; month: number }>
}

export interface CategoryDeletedPayload {
  category_id: string
  reassigned_to_category_id: string | null
}

export interface CategoryGroupDeletedPayload {
  category_group_id: string
  reassigned_to_group_id: string | null
}

export interface RecurringTransactionsChangedPayload {
  ledger_id: string
  materialization: RecurringMaterializationResult | null
}

// Listener helpers

export function onRunningBalancesUpdated(callback: (payload: RunningBalanceUpdatePayload) => void): Promise<NativeUnlisten> {
  return nativeApi.listen(EVENTS.RUNNING_BALANCES_UPDATED, (event) => callback(event.payload as RunningBalanceUpdatePayload))
}

export function onBudgetsUpdated(callback: (payload: BudgetsUpdatedPayload) => void): Promise<NativeUnlisten> {
  return nativeApi.listen(EVENTS.BUDGETS_UPDATED, (event) => callback(event.payload as BudgetsUpdatedPayload))
}

export function onCategoryBudgetUpdated(callback: (payload: CategoryBudgetUpdatedPayload) => void): Promise<NativeUnlisten> {
  return nativeApi.listen(EVENTS.CATEGORY_BUDGET_UPDATED, (event) => callback(event.payload as CategoryBudgetUpdatedPayload))
}

export function onTransactionCreated(callback: (payload: TransactionCreatedPayload) => void): Promise<NativeUnlisten> {
  return nativeApi.listen(EVENTS.TRANSACTION_CREATED, (event) => callback(event.payload as TransactionCreatedPayload))
}

export function onTransactionUpdated(callback: (payload: TransactionUpdatedPayload) => void): Promise<NativeUnlisten> {
  return nativeApi.listen(EVENTS.TRANSACTION_UPDATED, (event) => callback(event.payload as TransactionUpdatedPayload))
}

export function onTransactionDeleted(callback: (payload: TransactionDeletedPayload) => void): Promise<NativeUnlisten> {
  return nativeApi.listen(EVENTS.TRANSACTION_DELETED, (event) => callback(event.payload as TransactionDeletedPayload))
}

export function onImportComplete(callback: (payload: ImportCompletePayload) => void): Promise<NativeUnlisten> {
  return nativeApi.listen(EVENTS.IMPORT_COMPLETE, (event) => callback(event.payload as ImportCompletePayload))
}

export function onCategoryDeleted(callback: (payload: CategoryDeletedPayload) => void): Promise<NativeUnlisten> {
  return nativeApi.listen(EVENTS.CATEGORY_DELETED, (event) => callback(event.payload as CategoryDeletedPayload))
}

export function onCategoriesChanged(callback: (payload: { ledger_id: string }) => void): Promise<NativeUnlisten> {
  return nativeApi.listen(EVENTS.CATEGORIES_CHANGED, (event) => callback(event.payload as { ledger_id: string }))
}

export function onCategoryGroupDeleted(callback: (payload: CategoryGroupDeletedPayload) => void): Promise<NativeUnlisten> {
  return nativeApi.listen(EVENTS.CATEGORY_GROUP_DELETED, (event) => callback(event.payload as CategoryGroupDeletedPayload))
}

export function onRecurringTransactionsChanged(
  callback: (payload: RecurringTransactionsChangedPayload) => void,
): Promise<NativeUnlisten> {
  return nativeApi.listen(
    EVENTS.RECURRING_TRANSACTIONS_CHANGED,
    (event) => callback(event.payload as RecurringTransactionsChangedPayload),
  )
}
