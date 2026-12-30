use serde::{Deserialize, Serialize};

// --- App updates ---

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppUpdateMetadataDto {
    pub latest_version: String,
    pub released_at: String,
    pub severity: String,
    pub title: String,
    pub summary: String,
    pub changelog_url: Option<String>,
    pub download_url: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct AppUpdateStatusDto {
    pub status: String,
    pub current_version: String,
    pub latest_version: Option<String>,
    pub released_at: Option<String>,
    pub severity: Option<String>,
    pub title: Option<String>,
    pub summary: Option<String>,
    pub changelog_url: Option<String>,
    pub download_url: Option<String>,
    pub message: Option<String>,
}

// --- Ledger ---

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LedgerDto {
    pub id: String,
    pub name: String,
    pub description: Option<String>,
    pub currency: String,
    pub currency_name: String,
    pub currency_symbol: String,
    pub currency_minor_unit: u32,
    pub demo: bool,
    pub date_format: String,
    pub number_format: String,
    pub setup_status: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LedgerSetupMethod {
    Template,
    Ynab,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LedgerStatsDto {
    pub ledger_id: String,
    pub account_count: i64,
    pub transaction_count: i64,
    pub category_count: i64,
    pub last_transaction_date: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CreateLedgerInput {
    pub name: String,
    pub description: Option<String>,
    pub currency: Option<String>,
    pub date_format: Option<String>,
    pub number_format: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CurrencyDto {
    pub code: String,
    pub name: String,
    pub symbol: String,
    pub minor_unit: u32,
}

// --- Category Group ---

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CategoryGroupDto {
    pub id: String,
    pub ledger_id: String,
    pub name: String,
    pub sort_order: i32,
    pub is_hidden: bool,
    pub is_system_category_group: bool,
    pub categories: Option<Vec<CategoryDto>>,
    pub created_at: String,
    pub updated_at: String,
}

// --- Category ---

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CategoryDto {
    pub id: String,
    pub ledger_id: String,
    pub group_id: String,
    pub name: String,
    pub sort_order: i32,
    pub is_hidden: bool,
    pub is_system_category: bool,
    /// Stable key for built-in categories (see `SystemCategory`); `None` for user categories.
    #[serde(default)]
    pub system_key: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

// --- Account ---

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AccountDto {
    pub id: String,
    pub ledger_id: String,
    pub name: String,
    pub account_type: String,
    pub closed_at: Option<String>,
    pub transfer_category_id: Option<String>,
    pub current_balance_minor: Option<i64>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct AccountDeletionInfoDto {
    pub transaction_count: i64,
    pub paired_transaction_count: i64,
    pub recurring_rule_count: i64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CreateAccountInput {
    pub name: String,
    pub account_type: String,
    pub transfer_category_id: Option<String>,
    pub opening_balance_minor: Option<i64>,
}

// --- Transaction ---

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TransactionDto {
    pub id: String,
    pub ledger_id: String,
    pub account_id: String,
    pub category_id: Option<String>,
    pub category_has_value: bool,
    pub payee: String,
    pub memo: Option<String>,
    pub amount_minor: i64,
    pub date: String,
    pub transfer_pair_id: Option<String>,
    pub transfer_account_id: Option<String>,
    pub transfer_type: Option<String>,
    pub budget_impact: bool,
    pub running_balance_minor: i64,
    pub import_id: Option<String>,
    pub recurring_occurrence_id: Option<String>,
    pub cleared_at: Option<String>,
    pub reconciled_at: Option<String>,
    pub account_name: Option<String>,
    pub category_display: Option<String>,
    pub display_payee: Option<String>,
    pub account_is_closed: Option<bool>,
    pub transfer_account_name: Option<String>,
    pub transfer_account_is_closed: Option<bool>,
    /// Set when this transaction is owned by the automated loan-interest
    /// materializer.  These are joined from the provenance tables rather than
    /// inferred from the payee so the protection also works in All Accounts.
    pub loan_interest_posting_id: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PayeeSuggestionDto {
    pub payee: String,
    pub last_used_on: String,
    pub transaction_count: i64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CreateTransactionInput {
    pub account_id: String,
    pub category_id: Option<String>,
    pub payee: String,
    pub memo: Option<String>,
    pub amount_minor: i64,
    pub date: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct UpdateTransactionInput {
    pub category_id: Option<String>,
    pub payee: Option<String>,
    pub memo: Option<String>,
    pub amount_minor: Option<i64>,
    pub date: Option<String>,
    pub account_id: Option<String>,
}

// --- Budget ---

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BudgetDto {
    pub id: String,
    pub ledger_id: String,
    pub category_id: String,
    pub year: i32,
    pub month: i32,
    pub budgeted_minor: i64,
    pub activity_minor: i64,
    pub available_minor: i64,
    pub created_at: String,
    pub updated_at: String,
}

// --- Transfer ---

#[derive(Debug, Clone, Deserialize)]
pub struct CreateTransferInput {
    pub from_account_id: String,
    pub to_account_id: String,
    pub amount_minor: i64,
    pub date: String,
    pub memo: Option<String>,
}

// --- Recurring Transactions ---

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RecurringRuleDto {
    pub id: String,
    pub ledger_id: String,
    pub rule_kind: String,
    pub source_account_id: String,
    pub destination_account_id: Option<String>,
    pub category_id: Option<String>,
    pub payee: String,
    pub memo: Option<String>,
    pub amount_minor: i64,
    pub start_date: String,
    pub next_date: String,
    pub interval_count: i64,
    pub interval_unit: String,
    pub anchor_day: i64,
    pub anchor_is_month_end: bool,
    /// Last date an occurrence may fall on (inclusive); None runs forever.
    pub end_date: Option<String>,
    pub stopped_at: Option<String>,
    pub revision: i64,
    pub source_account_name: Option<String>,
    pub destination_account_name: Option<String>,
    pub category_display: Option<String>,
    pub source_account_is_closed: Option<bool>,
    pub destination_account_is_closed: Option<bool>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RecurringOccurrenceDto {
    pub id: String,
    pub ledger_id: String,
    pub recurring_transaction_id: String,
    pub scheduled_date: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CreateRecurringRuleInput {
    pub rule_kind: String,
    pub source_account_id: String,
    pub destination_account_id: Option<String>,
    pub category_id: Option<String>,
    pub payee: String,
    pub memo: Option<String>,
    pub amount_minor: i64,
    pub start_date: String,
    pub interval_count: i64,
    pub interval_unit: String,
    #[serde(default)]
    pub end_date: Option<String>,
    pub existing_transaction_id: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct UpdateRecurringRuleInput {
    pub source_account_id: String,
    pub destination_account_id: Option<String>,
    pub category_id: Option<String>,
    pub payee: String,
    pub memo: Option<String>,
    pub amount_minor: i64,
    pub start_date: String,
    pub interval_count: i64,
    pub interval_unit: String,
    #[serde(default)]
    pub end_date: Option<String>,
    pub expected_revision: i64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct RecurrencePreviewInput {
    pub start_date: String,
    pub interval_count: i64,
    pub interval_unit: String,
    pub count: Option<i64>,
    #[serde(default)]
    pub end_date: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct RecurrencePreviewDto {
    pub dates: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BlockedRecurringRuleDto {
    pub recurring_transaction_id: String,
    pub account_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FailedRecurringRuleDto {
    pub recurring_transaction_id: String,
    pub code: String,
    pub message: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct RecurringMaterializationResultDto {
    pub generated_occurrence_count: i64,
    pub created_transaction_count: i64,
    pub blocked_rules: Vec<BlockedRecurringRuleDto>,
    pub failed_rules: Vec<FailedRecurringRuleDto>,
    pub has_more_due: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct RecurringRuleSaveResultDto {
    pub recurring_transaction: RecurringRuleDto,
    pub materialization: RecurringMaterializationResultDto,
}

// --- Transfer Result ---

#[derive(Debug, Clone, Serialize)]
pub struct TransferResultDto {
    pub outflow_transaction: TransactionDto,
    pub inflow_transaction: TransactionDto,
    pub transfer_pair_id: String,
    pub transfer_type: String,
}

/// Transfer update response matching Rails { transaction, paired_transaction } shape.
/// Distinct from TransferResultDto which uses outflow/inflow naming for creation.
#[derive(Debug, Clone, Serialize)]
pub struct TransferUpdateResultDto {
    pub transaction: TransactionDto,
    pub paired_transaction: Option<TransactionDto>,
}

// --- Ledger Update ---

#[derive(Debug, Clone, Deserialize)]
pub struct UpdateLedgerPreferencesInput {
    pub name: Option<String>,
    pub description: Option<String>,
    pub currency: Option<String>,
    pub date_format: Option<String>,
    pub number_format: Option<String>,
}

// --- Account Update ---

#[derive(Debug, Clone, Deserialize)]
pub struct UpdateAccountInput {
    pub name: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct BalanceDetailsDto {
    pub balance_minor: i64,
}

// --- Category Group Update ---

#[derive(Debug, Clone, Deserialize)]
pub struct UpdateCategoryGroupInput {
    pub name: Option<String>,
    pub sort_order: Option<i32>,
    pub is_hidden: Option<bool>,
}

// --- Category Update ---

#[derive(Debug, Clone, Deserialize)]
pub struct UpdateCategoryInput {
    pub name: Option<String>,
    pub group_id: Option<String>,
    pub sort_order: Option<i32>,
    pub is_hidden: Option<bool>,
}

// --- Category Deletion Info ---

#[derive(Debug, Clone, Serialize)]
pub struct CategoryDeletionInfoDto {
    pub transaction_count: i64,
    pub budget_assignment_count: i64,
    pub recurring_rule_count: i64,
    pub has_data_to_move: bool,
    pub can_delete: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct CategoryGroupDeletionInfoDto {
    pub category_count: i64,
    pub visible_category_count: i64,
    pub hidden_category_count: i64,
    pub total_transaction_count: i64,
    pub can_delete: bool,
}

// --- Visibility ---

#[derive(Debug, Clone, Deserialize)]
pub struct VisibilityChange {
    pub id: String,
    #[serde(rename = "type")]
    pub item_type: String, // "category" or "category_group"
    pub is_hidden: bool,
}

// --- Transaction Bulk ---

#[derive(Debug, Clone, Deserialize)]
pub struct BulkTransactionUpdateInput {
    pub transaction_ids: Vec<String>,
    pub category_id: Option<String>,
    pub account_id: Option<String>,
    pub payee: Option<String>,
    pub memo: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct ReconciliationResultDto {
    pub locked_count: i64,
}

/// Cleared-balance snapshot used to reconcile against a bank statement.
/// `cleared_balance_minor` is the total of every cleared row (reconciled or
/// not), which is what a statement closing balance should match.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ReconciliationSummaryDto {
    pub cleared_balance_minor: i64,
    pub ready_to_lock_minor: i64,
    pub ready_to_lock_count: i64,
}

// --- Transaction List Filters ---

#[derive(Debug, Clone, Deserialize)]
pub struct TransactionListFilters {
    pub account_id: Option<String>,
    pub category_id: Option<String>,
    pub search: Option<String>,
    pub page: Option<i64>,
    pub per_page: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct PaginatedTransactionsDto {
    pub transactions: Vec<TransactionDto>,
    pub pagination: PaginationDto,
}

#[derive(Debug, Clone, Serialize)]
pub struct PaginationDto {
    pub current_page: i64,
    pub total_pages: i64,
    pub total_count: i64,
    pub per_page: i64,
}

// --- Budget Month Range ---

#[derive(Debug, Clone, Deserialize)]
pub struct MonthRangeInput {
    pub start_year: i32,
    pub start_month: i32,
    pub end_year: i32,
    pub end_month: i32,
}

// --- Historical Budget Calculation ---

#[derive(Debug, Clone, Serialize)]
pub struct HistoricalCalculationDto {
    pub calculation_type: String,
    pub result_value: i64,
    pub month_breakdown: Vec<MonthBreakdownEntry>,
}

#[derive(Debug, Clone, Serialize)]
pub struct MonthBreakdownEntry {
    pub year: i32,
    pub month: i32,
    pub value: i64,
}

// --- Bulk Budget Result ---

#[derive(Debug, Clone, Serialize)]
pub struct BulkBudgetResultDto {
    pub updated_count: i64,
    pub failed_count: i64,
    pub results: Vec<BulkBudgetResultEntry>,
}

#[derive(Debug, Clone, Serialize)]
pub struct BulkBudgetResultEntry {
    pub category_id: String,
    pub category_name: String,
    pub budgeted_minor: i64,
    pub success: bool,
    pub error: Option<String>,
}

// --- Bulk Delete Result ---

#[derive(Debug, Clone, Serialize)]
pub struct BulkDeleteResultDto {
    pub deleted_count: i64,
    pub paired_deleted_count: i64,
    pub total_deleted: i64,
}

// --- Bulk Update Result ---

#[derive(Debug, Clone, Serialize)]
pub struct BulkUpdateResultDto {
    pub success_count: i64,
    pub updated_transactions: Vec<TransactionDto>,
}

// --- App Info ---

#[derive(Debug, Clone, Serialize)]
pub struct AppInfoDto {
    pub version: String,
    pub environment: String,
    pub identifier: String,
    pub data_dir: String,
    pub db_path: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct StoragePathsDto {
    pub environment: String,
    pub data_dir: String,
    pub db_path: String,
    pub backup_dir: String,
    pub export_dir: String,
}

// --- Automated loan interest ---

/// Persisted settings for the v1 monthly-opening-balance loan calculator.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LoanInterestSettingsDto {
    pub account_id: String,
    pub ledger_id: String,
    pub method: String,
    pub accrual_start_date: String,
    pub payee: String,
    pub enabled: bool,
    pub created_at: String,
    pub updated_at: String,
}

/// Singular alias retained for command/domain code that refers to one setting.
pub type LoanInterestSettingDto = LoanInterestSettingsDto;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LoanInterestRateDto {
    pub account_id: String,
    pub effective_date: String,
    pub annual_rate_micropct: i64,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LoanInterestPostingDto {
    pub id: String,
    pub account_id: String,
    pub ledger_id: String,
    pub year: i32,
    pub month: i32,
    pub period_start: String,
    pub period_end: String,
    pub opening_balance_minor: i64,
    pub interest_amount_minor: i64,
    pub calculation_json: String,
    pub calculation_version: i32,
    pub transaction_id: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LoanInterestSegmentDto {
    pub period_start: String,
    pub period_end: String,
    pub days: i64,
    pub annual_rate_micropct: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LoanInterestCalculationBreakdownDto {
    pub year: i32,
    pub month: i32,
    pub period_start: String,
    pub period_end: String,
    pub opening_balance_minor: i64,
    pub debt_magnitude_minor: i64,
    pub days_in_period: i64,
    pub interest_amount_minor: i64,
    pub calculation_version: i32,
    pub segments: Vec<LoanInterestSegmentDto>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LoanInterestProjectionDto {
    pub account_id: String,
    pub year: i32,
    pub month: i32,
    pub opening_balance_minor: i64,
    pub interest_amount_minor: i64,
    pub calculation: LoanInterestCalculationBreakdownDto,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CreateLoanInterestSettingsInput {
    pub account_id: String,
    pub accrual_start_date: String,
    pub payee: String,
    pub enabled: Option<bool>,
    pub initial_rate_micropct: i64,
}

/// A read-only activation preview. It uses the same monthly calculation and
/// opening-balance rules as materialization, but never creates settings,
/// postings, or transactions.
#[derive(Debug, Clone, Serialize)]
pub struct LoanInterestConfigurationPreviewDto {
    pub account_id: String,
    pub ledger_id: String,
    pub method: String,
    pub accrual_start_date: String,
    pub annual_rate_micropct: i64,
    pub projections: Vec<LoanInterestProjectionDto>,
    pub completed_month_count: i64,
    pub total_completed_interest_minor: i64,
    pub first_opening_balance_minor: i64,
    pub current_projection: LoanInterestProjectionDto,
}

#[derive(Debug, Clone, Deserialize)]
pub struct UpdateLoanInterestSettingsInput {
    pub accrual_start_date: Option<String>,
    pub payee: Option<String>,
    pub enabled: Option<bool>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct AddLoanInterestRateInput {
    pub account_id: String,
    pub effective_date: String,
    pub annual_rate_micropct: i64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CreateLoanStatementAdjustmentInput {
    pub account_id: String,
    pub statement_date: String,
    pub target_balance_minor: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct LoanInterestRecalculationItemDto {
    pub year: i32,
    pub month: i32,
    pub old_interest_amount_minor: Option<i64>,
    pub new_interest_amount_minor: i64,
    pub old_opening_balance_minor: Option<i64>,
    pub new_opening_balance_minor: i64,
    pub mutable: bool,
    pub blocked_reason: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct LoanInterestRecalculationPreviewDto {
    pub account_id: String,
    pub items: Vec<LoanInterestRecalculationItemDto>,
    pub has_changes: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct LoanInterestMaterializationResultDto {
    pub account_id: String,
    pub created_posting_count: i64,
    pub created_count: i64,
    pub updated_count: i64,
    pub skipped_count: i64,
    pub failed: Option<String>,
    pub has_more_due: bool,
    pub postings: Vec<LoanInterestPostingDto>,
}

#[derive(Debug, Clone, Serialize)]
pub struct LoanInterestDetailsDto {
    pub settings: Option<LoanInterestSettingsDto>,
    pub rates: Vec<LoanInterestRateDto>,
    pub postings: Vec<LoanInterestPostingDto>,
}

#[derive(Debug, Clone, Serialize)]
pub struct LoanInterestRateChangePreviewDto {
    pub account_id: String,
    pub effective_date: String,
    pub annual_rate_micropct: i64,
    pub affected_periods: Vec<LoanInterestProjectionDto>,
    /// The current month's hypothetical projection. This remains available
    /// even when the rate takes effect in the current month and no completed
    /// posting is affected.
    pub current_projection: Option<LoanInterestProjectionDto>,
    pub recalculates_through: Option<String>,
    pub reconciled_period_count: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct LoanInterestRefreshResultDto {
    pub account_id: String,
    pub affected_periods: Vec<LoanInterestProjectionDto>,
    pub created_posting_count: i64,
    pub updated_posting_count: i64,
    pub skipped_reconciled_count: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct LoanInterestMaterializationFailureDto {
    pub account_id: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct LoanInterestMaterializationSummaryDto {
    pub generated_posting_count: i64,
    pub created_transaction_count: i64,
    pub updated_transaction_count: i64,
    pub skipped_reconciled_count: i64,
    pub has_more_due: bool,
    pub failures: Vec<LoanInterestMaterializationFailureDto>,
    pub affected_periods: Vec<LoanInterestProjectionDto>,
}

#[derive(Debug, Clone, Serialize)]
pub struct LoanStatementAdjustmentResultDto {
    pub transaction: Option<TransactionDto>,
    pub adjustment_amount_minor: i64,
}
