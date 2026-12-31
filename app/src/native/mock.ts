import type { NativeApi } from './types'
import { isStartingBalance } from '@/lib/transferUtils'
import {
  fixtureAccounts,
  fixtureAppInfo,
  fixtureBackups,
  fixtureCategoryGroups,
  fixtureCurrencies,
  fixtureLedger,
  fixtureLedgers,
  fixtureLedgerStats,
  fixtureLicenseText,
  fixtureMonthSummary,
  fixtureRecurringTransactions,
  fixtureStoragePaths,
  fixtureTransactions,
  fixtureUpdateStatus,
} from './fixtures'
import type {
  Account,
  AccountDeletionInfo,
  CreateAccountInput,
  CreateRecurringRuleInput,
  MonthSummary,
  PaginatedTransactions,
  RecurrenceIntervalUnit,
  RecurrencePreviewInput,
  RecurringMaterializationResult,
  RecurringRule,
  ReconciliationSummary,
  Transaction,
  UpdateRecurringRuleInput,
  Ledger,
  LoanInterestDetails,
  LoanInterestSettings,
  LoanInterestRate,
  LoanInterestPosting,
  LoanInterestProjection,
  LoanInterestConfigurationPreview,
  LoanInterestCalculationBreakdown,
  LoanInterestSegment,
  CreateLoanInterestSettingsInput,
  UpdateLoanInterestSettingsInput,
  AddLoanInterestRateInput,
  CreateLoanStatementAdjustmentInput,
  LoanInterestRateChangePreview,
  LoanInterestRefreshResult,
  LoanInterestMaterializationResult,
} from '@/types'

type MockScenario = 'success' | 'empty' | 'slow'

let mockMcp = { enabled: false, token: 'dev-mock-token' }
let mockBackups = clone(fixtureBackups)

function mockMcpStatus() {
  return {
    enabled: mockMcp.enabled,
    state: mockMcp.enabled ? 'running' : 'off',
    port: 37543,
    endpoint_url: 'http://127.0.0.1:37543/mcp',
    error: null,
    last_request_at: null,
  }
}

const mockToday = '2026-06-18'
const mockNow = '2026-06-18T00:00:00Z'
const mockRecurringMaterializationLimit = 100

interface MockState {
  accounts: Account[]
  ledgers: Ledger[]
  recurringRules: RecurringRule[]
  transactions: Transaction[]
  nextRecurringRuleNumber: number
  nextGeneratedTransactionNumber: number
  loanInterestSettings: LoanInterestSettings[]
  loanInterestRates: LoanInterestRate[]
  loanInterestPostings: LoanInterestPosting[]
  nextLoanInterestNumber: number
}

type MockEmitter = (event: string, payload: unknown) => void

export interface MockNativeSeed {
  accounts?: Account[]
  transactions?: Transaction[]
  loanInterestSettings?: LoanInterestSettings[]
  loanInterestRates?: LoanInterestRate[]
  loanInterestPostings?: LoanInterestPosting[]
}

function selectedScenario(override?: MockScenario): MockScenario {
  if (override) return override

  const value = import.meta.env.VITE_FIREBUDGET_MOCK_SCENARIO
  if (value === 'empty' || value === 'slow') return value
  return 'success'
}

function clone<T>(value: T): T {
  return structuredClone(value)
}

function emptyMaterialization(): RecurringMaterializationResult {
  return {
    generated_occurrence_count: 0,
    created_transaction_count: 0,
    blocked_rules: [],
    failed_rules: [],
    has_more_due: false,
  }
}

function parseDate(value: string): Date {
  const [year, month, day] = value.split('-').map(Number)
  return new Date(Date.UTC(year, month - 1, day))
}

function formatDate(date: Date): string {
  return date.toISOString().slice(0, 10)
}

function localCalendarDate(): string {
  const today = new Date()
  return `${String(today.getFullYear()).padStart(4, '0')}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`
}

/**
 * Loan-interest lifecycle commands use the user's local calendar date when
 * no as-of date is supplied. Keep this separate from mockToday: recurring
 * transaction fixtures intentionally remain deterministic at their existing
 * fixture date, while loan-interest UI defaults should match the Rust app.
 */
function loanInterestAsOf(value?: unknown): string {
  if (value === undefined || value === null || value === '') return localCalendarDate()
  if (typeof value !== 'string') throw new Error('Invalid date')
  const parsed = parseDate(value)
  if (Number.isNaN(parsed.getTime()) || formatDate(parsed) !== value) {
    throw new Error(`Invalid date: ${value}`)
  }
  return value
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate()
}

function periodStart(year: number, month: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-01`
}

function periodEnd(year: number, month: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(daysInMonth(year, month)).padStart(2, '0')}`
}

function monthAfter(year: number, month: number): { year: number; month: number } {
  return month === 12 ? { year: year + 1, month: 1 } : { year, month: month + 1 }
}

function monthBefore(year: number, month: number): { year: number; month: number } {
  return month === 1 ? { year: year - 1, month: 12 } : { year, month: month - 1 }
}

function monthParts(value: string): { year: number; month: number } {
  const [year, month] = value.split('-').map(Number)
  return { year, month }
}

function compareMonths(left: { year: number; month: number }, right: { year: number; month: number }): number {
  return left.year - right.year || left.month - right.month
}

function roundHalfAwayFromZero(numerator: bigint, denominator: bigint): bigint {
  const quotient = numerator / denominator
  const remainder = numerator % denominator
  return remainder * 2n >= denominator
    ? quotient + (numerator >= 0n ? 1n : -1n)
    : quotient
}

function safeMinor(value: bigint): number {
  const number = Number(value)
  if (!Number.isSafeInteger(number)) throw new Error('Loan interest result exceeds safe integer range.')
  return number
}

function inclusiveDays(start: string, end: string): number {
  return Math.round((parseDate(end).getTime() - parseDate(start).getTime()) / 86_400_000) + 1
}

function loanInterestDetails(state: MockState, accountId: string): LoanInterestDetails {
  return {
    settings: state.loanInterestSettings.find((item) => item.account_id === accountId) ?? null,
    rates: state.loanInterestRates
      .filter((item) => item.account_id === accountId)
      .sort((left, right) => left.effective_date.localeCompare(right.effective_date)),
    postings: state.loanInterestPostings
      .filter((item) => item.account_id === accountId)
      .sort((left, right) => left.year - right.year || left.month - right.month),
  }
}

function isMonthEnd(date: Date): boolean {
  return date.getUTCDate() === daysInMonth(date.getUTCFullYear(), date.getUTCMonth() + 1)
}

function advanceDate(dateString: string, intervalCount: number, unit: RecurrenceIntervalUnit, anchorIsMonthEnd = false): string {
  const date = parseDate(dateString)
  const count = Math.max(1, intervalCount)

  if (unit === 'day') date.setUTCDate(date.getUTCDate() + count)
  else if (unit === 'week') date.setUTCDate(date.getUTCDate() + (count * 7))
  else {
    const originalDay = date.getUTCDate()
    const targetYear = date.getUTCFullYear() + (unit === 'year' ? count : 0)
    const targetMonth = date.getUTCMonth() + (unit === 'month' ? count : 0)
    const normalizedYear = targetYear + Math.floor(targetMonth / 12)
    const normalizedMonth = ((targetMonth % 12) + 12) % 12
    const day = anchorIsMonthEnd
      ? daysInMonth(normalizedYear, normalizedMonth + 1)
      : Math.min(originalDay, daysInMonth(normalizedYear, normalizedMonth + 1))

    date.setUTCFullYear(normalizedYear, normalizedMonth, day)
  }

  return formatDate(date)
}

// Mirrors validate_end_date in src-tauri/src/domain/recurring.rs.
function validEndDate(endDate: string | null | undefined, firstDate: string): string | null {
  const trimmed = endDate?.trim()
  if (!trimmed) return null
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed) || Number.isNaN(Date.parse(`${trimmed}T00:00:00Z`))) {
    throw new Error(`Invalid date: '${trimmed}'`)
  }
  if (trimmed < firstDate) throw new Error('End date must be on or after the first recurring date')
  return trimmed
}

// The end date is inclusive; past it a rule generates nothing.
function isWithinEnd(rule: RecurringRule, date = rule.next_date): boolean {
  return !rule.end_date || date <= rule.end_date
}

function isDueByToday(rule: RecurringRule): boolean {
  return rule.next_date <= mockToday && isWithinEnd(rule)
}

function previewDates(input: RecurrencePreviewInput): string[] {
  const count = Math.min(Math.max(input.count ?? 3, 1), 12)
  const start = parseDate(input.start_date)
  const dates = [input.start_date]
  const anchorIsMonthEnd = isMonthEnd(start)

  while (dates.length < count) {
    dates.push(advanceDate(dates[dates.length - 1], input.interval_count, input.interval_unit, anchorIsMonthEnd))
  }

  return input.end_date ? dates.filter((date) => date <= input.end_date!) : dates
}

function accountDetails(accountId: string, state?: MockState) {
  const account = (state?.accounts ?? fixtureAccounts).find((candidate) => candidate.id === accountId)
  return {
    name: account?.name ?? null,
    isClosed: Boolean(account?.closed_at),
  }
}

function categoryDisplay(categoryId: string | null): string | null {
  if (!categoryId) return null
  return fixtureCategoryGroups
    .flatMap((group) => group.categories ?? [])
    .find((category) => category.id === categoryId)?.name ?? null
}

function buildRecurringRule(
  id: string,
  ledgerId: string,
  input: CreateRecurringRuleInput,
  revision: number,
  state: MockState,
): RecurringRule {
  const start = parseDate(input.start_date)
  const source = accountDetails(input.source_account_id, state)
  const destination = input.destination_account_id ? accountDetails(input.destination_account_id, state) : null

  return {
    id,
    ledger_id: ledgerId,
    rule_kind: input.rule_kind,
    source_account_id: input.source_account_id,
    destination_account_id: input.destination_account_id ?? null,
    category_id: input.category_id ?? null,
    payee: input.payee,
    memo: input.memo ?? null,
    amount_minor: input.amount_minor,
    start_date: input.start_date,
    next_date: input.start_date,
    interval_count: Math.max(1, input.interval_count),
    interval_unit: input.interval_unit,
    anchor_day: start.getUTCDate(),
    anchor_is_month_end: isMonthEnd(start),
    end_date: validEndDate(input.end_date, input.start_date),
    stopped_at: null,
    revision,
    source_account_name: source.name,
    destination_account_name: destination?.name ?? null,
    category_display: categoryDisplay(input.category_id ?? null),
    source_account_is_closed: source.isClosed,
    destination_account_is_closed: destination?.isClosed ?? null,
    created_at: mockNow,
    updated_at: mockNow,
  }
}

function applyRecurringUpdate(rule: RecurringRule, input: UpdateRecurringRuleInput, state: MockState): RecurringRule {
  const updated = buildRecurringRule(rule.id, rule.ledger_id, {
    rule_kind: rule.rule_kind,
    source_account_id: input.source_account_id,
    destination_account_id: input.destination_account_id,
    category_id: input.category_id,
    payee: input.payee,
    memo: input.memo,
    amount_minor: input.amount_minor,
    start_date: input.start_date,
    interval_count: input.interval_count,
    interval_unit: input.interval_unit,
    end_date: input.end_date,
  }, rule.revision + 1, state)

  return {
    ...updated,
    created_at: rule.created_at,
  }
}

function closedAccountIds(rule: RecurringRule, state: MockState): string[] {
  const accountIds = [rule.source_account_id, rule.destination_account_id].filter((id): id is string => Boolean(id))
  return accountIds.filter((id) => accountDetails(id, state).isClosed)
}

function appendGeneratedTransactions(
  state: MockState,
  rule: RecurringRule,
  scheduledDate: string,
) {
  const occurrenceNumber = state.nextGeneratedTransactionNumber++
  const occurrenceId = `mock-recurring-occurrence-${occurrenceNumber}`
  const source = accountDetails(rule.source_account_id, state)
  const destination = rule.destination_account_id
    ? accountDetails(rule.destination_account_id, state)
    : null
  const base: Transaction = {
    id: `mock-recurring-generated-${occurrenceNumber}`,
    ledger_id: rule.ledger_id,
    account_id: rule.source_account_id,
    category_id: rule.rule_kind === 'regular' ? rule.category_id : null,
    category_has_value: rule.rule_kind === 'regular' && Boolean(rule.category_id),
    payee: rule.rule_kind === 'transfer'
      ? `Transfer: ${destination?.name ?? 'Account'}`
      : rule.payee,
    memo: rule.memo,
    amount_minor: rule.rule_kind === 'transfer'
      ? -Math.abs(rule.amount_minor)
      : rule.amount_minor,
    amount: (rule.rule_kind === 'transfer' ? -Math.abs(rule.amount_minor) : rule.amount_minor) / 100,
    date: scheduledDate,
    transfer_pair_id: null,
    transfer_account_id: null,
    transfer_type: null,
    budget_impact: rule.rule_kind === 'regular',
    running_balance_minor: 0,
    import_id: null,
    recurring_occurrence_id: occurrenceId,
    cleared_at: null,
    reconciled_at: null,
    account_name: source.name ?? '',
    category_display: rule.rule_kind === 'regular'
      ? rule.category_display ?? 'Uncategorized'
      : 'Transfer',
    display_payee: rule.rule_kind === 'transfer'
      ? `Transfer to ${destination?.name ?? 'account'}`
      : rule.payee,
    is_transfer: rule.rule_kind === 'transfer',
    account_is_closed: source.isClosed,
    transfer_account_name: destination?.name ?? '',
    transfer_account_is_closed: destination?.isClosed ?? false,
    created_at: mockNow,
    updated_at: mockNow,
  }

  if (rule.rule_kind === 'regular' || !rule.destination_account_id) {
    state.transactions.unshift(base)
    return
  }

  const pairId = `mock-recurring-transfer-${occurrenceNumber}`
  const outflow = {
    ...base,
    transfer_pair_id: pairId,
    transfer_account_id: rule.destination_account_id,
    transfer_type: 'regular_transfer',
    budget_impact: false,
  }
  const inflow: Transaction = {
    ...base,
    id: `${base.id}-inflow`,
    account_id: rule.destination_account_id,
    payee: `Transfer: ${source.name ?? 'Account'}`,
    amount_minor: Math.abs(rule.amount_minor),
    amount: Math.abs(rule.amount_minor) / 100,
    transfer_pair_id: pairId,
    transfer_account_id: rule.source_account_id,
    transfer_type: 'regular_transfer',
    budget_impact: false,
    account_name: destination?.name ?? '',
    display_payee: `Transfer from ${source.name ?? 'account'}`,
    transfer_account_name: source.name ?? '',
    account_is_closed: destination?.isClosed ?? false,
    transfer_account_is_closed: source.isClosed,
  }
  state.transactions.unshift(outflow, inflow)
}

function materializeRule(rule: RecurringRule, state: MockState): RecurringMaterializationResult {
  const result = emptyMaterialization()
  const closedIds = closedAccountIds(rule, state)

  if (closedIds.length > 0) {
    result.blocked_rules.push({ recurring_transaction_id: rule.id, account_ids: closedIds })
    return result
  }

  const scheduledDate = rule.next_date
  appendGeneratedTransactions(state, rule, scheduledDate)
  rule.next_date = advanceDate(scheduledDate, rule.interval_count, rule.interval_unit, rule.anchor_is_month_end)
  rule.revision += 1
  rule.updated_at = mockNow
  result.generated_occurrence_count = 1
  result.created_transaction_count = rule.rule_kind === 'transfer' ? 2 : 1
  return result
}

function mergeMaterialization(target: RecurringMaterializationResult, source: RecurringMaterializationResult) {
  target.generated_occurrence_count += source.generated_occurrence_count
  target.created_transaction_count += source.created_transaction_count
  target.blocked_rules.push(...source.blocked_rules)
  target.failed_rules.push(...source.failed_rules)
  target.has_more_due ||= source.has_more_due
}

function delayIfNeeded(scenario: MockScenario): Promise<void> {
  return scenario === 'slow'
    ? new Promise((resolve) => window.setTimeout(resolve, 450))
    : Promise.resolve()
}

function emptyMonth(year: number, month: number) {
  return {
    ...fixtureMonthSummary,
    year,
    month,
    income_minor: 0,
    budgeted_minor: 0,
    activity_minor: 0,
    available_to_budget_minor: 0,
    total_outflows_minor: 0,
    total_balance_minor: 0,
    groups: [],
  }
}

function isSampleLedgerId(ledgerId: unknown): boolean {
  return ledgerId === fixtureLedger.id
}

function ledgerById(id: unknown, state: MockState) {
  const ledger = state.ledgers.find((item) => item.id === id)
  if (!ledger) throw new Error(`Ledger not found: ${String(id)}`)
  return ledger
}

function accountsForLedger(ledgerId: unknown, state?: MockState) {
  const accounts = state?.accounts ?? fixtureAccounts
  return accounts.filter((account) => account.ledger_id === ledgerId)
}

function accountById(id: unknown, state: MockState): Account {
  const account = state.accounts.find((candidate) => candidate.id === id)
  if (!account) throw new Error(`Account not found: ${String(id)}`)
  return account
}

function loanRateForDate(rates: LoanInterestRate[], date: string): LoanInterestRate | null {
  const matching = rates
    .filter((rate) => rate.effective_date <= date)
    .sort((left, right) => left.effective_date.localeCompare(right.effective_date))
  return matching.length > 0 ? matching[matching.length - 1] : null
}

function loanOpeningBalance(
  accountId: string,
  year: number,
  month: number,
  state: MockState,
): number {
  const account = accountById(accountId, state)
  const start = periodStart(year, month)

  // Account.current_balance_minor is the latest ledger balance. Rewind all
  // rows on or after the requested month to obtain the balance immediately
  // before its first day. This strict boundary means a payment on day 1 (or
  // any other day in the month) affects the following month's opening only.
  // A Starting Balance dated on day 1 is the exception and stays included.
  const current = account.current_balance_minor ?? account.opening_balance_minor ?? 0
  return state.transactions
    .filter((transaction) => transaction.account_id === accountId && transaction.date >= start)
    .filter((transaction) => !(transaction.date === start && isStartingBalance(transaction)))
    .reduce((balance, transaction) => balance - transaction.amount_minor, current)
}

function calculateLoanProjection(
  accountId: string,
  year: number,
  month: number,
  state: MockState,
  options?: { openingMinor?: number; rates?: LoanInterestRate[] },
): LoanInterestProjection {
  const start = periodStart(year, month)
  const end = periodEnd(year, month)
  const opening = options?.openingMinor ?? loanOpeningBalance(accountId, year, month, state)
  const debtMagnitude = Math.max(0, -opening)
  const rates = (options?.rates ?? state.loanInterestRates)
    .filter((rate) => rate.account_id === accountId)
    .sort((left, right) => left.effective_date.localeCompare(right.effective_date))

  const segments: LoanInterestSegment[] = []
  let interestMinor = 0
  if (debtMagnitude > 0) {
    let segmentStart = start
    let segmentRate = loanRateForDate(rates, start)
    if (!segmentRate) throw new Error(`Loan interest rate coverage is missing for ${start} through ${end}.`)

    const changes = rates.filter((rate) => rate.effective_date > start && rate.effective_date <= end)
    let numerator = 0n
    for (const change of changes) {
      const previousEnd = formatDate(new Date(parseDate(change.effective_date).getTime() - 86_400_000))
      const days = inclusiveDays(segmentStart, previousEnd)
      segments.push({
        period_start: segmentStart,
        period_end: previousEnd,
        days,
        annual_rate_micropct: segmentRate.annual_rate_micropct,
      })
      numerator += BigInt(debtMagnitude) * BigInt(segmentRate.annual_rate_micropct) * BigInt(days)
      segmentStart = change.effective_date
      segmentRate = change
    }

    const finalDays = inclusiveDays(segmentStart, end)
    segments.push({
      period_start: segmentStart,
      period_end: end,
      days: finalDays,
      annual_rate_micropct: segmentRate.annual_rate_micropct,
    })
    numerator += BigInt(debtMagnitude) * BigInt(segmentRate.annual_rate_micropct) * BigInt(finalDays)
    // 365 days * 100,000,000 micropct per decimal percentage.
    interestMinor = safeMinor(roundHalfAwayFromZero(numerator, 36_500_000_000n))
  }

  const calculation: LoanInterestCalculationBreakdown = {
    year,
    month,
    period_start: start,
    period_end: end,
    opening_balance_minor: opening,
    debt_magnitude_minor: debtMagnitude,
    days_in_period: daysInMonth(year, month),
    interest_amount_minor: interestMinor,
    calculation_version: 1,
    segments,
  }

  return {
    account_id: accountId,
    year,
    month,
    opening_balance_minor: opening,
    interest_amount_minor: interestMinor,
    calculation,
  }
}

function isFirstOfMonth(value: string): boolean {
  if (!/^\d{4}-\d{2}-01$/.test(value)) return false
  const date = parseDate(value)
  return !Number.isNaN(date.getTime())
}

function previewLoanInterestConfiguration(
  ledgerId: string,
  input: CreateLoanInterestSettingsInput,
  state: MockState,
  asOf?: unknown,
): LoanInterestConfigurationPreview {
  const account = accountById(input.account_id, state)
  if (account.ledger_id !== ledgerId) throw new Error('Loan account does not belong to this ledger')
  if (account.account_type !== 'loan') throw new Error('Automated interest is only available for loan accounts')
  if (!isFirstOfMonth(input.accrual_start_date)) {
    throw new Error('Accrual start date must be the first day of a month')
  }
  if (!input.payee.trim()) throw new Error('Interest payee is required')
  if (!Number.isSafeInteger(input.initial_rate_micropct) || input.initial_rate_micropct < 0) {
    throw new Error('Interest rate cannot be negative')
  }

  const start = monthParts(input.accrual_start_date)
  const current = monthParts(loanInterestAsOf(asOf))
  if (compareMonths(start, current) > 0) {
    throw new Error('Accrual start date cannot be after the current month')
  }
  const rate: LoanInterestRate = {    account_id: input.account_id,
    effective_date: input.accrual_start_date,
    annual_rate_micropct: input.initial_rate_micropct,
    created_at: '',
    updated_at: '',
  }
  const projections: LoanInterestProjection[] = []
  let carry = 0
  let totalCompleted = 0
  for (const period of monthCursor(start, current)) {
    const opening = loanOpeningBalance(input.account_id, period.year, period.month, state) + carry
    const projection = calculateLoanProjection(input.account_id, period.year, period.month, state, {
      openingMinor: opening,
      rates: [rate],
    })
    projections.push(projection)
    if (compareMonths(period, current) < 0) {
      totalCompleted += projection.interest_amount_minor
      carry -= projection.interest_amount_minor
    }
  }
  const currentProjection = projections[projections.length - 1]
  if (!currentProjection) throw new Error('No loan-interest projection is available')
  const first = projections[0]
  return {
    account_id: input.account_id,
    ledger_id: ledgerId,
    method: 'monthly_opening_actual_365',
    accrual_start_date: input.accrual_start_date,
    annual_rate_micropct: input.initial_rate_micropct,
    projections,
    completed_month_count: Math.max(0, projections.length - 1),
    total_completed_interest_minor: totalCompleted,
    first_opening_balance_minor: first.opening_balance_minor,
    current_projection: currentProjection,
  }
}

function postingIsImmutable(posting: LoanInterestPosting, state: MockState): boolean {
  const txn = posting.transaction_id
    ? state.transactions.find((transaction) => transaction.id === posting.transaction_id)
    : undefined
  return Boolean(txn?.reconciled_at)
}

function monthCursor(start: { year: number; month: number }, end: { year: number; month: number }) {
  const cursor = { ...start }
  const months: Array<{ year: number; month: number }> = []
  while (compareMonths(cursor, end) <= 0) {
    months.push({ ...cursor })
    Object.assign(cursor, monthAfter(cursor.year, cursor.month))
  }
  return months
}

function dueLoanMonths(
  settings: LoanInterestSettings,
  asOf?: unknown,
): Array<{ year: number; month: number }> {
  const start = monthParts(settings.accrual_start_date)
  const today = monthParts(loanInterestAsOf(asOf))
  const previous = monthBefore(today.year, today.month)
  return monthCursor(start, previous)
}

function upsertLoanPosting(
  accountId: string,
  year: number,
  month: number,
  state: MockState,
): { posting: LoanInterestPosting; created: boolean; updated: boolean; skipped: boolean } {
  const existing = state.loanInterestPostings.find((item) => (
    item.account_id === accountId && item.year === year && item.month === month
  ))
  if (existing && postingIsImmutable(existing, state)) {
    return { posting: existing, created: false, updated: false, skipped: true }
  }

  const projection = calculateLoanProjection(accountId, year, month, state)
  const now = mockNow
  const posting: LoanInterestPosting = {
    id: existing?.id ?? `mock-loan-interest-posting-${state.nextLoanInterestNumber++}`,
    account_id: accountId,
    ledger_id: accountById(accountId, state).ledger_id,
    year,
    month,
    period_start: projection.calculation.period_start,
    period_end: projection.calculation.period_end,
    opening_balance_minor: projection.opening_balance_minor,
    interest_amount_minor: projection.interest_amount_minor,
    calculation_json: JSON.stringify(projection.calculation),
    calculation_version: projection.calculation.calculation_version,
    transaction_id: existing?.transaction_id ?? null,
    created_at: existing?.created_at ?? now,
    updated_at: now,
  }
  if (existing) Object.assign(existing, posting)
  else state.loanInterestPostings.push(posting)
  return { posting: existing ?? posting, created: !existing, updated: Boolean(existing), skipped: false }
}

function generatedLoanTransaction(
  posting: LoanInterestPosting,
  settings: LoanInterestSettings,
  state: MockState,
): Transaction {
  const account = accountById(posting.account_id, state)
  const amountMinor = -Math.abs(posting.interest_amount_minor)
  return {
    id: `mock-loan-interest-generated-${state.nextLoanInterestNumber++}`,
    ledger_id: posting.ledger_id,
    account_id: posting.account_id,
    category_id: 'mock-cat-interest-fees',
    category_has_value: true,
    payee: settings.payee,
    memo: `Automatically calculated interest for ${posting.year}-${String(posting.month).padStart(2, '0')}`,
    amount_minor: amountMinor,
    amount: amountMinor / 100,
    date: posting.period_end,
    transfer_pair_id: null,
    transfer_account_id: null,
    transfer_type: null,
    budget_impact: false,
    running_balance_minor: (account.current_balance_minor ?? 0) + amountMinor,
    import_id: null,
    recurring_occurrence_id: null,
    cleared_at: null,
    reconciled_at: null,
    account_name: account.name,
    category_display: 'Loan Interest & Fees',
    display_payee: settings.payee,
    is_transfer: false,
    account_is_closed: Boolean(account.closed_at),
    transfer_account_name: '',
    transfer_account_is_closed: false,
    created_at: mockNow,
    updated_at: mockNow,
    loan_interest_posting_id: posting.id,
  }
}

function materializeLoanPosting(
  posting: LoanInterestPosting,
  settings: LoanInterestSettings,
  state: MockState,
): { created: boolean; updated: boolean; skipped: boolean } {
  if (postingIsImmutable(posting, state)) return { created: false, updated: false, skipped: true }
  const existing = posting.transaction_id
    ? state.transactions.find((transaction) => transaction.id === posting.transaction_id)
    : undefined
  const amountMinor = -Math.abs(posting.interest_amount_minor)
  if (existing) {
    if (posting.interest_amount_minor === 0) {
      state.transactions = state.transactions.filter((transaction) => transaction.id !== existing.id)
      posting.transaction_id = null
      const account = accountById(posting.account_id, state)
      account.current_balance_minor = (account.current_balance_minor ?? 0) - existing.amount_minor
      account.current_balance = account.current_balance_minor / 100
      return { created: false, updated: true, skipped: false }
    }
    const delta = amountMinor - existing.amount_minor
    existing.amount_minor = amountMinor
    existing.amount = amountMinor / 100
    existing.updated_at = mockNow
    existing.running_balance_minor += delta
    const account = accountById(posting.account_id, state)
    account.current_balance_minor = (account.current_balance_minor ?? 0) + delta
    account.current_balance = account.current_balance_minor / 100
    return { created: false, updated: delta !== 0, skipped: false }
  }
  const transaction = generatedLoanTransaction(posting, settings, state)
  state.transactions.unshift(transaction)
  posting.transaction_id = transaction.id
  const account = accountById(posting.account_id, state)
  account.current_balance_minor = (account.current_balance_minor ?? 0) + transaction.amount_minor
  account.current_balance = account.current_balance_minor / 100
  return { created: true, updated: false, skipped: false }
}

function refreshLoanInterest(
  accountId: string,
  state: MockState,
  asOf?: unknown,
): LoanInterestRefreshResult {
  const settings = state.loanInterestSettings.find((item) => item.account_id === accountId)
  if (!settings) throw new Error(`Loan interest settings not found: ${accountId}`)
  if (!settings.enabled) {
    return {
      account_id: accountId,
      affected_periods: [],
      created_posting_count: 0,
      updated_posting_count: 0,
      skipped_reconciled_count: 0,
    }
  }
  // Native refresh runs inside one SQLite transaction per loan. Keep the mock
  // equally atomic so a later month failing calculation cannot leave earlier
  // postings half-refreshed.
  const snapshot = {
    accounts: clone(state.accounts),
    transactions: clone(state.transactions),
    loanInterestPostings: clone(state.loanInterestPostings),
    nextLoanInterestNumber: state.nextLoanInterestNumber,
  }
  try {
    const affectedPeriods: LoanInterestProjection[] = []
    let created = 0
    let updated = 0
    let skipped = 0
    for (const { year, month } of dueLoanMonths(settings, asOf)) {
      const result = upsertLoanPosting(accountId, year, month, state)
      if (result.skipped) {
        skipped += 1
        continue
      }
      if (result.created) created += 1
      if (result.updated) updated += 1
      // Refreshes replace existing generated rows, but preserve the current
      // mock lifecycle's distinction between posting creation and due-month
      // materialization. A linked transaction must never be left at the old
      // amount after its posting is recalculated.
      if (result.posting.transaction_id) {
        materializeLoanPosting(result.posting, settings, state)
      }
      affectedPeriods.push(calculateLoanProjection(accountId, year, month, state))
    }
    return {
      account_id: accountId,
      affected_periods: affectedPeriods,
      created_posting_count: created,
      updated_posting_count: updated,
      skipped_reconciled_count: skipped,
    }
  } catch (error) {
    state.accounts = snapshot.accounts
    state.transactions = snapshot.transactions
    state.loanInterestPostings = snapshot.loanInterestPostings
    state.nextLoanInterestNumber = snapshot.nextLoanInterestNumber
    throw error
  }
}

function balanceAtDate(accountId: string, date: string, state: MockState): number {
  const account = accountById(accountId, state)
  const current = account.current_balance_minor ?? account.opening_balance_minor ?? 0
  return state.transactions
    .filter((transaction) => transaction.account_id === accountId && transaction.date > date)
    .reduce((balance, transaction) => balance - transaction.amount_minor, current)
}

function addLoanRate(input: AddLoanInterestRateInput, state: MockState): void {
  if (!Number.isSafeInteger(input.annual_rate_micropct) || input.annual_rate_micropct < 0) {
    throw new Error('Interest rate must be a non-negative integer micropct value.')
  }
  const existing = state.loanInterestRates.find((rate) => (
    rate.account_id === input.account_id && rate.effective_date === input.effective_date
  ))
  if (existing) {
    throw new Error(`An interest rate already exists for ${input.effective_date}`)
  }
  state.loanInterestRates.push({
    ...input,
    created_at: mockNow,
    updated_at: mockNow,
  })
}

function exactMaterializationResult(
  accountId: string,
  counts: { createdPostings: number; created: number; updated: number; skipped: number; hasMoreDue?: boolean },
  state: MockState,
): {
  account_id: string
  created_posting_count: number
  created_count: number
  updated_count: number
  skipped_count: number
  failed: string | null
  has_more_due: boolean
  postings: LoanInterestPosting[]
} {
  return {
    account_id: accountId,
    created_posting_count: counts.createdPostings,
    created_count: counts.created,
    updated_count: counts.updated,
    skipped_count: counts.skipped,
    failed: null,
    has_more_due: counts.hasMoreDue ?? false,
    postings: state.loanInterestPostings
      .filter((posting) => posting.account_id === accountId)
      .sort((left, right) => left.year - right.year || left.month - right.month),
  }
}

function exactRecalculationPreview(
  accountId: string,
  state: MockState,
  asOf?: unknown,
): {
  account_id: string
  items: Array<{
    year: number
    month: number
    old_interest_amount_minor: number | null
    new_interest_amount_minor: number
    old_opening_balance_minor: number | null
    new_opening_balance_minor: number
    mutable: boolean
    blocked_reason: string | null
  }>
  has_changes: boolean
} {
  const settings = state.loanInterestSettings.find((item) => item.account_id === accountId)
  if (!settings) throw new Error(`Loan interest settings not found: ${accountId}`)
  const items = dueLoanMonths(settings, asOf).map(({ year, month }) => {
    const existing = state.loanInterestPostings.find((posting) => (
      posting.account_id === accountId && posting.year === year && posting.month === month
    ))
    const projection = calculateLoanProjection(accountId, year, month, state)
    const immutable = existing ? postingIsImmutable(existing, state) : false
    return {
      year,
      month,
      old_interest_amount_minor: existing?.interest_amount_minor ?? null,
      new_interest_amount_minor: projection.interest_amount_minor,
      old_opening_balance_minor: existing?.opening_balance_minor ?? null,
      new_opening_balance_minor: projection.opening_balance_minor,
      mutable: !immutable,
      blocked_reason: immutable ? 'Interest transaction is reconciled' : null,
    }
  })
  return {
    account_id: accountId,
    items,
    has_changes: items.some((item) => item.mutable && (
      item.old_interest_amount_minor !== item.new_interest_amount_minor
      || item.old_opening_balance_minor !== item.new_opening_balance_minor
    )),
  }
}

function categoriesForLedger(ledgerId: unknown) {
  return isSampleLedgerId(ledgerId) ? fixtureCategoryGroups.flatMap((group) => group.categories ?? []) : []
}

function categoryGroupsForLedger(ledgerId: unknown) {
  return isSampleLedgerId(ledgerId) ? fixtureCategoryGroups : []
}

function transactionsForLedger(ledgerId: unknown, state?: MockState) {
  const transactions = state?.transactions ?? fixtureTransactions
  return transactions.filter((transaction) => transaction.ledger_id === ledgerId)
}

function transferPairKey(transaction: Transaction): string {
  return JSON.stringify([transaction.ledger_id, transaction.transfer_pair_id])
}

function accountDeletionTransactions(accountId: string, state: MockState): Transaction[] {
  const seedTransactions = state.transactions.filter((transaction) => (
    transaction.account_id === accountId || transaction.transfer_account_id === accountId
  ))
  const transferPairs = new Set(
    seedTransactions
      .filter((transaction) => transaction.transfer_pair_id !== null)
      .map(transferPairKey),
  )

  return state.transactions.filter((transaction) => (
    transaction.account_id === accountId
    || transaction.transfer_account_id === accountId
    || (transaction.transfer_pair_id !== null && transferPairs.has(transferPairKey(transaction)))
  ))
}

function accountDeletionInfo(accountId: string, state: MockState): AccountDeletionInfo {
  accountById(accountId, state)
  const transactions = accountDeletionTransactions(accountId, state)

  return {
    transaction_count: transactions.filter((transaction) => transaction.account_id === accountId).length,
    paired_transaction_count: transactions.filter((transaction) => transaction.account_id !== accountId).length,
    recurring_rule_count: state.recurringRules.filter((rule) => (
      rule.source_account_id === accountId || rule.destination_account_id === accountId
    )).length,
  }
}

function startingBalanceTransaction(account: Account, amountMinor: number): Transaction {
  const budgetImpact = account.account_type === 'cash' || account.account_type === 'credit'

  return {
    id: `${account.id}-starting-balance`,
    ledger_id: account.ledger_id,
    account_id: account.id,
    category_id: budgetImpact ? 'mock-cat-income' : 'mock-cat-asset-adjustment',
    category_has_value: true,
    payee: 'Starting Balance',
    memo: 'Initial account balance',
    amount_minor: amountMinor,
    amount: amountMinor / 100,
    date: mockToday,
    transfer_pair_id: null,
    transfer_account_id: null,
    transfer_type: null,
    budget_impact: budgetImpact,
    running_balance_minor: amountMinor,
    import_id: null,
    recurring_occurrence_id: null,
    cleared_at: null,
    reconciled_at: null,
    account_name: account.name,
    category_display: budgetImpact ? 'Available to Budget' : 'Asset Adjustment',
    display_payee: 'Starting Balance',
    is_transfer: false,
    account_is_closed: false,
    transfer_account_name: '',
    transfer_account_is_closed: false,
    created_at: mockNow,
    updated_at: mockNow,
  }
}

function compareTransactionsForRunningBalance(left: Transaction, right: Transaction): number {
  return left.date.localeCompare(right.date)
    || left.created_at.localeCompare(right.created_at)
    || left.id.localeCompare(right.id)
}

function recalculateAccountBalanceAfterDeletion(
  account: Account,
  transactionsBeforeDeletion: Transaction[],
  transactionsAfterDeletion: Transaction[],
) {
  const priorTransactions = transactionsBeforeDeletion.filter(
    (transaction) => transaction.account_id === account.id,
  )
  const priorTransactionTotal = priorTransactions.reduce(
    (total, transaction) => total + transaction.amount_minor,
    0,
  )
  // Fixture accounts can represent older history through their current balance
  // without listing every old transaction. Preserve that implied baseline.
  let runningBalance = (account.current_balance_minor ?? account.opening_balance_minor ?? 0)
    - priorTransactionTotal

  transactionsAfterDeletion
    .filter((transaction) => transaction.account_id === account.id)
    .sort(compareTransactionsForRunningBalance)
    .forEach((transaction) => {
      runningBalance += transaction.amount_minor
      transaction.running_balance_minor = runningBalance
    })

  account.current_balance_minor = runningBalance
  account.current_balance = runningBalance / 100
}

function deleteAccount(accountId: string, state: MockState): void {
  accountById(accountId, state)
  const deletedTransactions = new Set(accountDeletionTransactions(accountId, state))
  const transactionsBeforeDeletion = state.transactions
  const affectedAccountIds = new Set(
    Array.from(deletedTransactions, (transaction) => transaction.account_id)
      .filter((affectedAccountId) => affectedAccountId !== accountId),
  )

  state.recurringRules = state.recurringRules.filter((rule) => (
    rule.source_account_id !== accountId && rule.destination_account_id !== accountId
  ))
  state.loanInterestSettings = state.loanInterestSettings.filter((settings) => settings.account_id !== accountId)
  state.loanInterestRates = state.loanInterestRates.filter((rate) => rate.account_id !== accountId)
  state.loanInterestPostings = state.loanInterestPostings.filter((posting) => posting.account_id !== accountId)
  state.transactions = state.transactions.filter((transaction) => !deletedTransactions.has(transaction))
  state.accounts = state.accounts.filter((account) => account.id !== accountId)

  affectedAccountIds.forEach((affectedAccountId) => {
    const account = state.accounts.find((candidate) => candidate.id === affectedAccountId)
    if (account) {
      recalculateAccountBalanceAfterDeletion(
        account,
        transactionsBeforeDeletion,
        state.transactions,
      )
    }
  })
}

function matchesSearch(transaction: Transaction, search: string) {
  const needle = search.trim().toLowerCase()
  if (!needle) return true

  return [
    transaction.payee,
    transaction.display_payee,
    transaction.memo,
    transaction.account_name,
    transaction.category_display,
  ].some((value) => value?.toLowerCase().includes(needle))
}

function paginateTransactions(transactions: Transaction[], args: Record<string, unknown>): PaginatedTransactions {
  const page = typeof args.page === 'number' && args.page > 0 ? args.page : 1
  const perPage = typeof args.perPage === 'number' && args.perPage > 0 ? args.perPage : transactions.length || 50
  const start = (page - 1) * perPage
  const paginatedTransactions = transactions.slice(start, start + perPage)
  const totalPages = transactions.length === 0 ? 1 : Math.ceil(transactions.length / perPage)

  return {
    transactions: paginatedTransactions,
    pagination: {
      current_page: page,
      total_pages: totalPages,
      total_count: transactions.length,
      per_page: perPage,
    },
  }
}

// Mirrors the Rust reconciliation summary: loan-interest-generated rows
// count toward the cleared balance but are never locked.
function isReadyToLock(transaction: Transaction): boolean {
  return Boolean(transaction.cleared_at) && !transaction.reconciled_at && !transaction.loan_interest_posting_id
}

function reconciliationSummary(transactions: Transaction[]): ReconciliationSummary {
  const cleared = transactions.filter((transaction) => transaction.cleared_at)
  const ready = cleared.filter(isReadyToLock)
  return {
    cleared_balance_minor: cleared.reduce((total, transaction) => total + transaction.amount_minor, 0),
    ready_to_lock_minor: ready.reduce((total, transaction) => total + transaction.amount_minor, 0),
    ready_to_lock_count: ready.length,
  }
}

function filteredTransactions(args: Record<string, unknown>, state?: MockState) {
  let transactions = transactionsForLedger(args.ledgerId, state)

  if (typeof args.accountId === 'string' && args.accountId) {
    transactions = transactions.filter((transaction) => transaction.account_id === args.accountId)
  }

  if (typeof args.categoryId === 'string' && args.categoryId) {
    transactions = transactions.filter((transaction) => transaction.category_id === args.categoryId)
  }

  if (typeof args.search === 'string') {
    transactions = transactions.filter((transaction) => matchesSearch(transaction, args.search as string))
  }

  return transactions
}

function monthRange(input: unknown): Array<{ year: number; month: number }> {
  if (
    typeof input !== 'object'
    || input === null
    || typeof (input as { start_year?: unknown }).start_year !== 'number'
    || typeof (input as { start_month?: unknown }).start_month !== 'number'
    || typeof (input as { end_year?: unknown }).end_year !== 'number'
    || typeof (input as { end_month?: unknown }).end_month !== 'number'
  ) {
    return [{ year: fixtureMonthSummary.year, month: fixtureMonthSummary.month }]
  }

  const { start_year: startYear, start_month: startMonth, end_year: endYear, end_month: endMonth } = input as {
    start_year: number
    start_month: number
    end_year: number
    end_month: number
  }

  const months: Array<{ year: number; month: number }> = []
  let year = startYear
  let month = startMonth

  while (year < endYear || (year === endYear && month <= endMonth)) {
    months.push({ year, month })
    month += 1
    if (month > 12) {
      month = 1
      year += 1
    }
  }

  // Same limit as the Rust command (MAX_MONTHS_PER_RANGE), so the browser mock fails where the app would.
  if (months.length > 6) {
    throw new Error('Maximum 6 months per request. Use multiple requests for larger ranges.')
  }

  return months
}

function sampleMonth(year: number, month: number): MonthSummary {
  if (year === fixtureMonthSummary.year && month === fixtureMonthSummary.month) {
    return { ...fixtureMonthSummary, year, month }
  }

  return {
    ...fixtureMonthSummary,
    year,
    month,
    income_minor: 0,
    budgeted_minor: 0,
    activity_minor: 0,
    available_to_budget_minor: 0,
    overspent_minor: 0,
    total_outflows_minor: 0,
    total_balance_minor: 0,
    groups: fixtureMonthSummary.groups.map((group) => ({
      ...group,
      budgeted_minor: 0,
      activity_minor: 0,
      available_minor: 0,
      categories: group.categories.map((category) => ({
        ...category,
        budgeted_minor: 0,
        activity_minor: 0,
        available_minor: 0,
      })),
    })),
    hidden_categories_summary: {
      count: 0,
      budgeted_minor: 0,
      activity_minor: 0,
      available_minor: 0,
    },
  }
}

async function handleMockInvoke(
  command: string,
  args: Record<string, unknown> = {},
  scenarioOverride?: MockScenario,
  state?: MockState,
  emit?: MockEmitter,
) {
  const scenario = selectedScenario(scenarioOverride)
  await delayIfNeeded(scenario)

  switch (command) {
    case 'app_get_info':
      return clone(fixtureAppInfo)
    case 'app_get_license':
      return fixtureLicenseText
    case 'app_check_for_updates':
      return clone(fixtureUpdateStatus)
    case 'app_get_storage_paths':
      return clone(fixtureStoragePaths)
    case 'app_reset_local_data':
      return undefined
    case 'app_backup_now': {
      const ledgerName = (args as { ledgerName?: string } | undefined)?.ledgerName || fixtureLedger.name
      const created = {
        path: `/tmp/firebudget-mock-browser/backups/mock-${Date.now()}.firebudget-backup`,
        ledger_name: ledgerName,
        created_at: new Date().toISOString(),
        app_version: fixtureAppInfo.version,
        size_bytes: 42_000,
        kind: 'manual' as const,
      }
      mockBackups = [created, ...mockBackups]
      return { path: created.path, size_bytes: created.size_bytes }
    }
    case 'app_restore_from_backup':
      return undefined
    case 'app_list_backups':
      return clone(mockBackups)
    case 'app_delete_backup': {
      const backupPath = (args as { backupPath?: string } | undefined)?.backupPath
      mockBackups = mockBackups.filter((item) => item.path !== backupPath)
      return undefined
    }
    case 'app_export_data':
      return '/tmp/firebudget-mock-browser/exports/firebudget-export.zip'
    case 'app_export_transactions_csv':
      return '/tmp/firebudget-mock-browser/exports/transactions.csv'
    case 'mcp_status':
      return mockMcpStatus()
    case 'mcp_set_enabled':
      mockMcp.enabled = Boolean((args as { enabled?: boolean } | undefined)?.enabled)
      return mockMcpStatus()
    case 'mcp_get_token':
      return mockMcp.token
    case 'mcp_rotate_token':
      mockMcp.token = `dev-mock-token-${Date.now()}`
      return mockMcp.token
    case 'ledger_list':
      return clone(state!.ledgers)
    case 'ledger_stats_list':
      return scenario === 'empty' ? [] : clone(fixtureLedgerStats)
    case 'currency_list':
      return clone(fixtureCurrencies)
    case 'ledger_create':
      {
        const input = args.input as { name?: string } | undefined
        const setupMethod = args.setupMethod as 'template' | 'ynab'
        const ledger = {
          ...clone(fixtureLedger),
          id: `mock-ledger-${Date.now()}`,
          name: input?.name ?? fixtureLedger.name,
          demo: false,
          setup_status: setupMethod === 'ynab' ? 'ynab_import_pending' as const : 'ready' as const,
        }
        state!.ledgers.push(ledger)
        return clone(ledger)
      }
    case 'ledger_create_sample':
      {
        const ledger = { ...clone(fixtureLedger), id: `mock-ledger-${Date.now()}`, name: (args.input as { name?: string } | undefined)?.name ?? fixtureLedger.name }
        state!.ledgers.push(ledger)
        return clone(ledger)
      }
    case 'ledger_get':
      return clone(ledgerById(args.id, state!))
    case 'ledger_update_preferences':
      return { ...clone(ledgerById(args.id, state!)), ...(args.input as object) }
    case 'ledger_delete':
      state!.ledgers = state!.ledgers.filter((ledger) => ledger.id !== args.id)
      return undefined
    case 'account_list':
      return clone(accountsForLedger(args.ledgerId, state))
    case 'account_get':
      return clone(accountById(args.id, state!))
    case 'account_create': {
      const input = args.input as CreateAccountInput | undefined
      const openingBalance = input?.opening_balance_minor ?? 0
      const account: Account = {
        ...clone(fixtureAccounts[0]),
        id: `mock-account-${Date.now()}`,
        ledger_id: String(args.ledgerId),
        name: input?.name ?? 'New account',
        account_type: input?.account_type ?? 'cash',
        transfer_category_id: input?.transfer_category_id ?? null,
        current_balance_minor: openingBalance,
        current_balance: openingBalance / 100,
        opening_balance_minor: openingBalance,
        closed_at: null,
        created_at: mockNow,
        updated_at: mockNow,
      }
      state!.accounts.push(account)
      state!.transactions.unshift(startingBalanceTransaction(account, openingBalance))
      return clone(account)
    }
    case 'account_update': {
      const account = accountById(args.id, state!)
      const input = args.input as { name?: string } | undefined
      if (typeof input?.name === 'string') account.name = input.name
      account.updated_at = mockNow
      return clone(account)
    }
    case 'account_close': {
      const account = accountById(args.id, state!)
      account.closed_at = mockNow
      account.updated_at = mockNow
      state!.loanInterestSettings
        .filter((settings) => settings.account_id === account.id)
        .forEach((settings) => { settings.enabled = false; settings.updated_at = mockNow })
      return clone(account)
    }
    case 'account_reopen': {
      const account = accountById(args.id, state!)
      account.closed_at = null
      account.updated_at = mockNow
      return clone(account)
    }
    case 'account_balance_details':
      return { balance_minor: accountById(args.id, state!).current_balance_minor ?? 0 }
    case 'account_deletion_info':
      return accountDeletionInfo(String(args.id), state!)
    case 'account_delete':
      deleteAccount(String(args.id), state!)
      return undefined
    case 'category_group_list':
      return clone(categoryGroupsForLedger(args.ledgerId))
    case 'category_list':
      return clone(categoriesForLedger(args.ledgerId))
    case 'category_group_deletion_info':
      return { category_count: 0, visible_category_count: 0, hidden_category_count: 0, total_transaction_count: 0, can_delete: true }
    case 'category_deletion_info':
      return { transaction_count: 0, budget_assignment_count: 0, recurring_rule_count: 0, has_data_to_move: false, can_delete: true }
    case 'category_group_create':
    case 'category_group_update':
    case 'category_create':
    case 'category_update':
    case 'category_set_hidden':
      return clone(fixtureCategoryGroups[1])
    case 'category_group_delete':
    case 'category_delete':
    case 'category_group_reorder_categories':
    case 'category_group_batch_update_sort_orders':
    case 'category_visibility_bulk':
      return command.endsWith('bulk') || command.includes('batch') ? 1 : undefined
    case 'transaction_list':
      return clone(paginateTransactions(filteredTransactions(args, state), args))
    case 'transaction_payee_suggestions':
      return Array.from(
        filteredTransactions(args, state).filter((transaction) => !isStartingBalance(transaction)).reduce((suggestions, transaction) => {
          const existing = suggestions.get(transaction.payee)
          suggestions.set(transaction.payee, {
            payee: transaction.payee,
            last_used_on: existing && existing.last_used_on > transaction.date ? existing.last_used_on : transaction.date,
            transaction_count: (existing?.transaction_count ?? 0) + 1,
          })
          return suggestions
        }, new Map<string, { payee: string; last_used_on: string; transaction_count: number }>())
          .values(),
      ).slice(0, typeof args.limit === 'number' ? args.limit : 12)
    case 'transaction_payee_last_category': {
      const payee = String(args.payee ?? '').trim().toLowerCase()
      const match = filteredTransactions(args, state).find((transaction) =>
        transaction.payee.trim().toLowerCase() === payee && transaction.category_id && !transaction.transfer_pair_id)
      return match?.category_id ?? null
    }
    case 'transaction_get':
      return clone(state?.transactions.find((transaction) => transaction.id === args.id) ?? fixtureTransactions[0])
    case 'transaction_create_regular':
    case 'transaction_update_regular':
    case 'transaction_convert_to_regular':
    case 'transaction_set_cleared':
      return clone(fixtureTransactions[0])
    case 'transaction_create_transfer':
    case 'transaction_convert_to_transfer':
      return { outflow_transaction: clone(fixtureTransactions[1]), inflow_transaction: clone(fixtureTransactions[0]), transfer_pair_id: 'mock-transfer-1', transfer_type: 'cash' }
    case 'transaction_update_transfer':
      return { transaction: clone(fixtureTransactions[1]), paired_transaction: clone(fixtureTransactions[0]) }
    case 'transaction_delete':
      return undefined
    case 'transaction_bulk_update':
    case 'transaction_bulk_set_cleared':
      return { success_count: 1, updated_transactions: [clone(fixtureTransactions[0])] }
    case 'transaction_reconciliation_summary':
      return reconciliationSummary(filteredTransactions({ ledgerId: args.ledgerId, accountId: args.accountId }, state))
    case 'transaction_reconcile_cleared': {
      const lockable = filteredTransactions({ ledgerId: args.ledgerId, accountId: args.accountId }, state)
        .filter(isReadyToLock)
      const reconciledAt = new Date().toISOString()
      lockable.forEach((transaction) => {
        transaction.reconciled_at = reconciledAt
        transaction.updated_at = reconciledAt
      })
      return { locked_count: lockable.length }
    }
    case 'transaction_bulk_delete':
      return { deleted_count: 1, paired_deleted_count: 0, total_deleted: 1 }
    case 'transaction_bulk_make_transfer':
      return [{ outflow_transaction: clone(fixtureTransactions[1]), inflow_transaction: clone(fixtureTransactions[0]), transfer_pair_id: 'mock-transfer-1', transfer_type: 'cash' }]
    case 'recurring_transaction_list': {
      const rules = state?.recurringRules ?? []
      const accountId = typeof args.accountId === 'string' ? args.accountId : undefined
      return clone((scenario === 'empty' ? [] : rules).filter((rule) => (
        rule.ledger_id === args.ledgerId
        && rule.stopped_at === null
        && (!accountId || rule.source_account_id === accountId || rule.destination_account_id === accountId)
      )))
    }
    case 'recurring_transaction_preview':
      return { dates: previewDates(args.input as RecurrencePreviewInput) }
    case 'recurring_transaction_create': {
      if (!state) throw new Error('Mock recurring state is unavailable.')
      const input = args.input as CreateRecurringRuleInput
      const rule = buildRecurringRule(
        `mock-recurring-${state.nextRecurringRuleNumber++}`,
        String(args.ledgerId),
        input,
        1,
        state,
      )
      state.recurringRules.push(rule)
      const materialization = emptyMaterialization()
      if (input.existing_transaction_id) {
        const existing = state.transactions.find(
          (transaction) => transaction.id === input.existing_transaction_id,
        )
        if (!existing) throw new Error('Transaction was not found.')
        existing.recurring_occurrence_id = `mock-recurring-occurrence-existing-${rule.id}`
        rule.next_date = advanceDate(
          existing.date,
          rule.interval_count,
          rule.interval_unit,
          rule.anchor_is_month_end,
        )
        rule.revision += 1
      } else {
        while (
          isDueByToday(rule)
          && materialization.generated_occurrence_count < mockRecurringMaterializationLimit
        ) {
          const generated = materializeRule(rule, state)
          mergeMaterialization(materialization, generated)
          if (generated.generated_occurrence_count === 0) break
        }
        materialization.has_more_due = isDueByToday(rule)
      }
      emit?.('recurring_transactions_changed', { ledger_id: rule.ledger_id, materialization })
      return { recurring_transaction: clone(rule), materialization }
    }
    case 'recurring_transaction_update': {
      if (!state) throw new Error('Mock recurring state is unavailable.')
      const rule = state.recurringRules.find((candidate) => candidate.id === args.id && candidate.ledger_id === args.ledgerId)
      if (!rule) throw new Error('Recurring transaction was not found.')
      const input = args.input as UpdateRecurringRuleInput
      if (rule.revision !== input.expected_revision) {
        throw new Error('Recurring transaction was updated elsewhere. Refresh and try again.')
      }
      const updated = applyRecurringUpdate(rule, input, state)
      Object.assign(rule, updated)
      const materialization = emptyMaterialization()
      while (
        isDueByToday(rule)
        && materialization.generated_occurrence_count < mockRecurringMaterializationLimit
      ) {
        const generated = materializeRule(rule, state)
        mergeMaterialization(materialization, generated)
        if (generated.generated_occurrence_count === 0) break
      }
      materialization.has_more_due = isDueByToday(rule)
      emit?.('recurring_transactions_changed', { ledger_id: rule.ledger_id, materialization })
      return { recurring_transaction: clone(rule), materialization }
    }
    case 'recurring_transaction_stop': {
      if (!state) throw new Error('Mock recurring state is unavailable.')
      const rule = state.recurringRules.find((candidate) => candidate.id === args.id && candidate.ledger_id === args.ledgerId)
      if (!rule) throw new Error('Recurring transaction was not found.')
      if (rule.revision !== args.expectedRevision) {
        throw new Error('Recurring transaction was updated elsewhere. Refresh and try again.')
      }
      rule.stopped_at = mockNow
      rule.revision += 1
      rule.updated_at = mockNow
      emit?.('recurring_transactions_changed', { ledger_id: rule.ledger_id, materialization: null })
      return clone(rule)
    }
    case 'recurring_transaction_enter_next': {
      if (!state) throw new Error('Mock recurring state is unavailable.')
      const rule = state.recurringRules.find((candidate) => candidate.id === args.id && candidate.ledger_id === args.ledgerId && candidate.stopped_at === null)
      if (!rule) throw new Error('Recurring transaction was not found.')
      if (!isWithinEnd(rule)) throw new Error('This recurring transaction has ended; change or clear its end date first')
      const materialization = materializeRule(rule, state)
      emit?.('recurring_transactions_changed', { ledger_id: rule.ledger_id, materialization })
      return clone(materialization)
    }
    case 'recurring_transaction_materialize_due': {
      if (!state) throw new Error('Mock recurring state is unavailable.')
      const materialization = emptyMaterialization()
      const rules = state.recurringRules.filter((rule) => (
        rule.ledger_id === args.ledgerId
        && rule.stopped_at === null
        && isDueByToday(rule)
      ))
      for (const rule of rules) {
        while (
          isDueByToday(rule)
          && materialization.generated_occurrence_count < mockRecurringMaterializationLimit
        ) {
          const generated = materializeRule(rule, state)
          mergeMaterialization(materialization, generated)
          if (generated.generated_occurrence_count === 0) break
        }
        if (materialization.generated_occurrence_count >= mockRecurringMaterializationLimit) break
      }
      materialization.has_more_due = state.recurringRules.some((rule) => (
        rule.ledger_id === args.ledgerId
        && rule.stopped_at === null
        && isDueByToday(rule)
        && closedAccountIds(rule, state).length === 0
      ))
      if (rules.length > 0) {
        emit?.('recurring_transactions_changed', { ledger_id: args.ledgerId, materialization })
      }
      return clone(materialization)
    }
    case 'loan_interest_get': {
      accountById(args.accountId, state!)
      return clone(loanInterestDetails(state!, String(args.accountId)))
    }
    case 'loan_interest_get_settings': {
      if (!state) throw new Error('Mock loan-interest state is unavailable.')
      const settings = state.loanInterestSettings.find((item) => item.account_id === args.accountId)
      if (!settings) throw new Error(`Loan interest settings not found: ${String(args.accountId)}`)
      return clone(settings)
    }
    case 'loan_interest_list_settings': {
      if (!state) throw new Error('Mock loan-interest state is unavailable.')
      return clone(state.loanInterestSettings.filter((item) => item.ledger_id === args.ledgerId))
    }
    case 'loan_interest_configure': {
      if (!state) throw new Error('Mock loan-interest state is unavailable.')
      const input = args.input as CreateLoanInterestSettingsInput
      const account = accountById(input.account_id, state)
      if (account.account_type !== 'loan') throw new Error('Loan interest can only be configured for loan accounts.')
      if (state.loanInterestSettings.some((item) => item.account_id === input.account_id)) {
        throw new Error('Loan interest is already configured for this account.')
      }
      if (!input.accrual_start_date || !input.payee.trim()) throw new Error('Loan interest settings are incomplete.')
      const settings: LoanInterestSettings = {
        account_id: input.account_id,
        ledger_id: String(args.ledgerId ?? account.ledger_id),
        method: 'monthly_opening_actual_365',
        accrual_start_date: input.accrual_start_date,
        payee: input.payee.trim(),
        enabled: input.enabled ?? true,
        created_at: mockNow,
        updated_at: mockNow,
      }
      state.loanInterestSettings.push(settings)
      addLoanRate({
        account_id: input.account_id,
        effective_date: input.accrual_start_date,
        annual_rate_micropct: input.initial_rate_micropct,
      }, state)
      emit?.('loan_interest_changed', { ledger_id: account.ledger_id, account_id: account.id })
      return clone(loanInterestDetails(state, input.account_id))
    }
    case 'loan_interest_configuration_preview': {
      if (!state) throw new Error('Mock loan-interest state is unavailable.')
      const input = args.input as CreateLoanInterestSettingsInput
      return clone(previewLoanInterestConfiguration(String(args.ledgerId), input, state, args.asOf))
    }
    case 'loan_interest_update_settings': {
      if (!state) throw new Error('Mock loan-interest state is unavailable.')
      const accountId = String(args.accountId)
      const settings = state.loanInterestSettings.find((item) => item.account_id === accountId)
      if (!settings) throw new Error(`Loan interest settings not found: ${accountId}`)
      const input = args.input as UpdateLoanInterestSettingsInput
      if (
        input.accrual_start_date !== undefined
        && input.accrual_start_date !== settings.accrual_start_date
      ) {
        throw new Error('Accrual start date cannot be changed after setup')
      }
      if (input.payee !== undefined) {
        if (!input.payee.trim()) throw new Error('Loan interest payee cannot be empty.')
        settings.payee = input.payee.trim()
      }
      if (input.enabled !== undefined) settings.enabled = input.enabled
      settings.updated_at = mockNow
      emit?.('loan_interest_changed', { ledger_id: settings.ledger_id, account_id: accountId })
      return clone(loanInterestDetails(state, accountId))
    }
    case 'loan_interest_list_rates': {
      if (!state) throw new Error('Mock loan-interest state is unavailable.')
      return clone(state.loanInterestRates
        .filter((rate) => rate.account_id === args.accountId)
        .sort((left, right) => left.effective_date.localeCompare(right.effective_date)))
    }
    case 'loan_interest_list_postings': {
      if (!state) throw new Error('Mock loan-interest state is unavailable.')
      return clone(state.loanInterestPostings
        .filter((posting) => posting.account_id === args.accountId)
        .sort((left, right) => left.year - right.year || left.month - right.month))
    }
    case 'loan_interest_project':
    case 'loan_interest_get_projection': {
      if (!state) throw new Error('Mock loan-interest state is unavailable.')
      const projection = calculateLoanProjection(
        String(args.accountId),
        Number(args.year),
        Number(args.month),
        state,
      )
      return clone(projection)
    }
    case 'loan_interest_get_posting': {
      if (!state) throw new Error('Mock loan-interest state is unavailable.')
      const postingId = String(args.postingId ?? args.id)
      const posting = state.loanInterestPostings.find((item) => item.id === postingId)
      if (!posting) throw new Error(`Loan interest posting not found: ${postingId}`)
      return clone(posting)
    }
    case 'loan_interest_add_rate_preview': {
      if (!state) throw new Error('Mock loan-interest state is unavailable.')
      const input = args.input as AddLoanInterestRateInput
      const settings = state.loanInterestSettings.find((item) => item.account_id === input.account_id)
      if (!settings) throw new Error(`Loan interest settings not found: ${input.account_id}`)
      const originalRates = state.loanInterestRates
      state.loanInterestRates = clone(originalRates)
      let affectedPeriods: LoanInterestProjection[]
      let currentProjection: LoanInterestProjection | null = null
      try {
        addLoanRate(input, state)
        const asOf = loanInterestAsOf(args.asOf)
        affectedPeriods = dueLoanMonths(settings, asOf)
          .filter((period) => periodStart(period.year, period.month) >= input.effective_date.slice(0, 7) + '-01')
          .map((period) => calculateLoanProjection(input.account_id, period.year, period.month, state))
        const current = monthParts(asOf)
        const accrualStart = monthParts(settings.accrual_start_date)
        if (compareMonths(current, accrualStart) >= 0) {
          // The current month's opening balance is authoritative. The
          // hypothetical rate history only changes this month's breakdown;
          // do not carry unposted historical interest into this projection.
          currentProjection = calculateLoanProjection(input.account_id, current.year, current.month, state)
        }
      } finally {
        state.loanInterestRates = originalRates
      }
      const preview: LoanInterestRateChangePreview = {
        account_id: input.account_id,
        effective_date: input.effective_date,
        annual_rate_micropct: input.annual_rate_micropct,
        affected_periods: affectedPeriods,
        current_projection: currentProjection,
        recalculates_through: affectedPeriods.length > 0
          ? affectedPeriods[affectedPeriods.length - 1].calculation.period_end
          : null,
        reconciled_period_count: state.loanInterestPostings.filter((posting) => (
          posting.account_id === input.account_id && postingIsImmutable(posting, state)
        )).length,
      }
      return clone(preview)
    }
    case 'loan_interest_recalculation_preview': {
      if (!state) throw new Error('Mock loan-interest state is unavailable.')
      return clone(exactRecalculationPreview(String(args.accountId), state, args.asOf))
    }
    case 'loan_interest_recalculate_apply': {
      if (!state) throw new Error('Mock loan-interest state is unavailable.')
      const accountId = String(args.accountId)
      const refreshed = refreshLoanInterest(accountId, state, args.asOf)
      const result = exactMaterializationResult(accountId, {
        createdPostings: refreshed.created_posting_count,
        created: refreshed.created_posting_count,
        updated: refreshed.updated_posting_count,
        skipped: refreshed.skipped_reconciled_count,
      }, state)
      emit?.('loan_interest_changed', { ledger_id: accountById(accountId, state).ledger_id, account_id: accountId })
      return clone(result)
    }
    case 'loan_interest_add_rate': {
      if (!state) throw new Error('Mock loan-interest state is unavailable.')
      const input = args.input as AddLoanInterestRateInput
      const originalRates = clone(state.loanInterestRates)
      try {
        addLoanRate(input, state)
        const refreshed = refreshLoanInterest(input.account_id, state)
        emit?.('loan_interest_changed', { ledger_id: accountById(input.account_id, state).ledger_id, account_id: input.account_id })
        return clone(refreshed)
      } catch (error) {
        state.loanInterestRates = originalRates
        throw error
      }
    }
    case 'loan_interest_refresh': {
      if (!state) throw new Error('Mock loan-interest state is unavailable.')
      const accountId = String(args.accountId)
      const result = refreshLoanInterest(accountId, state)
      emit?.('loan_interest_changed', { ledger_id: accountById(accountId, state).ledger_id, account_id: accountId })
      return clone(result)
    }
    case 'loan_interest_match_statement': {
      if (!state) throw new Error('Mock loan-interest state is unavailable.')
      const input = args.input as CreateLoanStatementAdjustmentInput
      const account = accountById(input.account_id, state)
      const actual = balanceAtDate(input.account_id, input.statement_date, state)
      const delta = input.target_balance_minor - actual

      if (delta === 0) {
        return clone({ transaction: null, adjustment_amount_minor: 0 })
      }

      // Convenience bookkeeping only: a plain, editable transaction.
      const transaction: Transaction = {
        id: `mock-loan-balance-adjustment-${state.nextLoanInterestNumber++}`,
        ledger_id: account.ledger_id,
        account_id: account.id,
        category_id: 'mock-cat-interest-fees',
        category_has_value: true,
        payee: 'Statement balance adjustment',
        memo: `Balance matched to statement on ${input.statement_date}`,
        amount_minor: delta,
        amount: delta / 100,
        date: input.statement_date,
        transfer_pair_id: null,
        transfer_account_id: null,
        transfer_type: null,
        budget_impact: false,
        running_balance_minor: (account.current_balance_minor ?? 0) + delta,
        import_id: null,
        recurring_occurrence_id: null,
        cleared_at: null,
        reconciled_at: null,
        account_name: account.name,
        category_display: 'Loan Interest & Fees',
        display_payee: 'Statement balance adjustment',
        is_transfer: false,
        account_is_closed: Boolean(account.closed_at),
        transfer_account_name: '',
        transfer_account_is_closed: false,
        created_at: mockNow,
        updated_at: mockNow,
        loan_interest_posting_id: null,
      }
      state.transactions.unshift(transaction)
      account.current_balance_minor = (account.current_balance_minor ?? 0) + delta
      account.current_balance = account.current_balance_minor / 100
      emit?.('loan_interest_changed', { ledger_id: account.ledger_id, account_id: account.id })
      return clone({
        transaction,
        adjustment_amount_minor: delta,
      })
    }
    case 'loan_interest_materialize_due': {
      if (!state) throw new Error('Mock loan-interest state is unavailable.')
      const settings = state.loanInterestSettings
        .filter((item) => item.ledger_id === args.ledgerId && item.enabled)
        .sort((left, right) => left.account_id.localeCompare(right.account_id))
      const results = settings.map((setting) => {
        const snapshot = {
          accounts: clone(state.accounts),
          transactions: clone(state.transactions),
          loanInterestPostings: clone(state.loanInterestPostings),
          nextLoanInterestNumber: state.nextLoanInterestNumber,
        }
        try {
          let createdPostings = 0
          let created = 0
          let updated = 0
          let skipped = 0
          for (const { year, month } of dueLoanMonths(setting, args.asOf)) {
            const postingResult = upsertLoanPosting(setting.account_id, year, month, state)
            if (postingResult.skipped) {
              skipped += 1
              continue
            }
            createdPostings += postingResult.created ? 1 : 0
            const materialized = materializeLoanPosting(postingResult.posting, setting, state)
            created += materialized.created ? 1 : 0
            updated += materialized.updated ? 1 : 0
          }
          return exactMaterializationResult(setting.account_id, {
            createdPostings,
            created,
            updated,
            skipped,
            hasMoreDue: false,
          }, state)
        } catch (error) {
          state.accounts = snapshot.accounts
          state.transactions = snapshot.transactions
          state.loanInterestPostings = snapshot.loanInterestPostings
          state.nextLoanInterestNumber = snapshot.nextLoanInterestNumber
          return {
            ...exactMaterializationResult(setting.account_id, {
              createdPostings: 0,
              created: 0,
              updated: 0,
              skipped: 0,
              hasMoreDue: false,
            }, state),
            failed: error instanceof Error ? error.message : String(error),
          }
        }
      })
      if (settings.length > 0) {
        emit?.('loan_interest_changed', { ledger_id: args.ledgerId, materialization: results })
      }
      const summary: LoanInterestMaterializationResult = {
        generated_posting_count: results.reduce((total, result) => total + result.created_posting_count, 0),
        created_transaction_count: results.reduce((total, result) => total + result.created_count, 0),
        updated_transaction_count: results.reduce((total, result) => total + result.updated_count, 0),
        skipped_reconciled_count: results.reduce((total, result) => total + result.skipped_count, 0),
        has_more_due: results.some((result) => result.has_more_due),
        failures: results.flatMap((result) => result.failed
          ? [{ account_id: result.account_id, message: result.failed }]
          : []),
        affected_periods: results.flatMap((result) => result.postings.map((posting) => (
          calculateLoanProjection(posting.account_id, posting.year, posting.month, state)
        ))),
      }
      return clone(summary)
    }
    case 'loan_interest_delete_settings': {
      if (!state) throw new Error('Mock loan-interest state is unavailable.')
      const accountId = String(args.accountId)
      if (
        state.loanInterestPostings.some((item) => item.account_id === accountId)
      ) {
        throw new Error('Loan interest with generated history cannot be deleted')
      }
      state.loanInterestSettings = state.loanInterestSettings.filter((item) => item.account_id !== accountId)
      state.loanInterestRates = state.loanInterestRates.filter((item) => item.account_id !== accountId)
      state.loanInterestPostings = state.loanInterestPostings.filter((item) => item.account_id !== accountId)
      return undefined
    }
    case 'budget_get_month':
      return clone(
        scenario === 'empty' || !isSampleLedgerId(args.ledgerId)
          ? emptyMonth(Number(args.year), Number(args.month))
          : sampleMonth(Number(args.year), Number(args.month)),
      )
    case 'budget_get_month_range':
      return monthRange(args.input).map(({ year, month }) => clone(
        scenario === 'empty' || !isSampleLedgerId(args.ledgerId)
          ? emptyMonth(year, month)
          : sampleMonth(year, month),
      ))
    case 'budget_update_amount':
      return { id: 'mock-budget-1', ledger_id: fixtureLedger.id, category_id: String(args.categoryId), year: Number(args.year), month: Number(args.month), budgeted_minor: Number(args.budgetedMinor), activity_minor: 0, available_minor: Number(args.budgetedMinor), created_at: '2026-06-18T00:00:00Z', updated_at: '2026-06-18T00:00:00Z' }
    case 'budget_copy_from_previous':
      return []
    case 'budget_calculate_historical':
      return { calculation_type: String(args.calculationType), result_value: 50000, month_breakdown: [] }
    case 'budget_bulk_calculate_historical':
      return { updated_count: 0, failed_count: 0, results: [] }
    case 'import_csv_preview':
      return { transactions: [], total_count: 0, column_mapping: { valid: false }, corrections: { invalid_dates: 0, invalid_amounts: 0, empty_payees: 0, empty_rows: 0 } }
    case 'import_csv_execute':
      return { imported_count: 0, skipped_count: 0, corrected_count: 0, corrections: { invalid_dates: 0, invalid_amounts: 0, empty_payees: 0, empty_rows: 0 }, import_id: 'mock-import-1', affected_months: [] }
    case 'import_ynab_parse':
      return { register: { accounts: [], transactions: [], errors: [], stats: { total_rows: 0 } }, plan: null }
    case 'import_ynab_execute':
      state!.ledgers = state!.ledgers.map((ledger) =>
        ledger.id === (args.input as { ledger_id?: string } | undefined)?.ledger_id
          ? { ...ledger, setup_status: 'ready' }
          : ledger,
      )
      return { success: true, errors: [], affected_months: [], stats: { groups_created: 0, categories_created: 0, accounts_created: 0, transactions_created: 0, budgets_set: 0 } }
    default:
      throw new Error(`Mock NativeApi has no handler for "${command}".`)
  }
}

export function createMockNativeApi(
  scenarioOverride?: MockScenario,
  seed?: MockNativeSeed,
): NativeApi {
  const listeners = new Map<string, Set<(event: { payload: unknown }) => void>>()
  const state: MockState = {
    accounts: clone(seed?.accounts ?? fixtureAccounts),
    ledgers: selectedScenario(scenarioOverride) === 'empty' ? [] : clone(fixtureLedgers),
    recurringRules: clone(fixtureRecurringTransactions),
    transactions: clone(seed?.transactions ?? fixtureTransactions),
    nextRecurringRuleNumber: 1,
    nextGeneratedTransactionNumber: 1,
    loanInterestSettings: clone(seed?.loanInterestSettings ?? []),
    loanInterestRates: clone(seed?.loanInterestRates ?? []),
    loanInterestPostings: clone(seed?.loanInterestPostings ?? []),
    nextLoanInterestNumber: 1,
  }

  const emit: MockEmitter = (event, payload) => {
    listeners.get(event)?.forEach((callback) => callback({ payload }))
  }

  return {
    mode: 'mock-browser',
    isTestMode: true,
    invoke<T>(command: string, args?: Record<string, unknown>) {
      return handleMockInvoke(command, args, scenarioOverride, state, emit) as Promise<T>
    },
    async listen(event, callback) {
      const eventListeners = listeners.get(event) ?? new Set()
      eventListeners.add(callback as (event: { payload: unknown }) => void)
      listeners.set(event, eventListeners)
      return () => {
        eventListeners.delete(callback as (event: { payload: unknown }) => void)
      }
    },
    async openExternalUrl(url) {
      console.info(`[mock native api] openExternalUrl: ${url}`)
    },
    async pickFile() {
      return '/tmp/firebudget-mock-browser/import.csv'
    },
  }
}

export const mockNativeApi = createMockNativeApi()
