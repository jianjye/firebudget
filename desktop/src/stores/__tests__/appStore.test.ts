import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_TRANSACTION_VIEW_STATE,
  normalizeTransactionViewState,
  useAppStore,
} from '@/stores/appStore'

describe('appStore transaction views', () => {
  beforeEach(() => {
    useAppStore.setState((state) => ({
      ...state,
      activeLedgerId: null,
      ledgerLastUsedAt: {},
      transactionViews: {},
    }))
  })

  it('restores each account recurring preference after persisted state is rehydrated', async () => {
    const { updateTransactionView } = useAppStore.getState()
    updateTransactionView('ledger-1:acc-1', { recurringExpanded: true })
    updateTransactionView('ledger-1:acc-2', { recurringExpanded: false })
    const storage = useAppStore.persist.getOptions().storage!
    const storageKey = useAppStore.persist.getOptions().name!
    const saved = await storage.getItem(storageKey)
    useAppStore.setState({ transactionViews: {} })
    await storage.setItem(storageKey, saved!)
    await useAppStore.persist.rehydrate()
    expect(useAppStore.getState().transactionViews['ledger-1:acc-1'].recurringExpanded).toBe(true)
    expect(useAppStore.getState().transactionViews['ledger-1:acc-2'].recurringExpanded).toBe(false)
    expect(normalizeTransactionViewState({ globalSearch: 'rent' }).recurringExpanded).toBe(false)
  })

  it('records and forgets when each ledger was last used', () => {
    const nowSpy = vi.spyOn(Date, 'now')
      .mockReturnValueOnce(100)
      .mockReturnValueOnce(200)
    const { setActiveLedger, forgetLedgerUsage } = useAppStore.getState()

    setActiveLedger('ledger-1')
    setActiveLedger('ledger-2')

    expect(useAppStore.getState().ledgerLastUsedAt).toEqual({
      'ledger-1': 100,
      'ledger-2': 200,
    })

    forgetLedgerUsage('ledger-1')

    expect(useAppStore.getState().ledgerLastUsedAt).toEqual({ 'ledger-2': 200 })
    nowSpy.mockRestore()
  })

  it('defaults transaction grouping to unchecked', () => {
    expect(normalizeTransactionViewState()).toMatchObject({
      transactionGroupMode: 'none',
    })
  })

  it('maps saved weekly grouping to monthly now that weekly grouping is gone', () => {
    expect(normalizeTransactionViewState({ transactionGroupMode: 'week' })).toMatchObject({
      transactionGroupMode: 'month',
    })
    expect(normalizeTransactionViewState({ showWeekHeaders: true })).toMatchObject({
      transactionGroupMode: 'month',
    })
    expect(normalizeTransactionViewState({ showWeekHeaders: false })).toMatchObject({
      transactionGroupMode: 'none',
    })
    expect(normalizeTransactionViewState({ showWeekHeaders: true })).not.toHaveProperty('showWeekHeaders')
  })

  it('keeps a saved monthly grouping', () => {
    expect(normalizeTransactionViewState({ transactionGroupMode: 'month', showWeekHeaders: false })).toMatchObject({
      transactionGroupMode: 'month',
    })
  })

  it('stores transaction filters independently per view scope', () => {
    const { updateTransactionView } = useAppStore.getState()

    updateTransactionView('ledger-1:acc-1', {
      selectedDateRange: 'allDates',
      uncategorizedOnly: true,
      columnSizing: { payee: 240 },
    })
    updateTransactionView('ledger-1:all', {
      selectedDateRange: 'thisYear',
    })

    const state = useAppStore.getState()

    expect(state.transactionViews['ledger-1:acc-1']).toMatchObject({
      ...DEFAULT_TRANSACTION_VIEW_STATE,
      selectedDateRange: 'allDates',
      uncategorizedOnly: true,
      columnSizing: { payee: 240 },
    })
    expect(state.transactionViews['ledger-1:all']).toMatchObject({
      ...DEFAULT_TRANSACTION_VIEW_STATE,
      selectedDateRange: 'thisYear',
      transactionGroupMode: 'none',
    })
  })

  it('falls back to all dates when a saved view is missing a date-range preference', () => {
    expect(
      normalizeTransactionViewState({
        globalSearch: 'rent',
      }),
    ).toMatchObject({
      ...DEFAULT_TRANSACTION_VIEW_STATE,
      selectedDateRange: 'allDates',
      globalSearch: 'rent',
    })
  })
})
