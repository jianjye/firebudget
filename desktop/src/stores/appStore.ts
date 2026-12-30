/**
 * Desktop app state store — manages active ledger, current budget period, and UI preferences.
 * No auth, no subscription state. Single-user desktop app.
 */

import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type { DateRangeType } from '@/lib/dateUtils'
import { APP_STATE_STORAGE_KEY } from '@/lib/appEnvironment'
import type { BudgetMonthView } from '@/lib/budgetMonthRange'

export type TransactionGroupMode = 'none' | 'month'

export interface TransactionViewState {
  selectedDateRange: DateRangeType
  isCustomRangeMode: boolean
  customDateRange: {
    from: string | null
    to: string | null
  }
  globalSearch: string
  transactionGroupMode: TransactionGroupMode
  uncategorizedOnly: boolean
  recurringExpanded: boolean
  columnSizing: Record<string, number>
}

export const DEFAULT_TRANSACTION_VIEW_STATE: TransactionViewState = {
  selectedDateRange: 'allDates',
  isCustomRangeMode: false,
  customDateRange: {
    from: null,
    to: null,
  },
  globalSearch: '',
  transactionGroupMode: 'none',
  uncategorizedOnly: false,
  recurringExpanded: false,
  columnSizing: {},
}

/** Saved views may predate the removal of weekly grouping. */
type StoredTransactionViewState = Partial<Omit<TransactionViewState, 'transactionGroupMode'>> & {
  transactionGroupMode?: TransactionGroupMode | 'week'
  showWeekHeaders?: boolean
}

function normalizeTransactionGroupMode(view?: StoredTransactionViewState): TransactionGroupMode {
  // Weekly grouping was removed; keep grouping on by mapping it to monthly.
  if (view?.transactionGroupMode === 'week') return 'month'
  if (view?.transactionGroupMode) return view.transactionGroupMode
  return view?.showWeekHeaders ? 'month' : DEFAULT_TRANSACTION_VIEW_STATE.transactionGroupMode
}

export function normalizeTransactionViewState(
  view?: StoredTransactionViewState,
): TransactionViewState {
  const { showWeekHeaders: _legacyWeekHeaders, ...rest } = view ?? {}

  return {
    ...DEFAULT_TRANSACTION_VIEW_STATE,
    ...rest,
    transactionGroupMode: normalizeTransactionGroupMode(view),
    customDateRange: {
      ...DEFAULT_TRANSACTION_VIEW_STATE.customDateRange,
      ...view?.customDateRange,
    },
    columnSizing: view?.columnSizing ?? DEFAULT_TRANSACTION_VIEW_STATE.columnSizing,
  }
}

const DEFAULT_PREFERENCES = {
  budgetMonthView: 3 as BudgetMonthView,
  sidebarCollapsed: false,
}

interface AppState {
  activeLedgerId: string | null
  ledgerLastUsedAt: Record<string, number>
  currentMonth: number
  currentYear: number
  preferences: {
    budgetMonthView: BudgetMonthView
    sidebarCollapsed: boolean
  }
  transactionViews: Record<string, TransactionViewState>
}

interface AppActions {
  setActiveLedger: (ledgerId: string) => void
  forgetLedgerUsage: (ledgerId: string) => void
  clearActiveLedger: () => void
  setCurrentPeriod: (month: number, year: number) => void
  updatePreference: <K extends keyof AppState['preferences']>(key: K, value: AppState['preferences'][K]) => void
  updateTransactionView: (scopeKey: string, patch: Partial<TransactionViewState>) => void
}

const now = new Date()

export const useAppStore = create<AppState & AppActions>()(
  persist(
    (set) => ({
      activeLedgerId: null,
      ledgerLastUsedAt: {},
      currentMonth: now.getMonth() + 1,
      currentYear: now.getFullYear(),
      preferences: DEFAULT_PREFERENCES,
      transactionViews: {},
      setActiveLedger: (ledgerId) => set((state) => ({
        activeLedgerId: ledgerId,
        ledgerLastUsedAt: {
          ...state.ledgerLastUsedAt,
          [ledgerId]: Date.now(),
        },
      })),
      forgetLedgerUsage: (ledgerId) => set((state) => {
        const { [ledgerId]: _forgotten, ...ledgerLastUsedAt } = state.ledgerLastUsedAt
        return { ledgerLastUsedAt }
      }),
      clearActiveLedger: () => set({ activeLedgerId: null }),
      setCurrentPeriod: (month, year) => set({ currentMonth: month, currentYear: year }),
      updatePreference: (key, value) =>
        set((state) => ({
          preferences: { ...state.preferences, [key]: value },
        })),
      updateTransactionView: (scopeKey, patch) =>
        set((state) => {
          const nextView = {
            ...normalizeTransactionViewState(state.transactionViews[scopeKey]),
            ...patch,
          }

          return {
            transactionViews: {
              ...state.transactionViews,
              [scopeKey]: normalizeTransactionViewState(nextView),
            },
          }
        }),
    }),
    {
      name: APP_STATE_STORAGE_KEY,
      merge: (persistedState, currentState) => {
        const persisted = (persistedState ?? {}) as Partial<AppState & AppActions>

        return {
          ...currentState,
          ...persisted,
          ledgerLastUsedAt: {
            ...currentState.ledgerLastUsedAt,
            ...persisted.ledgerLastUsedAt,
          },
          preferences: {
            ...DEFAULT_PREFERENCES,
            ...currentState.preferences,
            ...persisted.preferences,
          },
          transactionViews: Object.fromEntries(
            Object.entries({
              ...currentState.transactionViews,
              ...persisted.transactionViews,
            }).map(([scopeKey, view]) => [
              scopeKey,
              normalizeTransactionViewState(
                view as StoredTransactionViewState,
              ),
            ])
          ),
        }
      },
    }
  )
)
