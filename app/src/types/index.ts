// Core entity types matching Rust DTOs

export type DateFormat = 'MDY' | 'DMY' | 'YMD'
export type NumberFormat = 'comma_dot' | 'dot_comma' | 'space_comma'
export type AccountType = 'cash' | 'credit' | 'loan' | 'tracking'
export type AppUpdateState = 'up_to_date' | 'update_available' | 'error'
export type AppUpdateSeverity = 'optional' | 'recommended'

export interface AppUpdateStatus {
  status: AppUpdateState
  current_version: string
  latest_version?: string | null
  released_at?: string | null
  severity?: AppUpdateSeverity | null
  title?: string | null
  summary?: string | null
  changelog_url?: string | null
  download_url?: string | null
  message?: string | null
}

export interface Ledger {
  id: string
  name: string
  description?: string
  currency: string
  currency_name: string
  currency_symbol: string
  currency_minor_unit: number
  date_format: DateFormat
  number_format: NumberFormat
  setup_status: 'ready' | 'ynab_import_pending'
  demo?: boolean
  shared?: boolean
  role?: string
  created_at: string
  updated_at: string
}

export type LedgerSetupMethod = 'template' | 'ynab'

export interface LedgerStats {
  ledger_id: string
  account_count: number
  transaction_count: number
  category_count: number
  last_transaction_date: string | null
}

export interface Account {
  id: string
  ledger_id: string
  name: string
  account_type: AccountType
  closed_at: string | null
  transfer_category_id: string | null
  created_at: string
  updated_at: string
  // Computed fields (populated by hooks)
  current_balance_minor?: number
  current_balance?: number
  opening_balance_minor?: number
  is_closed?: boolean
}

export interface CategoryGroup {
  id: string
  ledger_id: string
  name: string
  sort_order: number
  is_hidden: boolean
  is_system_category_group: boolean
  created_at: string
  updated_at: string
  categories?: Category[]
}

export interface Category {
  id: string
  ledger_id: string
  group_id: string
  name: string
  sort_order: number
  is_hidden: boolean
  is_system_category: boolean
  /** Stable key for built-in categories (see src/lib/systemCategories.ts); null for user categories. */
  system_key?: string | null
  created_at: string
  updated_at: string
}

export interface Transaction {
  id: string
  ledger_id: string
  account_id: string
  category_id: string | null
  category_has_value: boolean
  payee: string
  memo: string | null
  amount_minor: number
  date: string
  transfer_pair_id: string | null
  transfer_account_id: string | null
  transfer_type: string | null
  budget_impact: boolean
  running_balance_minor: number
  import_id: string | null
  recurring_occurrence_id: string | null
  cleared_at: string | null
  reconciled_at: string | null
  created_at: string
  updated_at: string
  // Computed display fields (populated by hooks)
  amount?: number
  account_name?: string
  category_display?: string
  display_payee?: string
  is_transfer?: boolean
  account_is_closed?: boolean
  transfer_account_name?: string
  transfer_account_is_closed?: boolean
  /** Present for an automatically materialized loan-interest transaction. */
  loan_interest_posting_id?: string | null
  to_account_id?: string
}

export interface PayeeSuggestion {
  payee: string
  last_used_on: string
  transaction_count: number
}

export type RecurringRuleKind = 'regular' | 'transfer'
export type RecurrenceIntervalUnit = 'day' | 'week' | 'month' | 'year'

export interface RecurringRule {
  id: string
  ledger_id: string
  rule_kind: RecurringRuleKind
  source_account_id: string
  destination_account_id: string | null
  category_id: string | null
  payee: string
  memo: string | null
  amount_minor: number
  start_date: string
  next_date: string
  interval_count: number
  interval_unit: RecurrenceIntervalUnit
  anchor_day: number
  anchor_is_month_end: boolean
  /** Last date an occurrence may fall on (inclusive); null repeats without end. */
  end_date: string | null
  stopped_at: string | null
  revision: number
  source_account_name: string | null
  destination_account_name: string | null
  category_display: string | null
  source_account_is_closed: boolean | null
  destination_account_is_closed: boolean | null
  created_at: string
  updated_at: string
}

export interface CreateRecurringRuleInput {
  rule_kind: RecurringRuleKind
  source_account_id: string
  destination_account_id?: string | null
  category_id?: string | null
  payee: string
  memo?: string | null
  amount_minor: number
  start_date: string
  interval_count: number
  interval_unit: RecurrenceIntervalUnit
  end_date?: string | null
  existing_transaction_id?: string | null
}

export interface UpdateRecurringRuleInput {
  source_account_id: string
  destination_account_id?: string | null
  category_id?: string | null
  payee: string
  memo?: string | null
  amount_minor: number
  start_date: string
  interval_count: number
  interval_unit: RecurrenceIntervalUnit
  end_date?: string | null
  expected_revision: number
}

export interface RecurrencePreviewInput {
  start_date: string
  interval_count: number
  interval_unit: RecurrenceIntervalUnit
  count?: number
  end_date?: string | null
}

export interface RecurrencePreview {
  dates: string[]
}

export interface BlockedRecurringRule {
  recurring_transaction_id: string
  account_ids: string[]
}

export interface FailedRecurringRule {
  recurring_transaction_id: string
  code: string
  message: string
}

export interface RecurringMaterializationResult {
  generated_occurrence_count: number
  created_transaction_count: number
  blocked_rules: BlockedRecurringRule[]
  failed_rules: FailedRecurringRule[]
  has_more_due: boolean
}

export interface RecurringRuleSaveResult {
  recurring_transaction: RecurringRule
  materialization: RecurringMaterializationResult
}

export interface TransactionFilters {
  account_id?: string
  category_id?: string
  start_date?: string
  end_date?: string
  payee?: string
  search?: string
  dateRange?: { from: Date; to: Date }
  categoryIds?: string[]
  accountIds?: string[]
}

export interface Budget {
  id: string
  ledger_id: string
  category_id: string
  year: number
  month: number
  budgeted_minor: number
  activity_minor: number
  available_minor: number
  budgeted?: number
  activity?: number
  available?: number
  created_at: string
  updated_at: string
}

// --- Month Summary (from budget_get_month) ---

export interface MonthSummary {
  year: number
  month: number
  income_minor: number
  budgeted_minor: number
  activity_minor: number
  available_to_budget_minor: number
  overspent_minor: number
  not_budgeted_last_month_minor: number
  overspent_last_month_minor: number
  /** Sum of budget-impacting outflow activity in non-system categories. */
  total_outflows_minor: number
  /** Sum of available_minor across every category (visible and hidden). */
  total_balance_minor: number
  groups: GroupSummary[]
  hidden_categories_summary: HiddenCategoriesSummary
}

export interface GroupSummary {
  group_id: string
  group_name: string
  is_system: boolean
  is_hidden: boolean
  budgeted_minor: number
  activity_minor: number
  available_minor: number
  categories: CategoryBudgetSummary[]
}

export interface CategoryBudgetSummary {
  category_id: string
  category_name: string
  is_system: boolean
  is_hidden: boolean
  budgeted_minor: number
  activity_minor: number
  available_minor: number
}

export interface HiddenCategoriesSummary {
  count: number
  budgeted_minor?: number
  activity_minor?: number
  available_minor?: number
}

// --- Pagination ---

export interface PaginatedTransactions {
  transactions: Transaction[]
  pagination: {
    current_page: number
    total_pages: number
    total_count: number
    per_page: number
  }
}

// --- Transfer Result ---

export interface TransferResult {
  outflow_transaction: Transaction
  inflow_transaction: Transaction
  transfer_pair_id: string
  transfer_type: string
}

/**
 * Response shape for `transaction_update_transfer`. Carries both sides of the
 * transfer so optimistic updates can patch both in a single pass.
 */
export interface TransferUpdateResult {
  transaction: Transaction
  paired_transaction: Transaction | null
}

// --- Balance Details ---

export interface BalanceDetails {
  balance_minor: number
}

export interface CurrencyMetadata {
  code: string
  name: string
  symbol: string
  minor_unit: number
}

// --- Deletion Info ---

export interface CategoryDeletionInfo {
  transaction_count: number
  budget_assignment_count: number
  recurring_rule_count: number
  has_data_to_move: boolean
  can_delete: boolean
}

export interface CategoryGroupDeletionInfo {
  category_count: number
  visible_category_count: number
  hidden_category_count: number
  total_transaction_count: number
  can_delete: boolean
}

export interface AccountDeletionInfo {
  transaction_count: number
  paired_transaction_count: number
  recurring_rule_count: number
}

// --- Historical Budget ---

export interface HistoricalCalculation {
  calculation_type: string
  result_value: number
  calculated_amount?: number
  month_breakdown: { year: number; month: number; value: number }[]
}

export interface BulkBudgetResult {
  updated_count: number
  failed_count: number
  success?: boolean
  total_categories?: number
  successful_updates?: number
  failed_updates?: number
  calculation_type?: string
  target_period?: string
  results: {
    category_id: string
    category_name: string
    budgeted_minor?: number
    previous_amount?: number
    new_amount?: number
    calculation_metadata?: Record<string, unknown>
    success: boolean
    error?: string | null
  }[]
}

// --- Bulk Transaction Results ---

export interface BulkDeleteResult {
  deleted_count: number
  paired_deleted_count: number
  total_deleted: number
}

export interface BulkUpdateResult {
  success_count: number
  updated_transactions: Transaction[]
}

export interface ReconciliationResult {
  locked_count: number
}

/** Integer minor units from the Rust reconciliation summary. */
export interface ReconciliationSummary {
  /** Total of every cleared row, reconciled or not — compare to the statement balance. */
  cleared_balance_minor: number
  /** Cleared, not yet reconciled, non-generated rows that Reconcile will lock. */
  ready_to_lock_minor: number
  ready_to_lock_count: number
}

// --- App Info ---

export interface AppInfo {
  version: string
  environment: 'dev' | 'production'
  identifier: string
  data_dir: string
  db_path: string
}

export type BackupKind = 'manual' | 'automatic'

export interface BackupResult {
  path: string
  size_bytes: number
}

export interface BackupInfo {
  path: string
  ledger_name: string
  created_at: string
  app_version: string
  size_bytes: number
  kind: BackupKind
}

export interface StoragePaths {
  environment: 'dev' | 'production'
  data_dir: string
  db_path: string
  backup_dir: string
  export_dir: string
}

export interface CsvColumnMapping {
  date?: number | null
  payee?: number | null
  amount?: number | null
  inflow?: number | null
  outflow?: number | null
  memo?: number | null
  valid: boolean
}

export interface CsvCorrections {
  invalid_dates: number
  invalid_amounts: number
  empty_payees: number
  empty_rows?: number
}

export interface CsvPreviewRow {
  date: string
  payee: string
  memo: string
  amount_minor: number
}

export interface CsvPreviewResult {
  transactions: CsvPreviewRow[]
  total_count: number
  column_mapping: CsvColumnMapping
  corrections: CsvCorrections
}

export interface CsvImportResult {
  imported_count: number
  skipped_count: number
  corrected_count: number
  corrections: CsvCorrections
  import_id: string
  correction_summary?: string[]
  affected_months: Array<{ year: number; month: number }>
}

// --- Input Types ---

export interface CreateAccountInput {
  name: string
  account_type: AccountType
  transfer_category_id?: string
  opening_balance_minor?: number
}

export interface AccountForm {
  name: string
  account_type: AccountType
  transfer_category_id?: string
  balance: number
}

export interface CategoryGroupForm {
  name: string
  sort_order?: number
}

export interface CategoryForm {
  name: string
  group_id: string
  sort_order?: number
}

export interface TransactionForm {
  account_id: string
  to_account_id?: string
  category_id: string
  amount: number
  date: string
  payee: string
  memo?: string
}

export interface TransactionFilters {
  account_id?: string
  category_id?: string
  start_date?: string
  end_date?: string
  payee?: string
  search?: string
  dateRange?: { from: Date; to: Date }
  categoryIds?: string[]
  accountIds?: string[]
}

export interface CreateTransactionInput {
  account_id: string
  category_id?: string
  payee: string
  memo?: string
  amount_minor: number
  date: string
}

export interface CreateTransferInput {
  from_account_id: string
  to_account_id: string
  amount_minor: number
  date: string
  memo?: string
}

export interface UpdateTransactionInput {
  category_id?: string
  payee?: string
  memo?: string
  amount_minor?: number
  date?: string
  account_id?: string
}

export interface VisibilityChange {
  id: string
  type: 'category' | 'group' | 'category_group'
  is_hidden: boolean
}

export interface BudgetGroupSummary {
  id: string
  name: string
  sort_order: number
  totals: {
    budgeted: number
    activity: number
    available: number
  }
}

export interface MonthSummaryStats {
  income_this_month: number
  total_budgeted: number
  not_budgeted_last_month: number
  overspent_last_month: number
  available_to_budget?: number
}

export interface BudgetCategoryRow {
  category: Category | null
  budget: Budget | null
  group_name: string
}

export interface BudgetSummary {
  month: number
  year: number
  total_budgeted: number
  total_outflows: number
  total_balance: number
  available_to_budget?: number
  categories: BudgetCategoryRow[]
  groups?: BudgetGroupSummary[]
  summary_stats?: MonthSummaryStats
  hidden_categories_summary?: HiddenCategoriesSummary
}

export interface MultiMonthBudgetSummary {
  months: BudgetSummary[]
  start_year: number
  start_month: number
  month_count: number
}

export interface HiddenCategoriesSummary {
  totals?: {
    budgeted: number
    activity: number
    available: number
  }
  count: number
  budgeted_minor?: number
  activity_minor?: number
  available_minor?: number
}

export interface BudgetUpdateResponse {
  budget: Budget
  available_to_budget?: number
  total_outflows?: number
  total_balance?: number
  monthly_stats?: {
    income_this_month: number
    total_budgeted: number
    not_budgeted_last_month: number
    overspent_last_month: number
  }
}

// --- Automated loan interest ---

/**
 * The v1 loan-interest engine uses a calendar-month opening balance and
 * Actual/365 day-count convention. Rates are persisted as integer micropct
 * values (4.85% is 4_850_000) so the UI never has to round a rate before it
 * reaches the native layer.
 */
export type LoanInterestMethod = 'monthly_opening_actual_365'

export interface LoanInterestSettings {
  account_id: string
  ledger_id: string
  method: LoanInterestMethod | string
  accrual_start_date: string
  payee: string
  enabled: boolean
  created_at: string
  updated_at: string
}

export interface LoanInterestRate {
  account_id: string
  effective_date: string
  annual_rate_micropct: number
  created_at: string
  updated_at: string
}

export interface LoanInterestPosting {
  id: string
  account_id: string
  ledger_id: string
  year: number
  month: number
  period_start: string
  period_end: string
  opening_balance_minor: number
  interest_amount_minor: number
  calculation_json: string
  calculation_version: number
  transaction_id: string | null
  created_at: string
  updated_at: string
}

export interface LoanInterestSegment {
  period_start: string
  period_end: string
  days: number
  annual_rate_micropct: number
}

export interface LoanInterestCalculationBreakdown {
  year: number
  month: number
  period_start: string
  period_end: string
  opening_balance_minor: number
  debt_magnitude_minor: number
  days_in_period: number
  interest_amount_minor: number
  calculation_version: number
  segments: LoanInterestSegment[]
}

export interface LoanInterestProjection {
  account_id: string
  year: number
  month: number
  opening_balance_minor: number
  interest_amount_minor: number
  calculation: LoanInterestCalculationBreakdown
}

export interface LoanInterestDetails {
  settings: LoanInterestSettings | null
  rates: LoanInterestRate[]
  postings: LoanInterestPosting[]
}

export interface LoanInterestRecalculationItem {
  year: number
  month: number
  old_interest_amount_minor: number | null
  new_interest_amount_minor: number
  old_opening_balance_minor: number | null
  new_opening_balance_minor: number
  mutable: boolean
  blocked_reason: string | null
}

export interface LoanInterestRecalculationPreview {
  account_id: string
  items: LoanInterestRecalculationItem[]
  has_changes: boolean
}

export interface LoanInterestMaterializationAccountResult {
  account_id: string
  created_posting_count: number
  created_count: number
  updated_count: number
  skipped_count: number
  failed: string | null
  has_more_due: boolean
  postings: LoanInterestPosting[]
}

export interface CreateLoanInterestSettingsInput {
  account_id: string
  accrual_start_date: string
  payee: string
  enabled?: boolean
  initial_rate_micropct: number
}

export interface LoanInterestConfigurationPreview {
  account_id: string
  ledger_id: string
  method: LoanInterestMethod | string
  accrual_start_date: string
  annual_rate_micropct: number
  projections: LoanInterestProjection[]
  completed_month_count: number
  total_completed_interest_minor: number
  first_opening_balance_minor: number
  current_projection: LoanInterestProjection
}

export interface UpdateLoanInterestSettingsInput {
  accrual_start_date?: string
  payee?: string
  enabled?: boolean
}

export interface AddLoanInterestRateInput {
  account_id: string
  effective_date: string
  annual_rate_micropct: number
}

export interface CreateLoanStatementAdjustmentInput {
  account_id: string
  statement_date: string
  target_balance_minor: number
}

export interface LoanInterestRateChangePreview {
  account_id: string
  effective_date: string
  annual_rate_micropct: number
  affected_periods: LoanInterestProjection[]
  current_projection: LoanInterestProjection | null
  recalculates_through: string | null
  reconciled_period_count: number
}

export interface LoanInterestRefreshResult {
  account_id: string
  affected_periods: LoanInterestProjection[]
  created_posting_count: number
  updated_posting_count: number
  skipped_reconciled_count: number
}

export interface LoanInterestMaterializationResult {
  generated_posting_count: number
  created_transaction_count: number
  updated_transaction_count: number
  skipped_reconciled_count: number
  has_more_due: boolean
  failures: Array<{
    account_id: string
    message: string
  }>
  affected_periods: LoanInterestProjection[]
}

export interface LoanInterestMatchStatementResult {
  transaction: Transaction | null
  adjustment_amount_minor: number
}

// --- YNAB Import ---

export interface YnabParsedAccount {
  name: string
  detected_type: 'cash' | 'credit' | 'loan' | 'tracking'
  confidence: 'high' | 'medium' | 'low'
}

export interface YnabParsedCategoryGroup {
  name: string
  is_hidden: boolean
}

export interface YnabParsedCategory {
  name: string
  group_name: string
  is_hidden: boolean
}

export interface YnabParsedBudget {
  category_group: string
  category: string
  year: number
  month: number
  budgeted_minor: number
}

export interface YnabParsedTransaction {
  row_number: number
  account: string
  date: string
  payee: string
  category_group: string
  category: string
  memo: string
  amount_minor: number
  is_transfer: boolean
  is_starting_balance: boolean
  is_inflow: boolean
  transfer_to_account?: string
}

export interface YnabTransferPair {
  outflow: YnabParsedTransaction
  inflow: YnabParsedTransaction
}

export interface YnabParseError {
  row_number: number
  error: string
}

export interface YnabParseStats {
  total_rows: number
  error_count: number
}

export interface YnabTransferStats {
  total_transfers: number
  matched_pairs: number
  unmatched: number
}

export interface YnabParseResult {
  accounts: YnabParsedAccount[]
  category_groups: YnabParsedCategoryGroup[]
  categories: YnabParsedCategory[]
  budgets: YnabParsedBudget[]
  transactions: {
    regular: YnabParsedTransaction[]
    transfers: YnabTransferPair[]
    unmatched_transfers: YnabParsedTransaction[]
    starting_balances: YnabParsedTransaction[]
  }
  errors: {
    register: YnabParseError[]
    plan: YnabParseError[]
  }
  stats: {
    register: YnabParseStats
    plan: YnabParseStats
    transfers: YnabTransferStats
  }
}

export interface YnabAccountConfig {
  name: string
  type: 'cash' | 'credit' | 'loan' | 'tracking'
  transfer_category_key?: string
}

export interface YnabImportExecuteRequest {
  ledger_id: string
  category_groups: Array<{ name: string; is_hidden: boolean }>
  categories: Array<{ name: string; group_name: string; is_hidden: boolean }>
  accounts: YnabAccountConfig[]
  transactions: YnabParsedTransaction[]
  starting_balances: YnabParsedTransaction[]
  transfer_transactions: YnabParsedTransaction[]
  budgets: YnabParsedBudget[]
}

export interface YnabImportExecuteResult {
  success: boolean
  ledger_id?: string
  stats?: {
    accounts_created: number
    category_groups_created: number
    categories_created: number
    transactions_created: number
    budgets_created: number
  }
  errors?: string[]
  affected_months?: Array<{ year: number; month: number }>
}

export interface McpStatus {
  enabled: boolean
  state: 'off' | 'running' | 'error'
  port: number
  endpoint_url: string
  error: string | null
  last_request_at: string | null
}
