import { describe, expect, it } from 'vitest'
import { createMockNativeApi } from '@/native/mock'
import type { NativeApi } from '@/native'
import type {
  Account,
  AccountDeletionInfo,
  CategoryGroup,
  Ledger,
  MonthSummary,
  PaginatedTransactions,
  RecurrencePreview,
  RecurringMaterializationResult,
  RecurringRule,
  RecurringRuleSaveResult,
  ReconciliationResult,
  ReconciliationSummary,
} from '@/types'

describe('mock NativeApi', () => {
  it('reports the total cleared balance and locks only the ready rows on reconcile', async () => {
    const api = createMockNativeApi('success')
    const args = { ledgerId: 'codex-ledger-1', accountId: 'codex-account-checking' }

    // Checking has two previously reconciled rows plus seven cleared, unreconciled rows.
    const before = await api.invoke<ReconciliationSummary>('transaction_reconciliation_summary', args)
    expect(before).toEqual({
      cleared_balance_minor: 275461,
      ready_to_lock_minor: -160539,
      ready_to_lock_count: 7,
    })

    await expect(api.invoke<ReconciliationResult>('transaction_reconcile_cleared', args))
      .resolves.toEqual({ locked_count: 7 })
    await expect(api.invoke<ReconciliationSummary>('transaction_reconciliation_summary', args))
      .resolves.toEqual({ cleared_balance_minor: 275461, ready_to_lock_minor: 0, ready_to_lock_count: 0 })
  })

  it('keeps YNAB setup status stateful and isolated per mock instance', async () => {
    const api = createMockNativeApi('empty')
    await expect(api.invoke<Ledger[]>('ledger_list')).resolves.toEqual([])

    const created = await api.invoke<Ledger>('ledger_create', {
      input: { name: 'YNAB budget' },
      setupMethod: 'ynab',
    })

    expect(created.setup_status).toBe('ynab_import_pending')
    await expect(api.invoke<Ledger[]>('ledger_list')).resolves.toEqual([
      expect.objectContaining({ id: created.id, setup_status: 'ynab_import_pending' }),
    ])
    await expect(api.invoke<Ledger>('ledger_get', { id: created.id })).resolves.toMatchObject({
      id: created.id,
      setup_status: 'ynab_import_pending',
    })
    await api.invoke('import_ynab_execute', { input: { ledger_id: created.id } })
    await expect(api.invoke<Ledger>('ledger_get', { id: created.id })).resolves.toMatchObject({
      id: created.id,
      setup_status: 'ready',
    })
    await expect(api.invoke<Ledger[]>('ledger_list')).resolves.toEqual([
      expect.objectContaining({ id: created.id, setup_status: 'ready' }),
    ])

    await api.invoke('ledger_delete', { id: created.id })
    await expect(api.invoke<Ledger[]>('ledger_list')).resolves.toEqual([])
    await expect(api.invoke<Ledger>('ledger_get', { id: created.id }))
      .rejects
      .toThrow(`Ledger not found: ${created.id}`)

    const freshApi = createMockNativeApi('empty')
    await expect(freshApi.invoke<Ledger[]>('ledger_list')).resolves.toEqual([])
  })

  it('implements the same NativeApi contract shape used by the Tauri adapter', async () => {
    const api: NativeApi = createMockNativeApi()

    expect(api.mode).toBe('codex-browser')
    expect(api.isTestMode).toBe(true)
    expect(typeof api.invoke).toBe('function')
    expect(typeof api.listen).toBe('function')
    expect(typeof api.openExternalUrl).toBe('function')
    expect(typeof api.pickFile).toBe('function')

    const ledgers = await api.invoke<Ledger[]>('ledger_list')
    const transactions = await api.invoke<PaginatedTransactions>('transaction_list', {
      ledgerId: ledgers[0]?.id,
    })

    expect(ledgers[0]).toMatchObject({ name: 'Codex Sample Budget', demo: true })
    expect(transactions.transactions.length).toBeGreaterThan(0)
  })

  it('keeps empty fixture ledgers isolated from sample data', async () => {
    const api = createMockNativeApi()
    const ledgers = await api.invoke<Ledger[]>('ledger_list')
    const sampleLedger = ledgers.find((ledger) => ledger.demo)
    const emptyLedger = ledgers.find((ledger) => !ledger.demo)

    expect(ledgers.length).toBeGreaterThan(1)
    expect(sampleLedger).toBeDefined()
    expect(emptyLedger).toBeDefined()

    const sampleAccounts = await api.invoke<Account[]>('account_list', {
      ledgerId: sampleLedger?.id,
    })
    const emptyAccounts = await api.invoke<Account[]>('account_list', {
      ledgerId: emptyLedger?.id,
    })
    const emptyTransactions = await api.invoke<PaginatedTransactions>('transaction_list', {
      ledgerId: emptyLedger?.id,
    })
    const emptyCategories = await api.invoke<CategoryGroup[]>('category_group_list', {
      ledgerId: emptyLedger?.id,
    })
    const emptyBudgetRange = await api.invoke<MonthSummary[]>('budget_get_month_range', {
      ledgerId: emptyLedger?.id,
      input: {
        start_year: 2026,
        start_month: 5,
        end_year: 2026,
        end_month: 7,
      },
    })

    expect(sampleAccounts.map((account) => account.account_type)).toEqual(
      expect.arrayContaining(['cash', 'credit', 'loan', 'tracking']),
    )
    expect(emptyAccounts).toEqual([])
    expect(emptyTransactions.transactions).toEqual([])
    expect(emptyCategories).toEqual([])
    expect(emptyBudgetRange).toHaveLength(3)
    expect(emptyBudgetRange.every((month) => month.groups.length === 0)).toBe(true)
  })

  it('includes the zero-amount starting balance in a new account deletion preview', async () => {
    const api = createMockNativeApi()
    const created = await api.invoke<Account>('account_create', {
      ledgerId: 'codex-ledger-1',
      input: {
        name: 'Fresh cash',
        account_type: 'cash',
      },
    })

    await expect(api.invoke<AccountDeletionInfo>('account_deletion_info', { id: created.id }))
      .resolves
      .toEqual({
        transaction_count: 1,
        paired_transaction_count: 0,
        recurring_rule_count: 0,
      })
    await expect(api.invoke<PaginatedTransactions>('transaction_list', {
      ledgerId: 'codex-ledger-1',
      accountId: created.id,
    })).resolves.toMatchObject({
      transactions: [expect.objectContaining({
        payee: 'Starting Balance',
        amount_minor: 0,
        running_balance_minor: 0,
    })],
    })
  })

  it('lists a new travel account starting balance only in its ledger', async () => {
    const api = createMockNativeApi()
    const created = await api.invoke<Account>('account_create', {
      ledgerId: 'codex-ledger-travel',
      input: {
        name: 'Trip cash',
        account_type: 'cash',
        opening_balance_minor: 27500,
      },
    })

    const travelTransactions = await api.invoke<PaginatedTransactions>('transaction_list', {
      ledgerId: 'codex-ledger-travel',
    })
    const sampleTransactions = await api.invoke<PaginatedTransactions>('transaction_list', {
      ledgerId: 'codex-ledger-1',
    })

    expect(travelTransactions.transactions).toEqual([
      expect.objectContaining({
        id: `${created.id}-starting-balance`,
        ledger_id: 'codex-ledger-travel',
        account_id: created.id,
        payee: 'Starting Balance',
        amount_minor: 27500,
      }),
    ])
    expect(sampleTransactions.transactions).not.toContainEqual(expect.objectContaining({
      id: `${created.id}-starting-balance`,
    }))
  })

  it('keeps account mutations stateful and isolated per mock instance', async () => {
    const api = createMockNativeApi()

    const renamed = await api.invoke<Account>('account_update', {
      id: 'codex-account-wallet',
      input: { name: 'Daily cash' },
    })
    expect(renamed).toMatchObject({ id: 'codex-account-wallet', name: 'Daily cash' })
    await expect(api.invoke<Account>('account_get', { id: 'codex-account-wallet' }))
      .resolves
      .toMatchObject({ name: 'Daily cash' })

    const closed = await api.invoke<Account>('account_close', { id: 'codex-account-wallet' })
    expect(closed.closed_at).toBe('2026-06-18T00:00:00Z')
    await expect(api.invoke<Account>('account_reopen', { id: 'codex-account-wallet' }))
      .resolves
      .toMatchObject({ closed_at: null })

    const created = await api.invoke<Account>('account_create', {
      ledgerId: 'codex-ledger-travel',
      input: {
        name: 'Trip cash',
        account_type: 'cash',
        opening_balance_minor: 27500,
      },
    })
    await expect(api.invoke<Account[]>('account_list', { ledgerId: 'codex-ledger-travel' }))
      .resolves
      .toEqual([expect.objectContaining({ id: created.id, current_balance_minor: 27500 })])

    const freshApi = createMockNativeApi()
    await expect(freshApi.invoke<Account>('account_get', { id: 'codex-account-wallet' }))
      .resolves
      .toMatchObject({ name: 'Wallet', closed_at: null })
  })

  it('deletes an account with direct rows, transfer pairs, and active or stopped recurring rules', async () => {
    const api = createMockNativeApi()
    const stoppedRule = await api.invoke<RecurringRuleSaveResult>('recurring_transaction_create', {
      ledgerId: 'codex-ledger-1',
      input: {
        rule_kind: 'regular',
        source_account_id: 'codex-account-checking',
        category_id: 'codex-cat-rent',
        payee: 'Archived checking rule',
        memo: null,
        amount_minor: -100,
        start_date: '2026-07-01',
        interval_count: 1,
        interval_unit: 'month',
      },
    })
    const stopped = await api.invoke<RecurringRule>('recurring_transaction_stop', {
      ledgerId: 'codex-ledger-1',
      id: stoppedRule.recurring_transaction.id,
      expectedRevision: stoppedRule.recurring_transaction.revision,
    })

    const info = await api.invoke<AccountDeletionInfo>('account_deletion_info', { id: 'codex-account-checking' })
    expect(info).toEqual({
      transaction_count: 9,
      paired_transaction_count: 1,
      recurring_rule_count: 4,
    })

    await api.invoke('account_delete', { id: 'codex-account-checking' })

    const accounts = await api.invoke<Account[]>('account_list', { ledgerId: 'codex-ledger-1' })
    const transactions = await api.invoke<PaginatedTransactions>('transaction_list', {
      ledgerId: 'codex-ledger-1',
    })
    const rules = await api.invoke<RecurringRule[]>('recurring_transaction_list', {
      ledgerId: 'codex-ledger-1',
    })

    expect(accounts.map((account) => account.id)).not.toContain('codex-account-checking')
    expect(accounts).toContainEqual(expect.objectContaining({
      id: 'codex-account-savings',
      current_balance_minor: 1200000,
      current_balance: 12000,
    }))
    expect(transactions.transactions).toHaveLength(12)
    expect(transactions.transactions.some((transaction) => (
      transaction.account_id === 'codex-account-checking'
      || transaction.transfer_account_id === 'codex-account-checking'
      || transaction.transfer_pair_id === 'codex-transfer-savings'
    ))).toBe(false)
    expect(rules).toEqual([expect.objectContaining({ id: 'codex-recurring-closed-storage' })])

    await expect(api.invoke<Account>('account_get', { id: 'codex-account-checking' }))
      .rejects
      .toThrow('Account not found')
    await expect(api.invoke('account_deletion_info', { id: 'codex-account-checking' }))
      .rejects
      .toThrow('Account not found')
    await expect(api.invoke('recurring_transaction_update', {
      ledgerId: 'codex-ledger-1',
      id: stopped.id,
      input: {
        source_account_id: stopped.source_account_id,
        destination_account_id: stopped.destination_account_id,
        category_id: stopped.category_id,
        payee: stopped.payee,
        memo: stopped.memo,
        amount_minor: stopped.amount_minor,
        start_date: stopped.start_date,
        interval_count: stopped.interval_count,
        interval_unit: stopped.interval_unit,
        expected_revision: stopped.revision,
      },
    })).rejects.toThrow('Recurring transaction was not found')
  })

  it('provides isolated, mutable recurring transaction fixtures', async () => {
    const api = createMockNativeApi()
    const events: unknown[] = []
    await api.listen('recurring_transactions_changed', (event) => events.push(event.payload))

    const initial = await api.invoke<RecurringRule[]>('recurring_transaction_list', {
      ledgerId: 'codex-ledger-1',
    })
    const checkingRules = await api.invoke<RecurringRule[]>('recurring_transaction_list', {
      ledgerId: 'codex-ledger-1',
      accountId: 'codex-account-checking',
    })
    const preview = await api.invoke<RecurrencePreview>('recurring_transaction_preview', {
      input: { start_date: '2026-01-31', interval_count: 1, interval_unit: 'month', count: 3 },
    })

    expect(initial).toHaveLength(4)
    expect(initial.map((rule) => rule.rule_kind)).toEqual(expect.arrayContaining(['regular', 'transfer']))
    expect(checkingRules).toHaveLength(3)
    expect(preview.dates).toEqual(['2026-01-31', '2026-02-28', '2026-03-31'])

    const created = await api.invoke<RecurringRuleSaveResult>('recurring_transaction_create', {
      ledgerId: 'codex-ledger-1',
      input: {
        rule_kind: 'regular',
        source_account_id: 'codex-account-wallet',
        category_id: 'codex-cat-groceries',
        payee: 'Farm box',
        memo: 'Local produce',
        amount_minor: -2500,
        start_date: '2026-06-18',
        interval_count: 2,
        interval_unit: 'week',
      },
    })

    expect(created.recurring_transaction.next_date).toBe('2026-07-02')
    expect(created.materialization).toMatchObject({
      generated_occurrence_count: 1,
      created_transaction_count: 1,
    })
    expect(events).toHaveLength(1)

    const afterCreateTransactions = await api.invoke<PaginatedTransactions>('transaction_list', {
      ledgerId: 'codex-ledger-1',
      accountId: 'codex-account-wallet',
    })
    expect(afterCreateTransactions.transactions.some(
      (transaction) => transaction.recurring_occurrence_id !== null,
    )).toBe(true)

    await expect(api.invoke('recurring_transaction_update', {
      ledgerId: 'codex-ledger-1',
      id: created.recurring_transaction.id,
      input: {
        ...created.recurring_transaction,
        expected_revision: 0,
      },
    })).rejects.toThrow('updated elsewhere')

    const updated = await api.invoke<RecurringRuleSaveResult>('recurring_transaction_update', {
      ledgerId: 'codex-ledger-1',
      id: created.recurring_transaction.id,
      input: {
        source_account_id: 'codex-account-wallet',
        category_id: 'codex-cat-groceries',
        payee: 'Farm box delivery',
        memo: 'Local produce',
        amount_minor: -3000,
        start_date: created.recurring_transaction.next_date,
        interval_count: 2,
        interval_unit: 'week',
        expected_revision: created.recurring_transaction.revision,
      },
    })
    expect(updated.recurring_transaction).toMatchObject({ payee: 'Farm box delivery', revision: 3 })

    const due = await api.invoke<RecurringMaterializationResult>('recurring_transaction_materialize_due', {
      ledgerId: 'codex-ledger-1',
    })
    expect(due).toMatchObject({ generated_occurrence_count: 0, created_transaction_count: 0 })

    const entered = await api.invoke<RecurringMaterializationResult>('recurring_transaction_enter_next', {
      ledgerId: 'codex-ledger-1',
      id: created.recurring_transaction.id,
    })
    expect(entered).toMatchObject({ generated_occurrence_count: 1, created_transaction_count: 1 })

    const afterEnter = await api.invoke<RecurringRule[]>('recurring_transaction_list', {
      ledgerId: 'codex-ledger-1',
      accountId: 'codex-account-wallet',
    })
    expect(afterEnter[0]).toMatchObject({ next_date: '2026-07-16', revision: 4 })

    const stopped = await api.invoke<RecurringRule>('recurring_transaction_stop', {
      ledgerId: 'codex-ledger-1',
      id: created.recurring_transaction.id,
      expectedRevision: afterEnter[0]?.revision,
    })
    expect(stopped.stopped_at).toBe('2026-06-18T00:00:00Z')
    expect(events).toHaveLength(5)

    const freshApi = createMockNativeApi()
    const freshRules = await freshApi.invoke<RecurringRule[]>('recurring_transaction_list', {
      ledgerId: 'codex-ledger-1',
    })
    expect(freshRules).toHaveLength(4)
  })

  it('caps recurring catch-up and reports when more occurrences remain', async () => {
    const api = createMockNativeApi()
    const created = await api.invoke<RecurringRuleSaveResult>('recurring_transaction_create', {
      ledgerId: 'codex-ledger-1',
      input: {
        rule_kind: 'regular',
        source_account_id: 'codex-account-wallet',
        category_id: 'codex-cat-groceries',
        payee: 'Daily archive',
        memo: null,
        amount_minor: -100,
        start_date: '2025-01-01',
        interval_count: 1,
        interval_unit: 'day',
      },
    })

    expect(created.materialization).toMatchObject({
      generated_occurrence_count: 100,
      created_transaction_count: 100,
      has_more_due: true,
    })
    expect(created.recurring_transaction.next_date).toBe('2025-04-11')
  })
})
