/**
 * Desktop API layer — thin wrapper around Tauri invoke().
 * Replaces the web apiClient for desktop builds.
 */

import { nativeApi } from '@/native'
import { assertArray, assertObject, assertStringField } from '@/native/validation'
import type {
  Ledger, Account, Category, CategoryGroup, Transaction,
  MonthSummary, PaginatedTransactions, TransferResult, TransferUpdateResult,
  BalanceDetails, AccountDeletionInfo, CategoryDeletionInfo, CategoryGroupDeletionInfo,
  HistoricalCalculation, BulkBudgetResult, BulkDeleteResult, BulkUpdateResult,
  Budget, AppInfo, StoragePaths,
  BackupInfo, BackupResult,
  AppUpdateStatus,
  CsvImportResult, CsvPreviewResult,
  CreateAccountInput, CreateTransactionInput, CreateTransferInput, UpdateTransactionInput,
  VisibilityChange,
  CurrencyMetadata, LedgerStats, PayeeSuggestion,
  ReconciliationResult,
  ReconciliationSummary,
  CreateRecurringRuleInput, RecurrencePreview, RecurrencePreviewInput,
  RecurringMaterializationResult, RecurringRule, RecurringRuleSaveResult,
  UpdateRecurringRuleInput,
  LoanInterestDetails, LoanInterestSettings, LoanInterestRate,
  LoanInterestProjection, LoanInterestPosting,
  LoanInterestConfigurationPreview,
  LoanInterestRecalculationPreview, LoanInterestMaterializationAccountResult,
  LoanInterestRefreshResult, LoanInterestRateChangePreview,
  LoanInterestMaterializationResult,
  LoanInterestMatchStatementResult,
  CreateLoanInterestSettingsInput, UpdateLoanInterestSettingsInput,
  AddLoanInterestRateInput, CreateLoanStatementAdjustmentInput,
  McpStatus,
} from '@/types'

type ResponseValidator = (value: unknown) => void

async function invokeCommand<T>(
  command: string,
  args?: Record<string, unknown>,
  validate?: ResponseValidator,
): Promise<T> {
  const value = await nativeApi.invoke<T>(command, args)
  validate?.(value)
  return value
}

function validateLedger(value: unknown): void {
  assertObject(value, 'ledger')
  assertStringField(value, 'id', 'ledger')
  assertStringField(value, 'name', 'ledger')
  assertStringField(value, 'currency', 'ledger')
  assertStringField(value, 'setup_status', 'ledger')
  if (value.setup_status !== 'ready' && value.setup_status !== 'ynab_import_pending') {
    throw new Error('ledger response has an invalid setup_status.')
  }
}

function validateLedgerList(value: unknown): void {
  assertArray(value, 'ledger_list')
  value.forEach(validateLedger)
}

function validateAppInfo(value: unknown): void {
  assertObject(value, 'app_get_info')
  assertStringField(value, 'version', 'app_get_info')
  assertStringField(value, 'environment', 'app_get_info')
  assertStringField(value, 'identifier', 'app_get_info')
}

function validateLicenseText(value: unknown): void {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error('app_get_license response is missing the license text.')
  }
}

function validateMonthSummary(value: unknown): void {
  assertObject(value, 'budget_get_month')
  if (typeof value.year !== 'number' || typeof value.month !== 'number') {
    throw new Error('budget_get_month response is missing numeric year/month.')
  }
  if (!Array.isArray(value.groups)) {
    throw new Error('budget_get_month response is missing groups array.')
  }
}

function validatePaginatedTransactions(value: unknown): void {
  assertObject(value, 'transaction_list')
  if (!Array.isArray(value.transactions)) {
    throw new Error('transaction_list response is missing transactions array.')
  }
  assertObject(value.pagination, 'transaction_list.pagination')
}

// --- App ---

export async function appGetInfo(): Promise<AppInfo> {
  return invokeCommand('app_get_info', undefined, validateAppInfo)
}

export async function appGetLicense(): Promise<string> {
  return invokeCommand('app_get_license', undefined, validateLicenseText)
}

export async function appCheckForUpdates(): Promise<AppUpdateStatus> {
  return invokeCommand('app_check_for_updates')
}

export async function appGetStoragePaths(): Promise<StoragePaths> {
  return invokeCommand('app_get_storage_paths')
}

export async function appResetLocalData(): Promise<void> {
  return invokeCommand('app_reset_local_data')
}

export async function appBackupNow(ledgerName?: string): Promise<BackupResult> {
  return invokeCommand('app_backup_now', { ledgerName })
}

export async function appRestoreFromBackup(backupPath: string): Promise<void> {
  return invokeCommand('app_restore_from_backup', { backupPath })
}

export async function appListBackups(): Promise<BackupInfo[]> {
  return invokeCommand('app_list_backups')
}

export async function appDeleteBackup(backupPath: string): Promise<void> {
  return invokeCommand('app_delete_backup', { backupPath })
}

export async function appExportData(ledgerId: string, exportDir?: string): Promise<string> {
  return invokeCommand('app_export_data', { ledgerId, exportDir })
}

export async function appExportTransactionsCsv(ledgerId: string, exportDir?: string): Promise<string> {
  return invokeCommand('app_export_transactions_csv', { ledgerId, exportDir })
}

function validateMcpStatus(value: unknown): void {
  assertObject(value, 'mcp_status')
  assertStringField(value, 'state', 'mcp_status')
  assertStringField(value, 'endpoint_url', 'mcp_status')
}

export async function mcpStatus(): Promise<McpStatus> {
  return invokeCommand('mcp_status', undefined, validateMcpStatus)
}

export async function mcpSetEnabled(enabled: boolean): Promise<McpStatus> {
  return invokeCommand('mcp_set_enabled', { enabled }, validateMcpStatus)
}

export async function mcpGetToken(): Promise<string | null> {
  return invokeCommand('mcp_get_token')
}

export async function mcpRotateToken(): Promise<string> {
  return invokeCommand('mcp_rotate_token')
}

// --- Ledgers ---

export async function ledgerList(): Promise<Ledger[]> {
  return invokeCommand('ledger_list', undefined, validateLedgerList)
}

export async function ledgerStatsList(): Promise<LedgerStats[]> {
  return invokeCommand('ledger_stats_list')
}

export async function currencyList(): Promise<CurrencyMetadata[]> {
  return invokeCommand('currency_list')
}

export async function ledgerCreate(input: { name: string; description?: string; currency?: string; date_format?: string; number_format?: string }, setupMethod: 'template' | 'ynab'): Promise<Ledger> {
  return invokeCommand('ledger_create', { input, setupMethod }, validateLedger)
}

export async function ledgerCreateSample(input: { name: string; description?: string; currency?: string; date_format?: string; number_format?: string }): Promise<Ledger> {
  return invokeCommand('ledger_create_sample', { input }, validateLedger)
}

export async function ledgerGet(id: string): Promise<Ledger> {
  return invokeCommand('ledger_get', { id }, validateLedger)
}

export async function ledgerUpdatePreferences(id: string, input: Partial<{ name: string; description: string; currency: string; date_format: string; number_format: string }>): Promise<Ledger> {
  return invokeCommand('ledger_update_preferences', { id, input })
}

export async function ledgerDelete(id: string): Promise<void> {
  return invokeCommand('ledger_delete', { id })
}

// --- Accounts ---

export async function accountList(ledgerId: string): Promise<Account[]> {
  return invokeCommand('account_list', { ledgerId })
}

export async function accountGet(id: string): Promise<Account> {
  return invokeCommand('account_get', { id })
}

export async function accountCreate(ledgerId: string, input: CreateAccountInput): Promise<Account> {
  return invokeCommand('account_create', { ledgerId, input })
}

export async function accountUpdate(id: string, input: { name?: string }): Promise<Account> {
  return invokeCommand('account_update', { id, input })
}

export async function accountClose(id: string): Promise<Account> {
  return invokeCommand('account_close', { id })
}

export async function accountReopen(id: string): Promise<Account> {
  return invokeCommand('account_reopen', { id })
}

export async function accountBalanceDetails(id: string): Promise<BalanceDetails> {
  return invokeCommand('account_balance_details', { id })
}

export async function accountDeletionInfo(id: string): Promise<AccountDeletionInfo> {
  return invokeCommand('account_deletion_info', { id })
}

export async function accountDelete(id: string): Promise<void> {
  return invokeCommand('account_delete', { id })
}

// --- Category Groups ---

export async function categoryGroupList(ledgerId: string): Promise<CategoryGroup[]> {
  return invokeCommand('category_group_list', { ledgerId })
}

export async function categoryGroupCreate(ledgerId: string, name: string): Promise<CategoryGroup> {
  return invokeCommand('category_group_create', { ledgerId, name })
}

export async function categoryGroupUpdate(id: string, input: { name?: string; sort_order?: number; is_hidden?: boolean }): Promise<CategoryGroup> {
  return invokeCommand('category_group_update', { id, input })
}

export async function categoryGroupDelete(id: string, reassignToGroupId?: string | null): Promise<void> {
  return invokeCommand('category_group_delete', { id, reassignToGroupId: reassignToGroupId ?? null })
}

export async function categoryGroupReorderCategories(groupId: string, categoryIds: string[]): Promise<void> {
  return invokeCommand('category_group_reorder_categories', { groupId, categoryIds })
}

export async function categoryGroupBatchUpdateSortOrders(updates: { id: string; sort_order: number }[]): Promise<number> {
  return invokeCommand('category_group_batch_update_sort_orders', { updates })
}

export async function categoryGroupDeletionInfo(id: string): Promise<CategoryGroupDeletionInfo> {
  return invokeCommand('category_group_deletion_info', { id })
}

// --- Categories ---

export async function categoryList(ledgerId: string): Promise<Category[]> {
  return invokeCommand('category_list', { ledgerId })
}

export async function categoryCreate(ledgerId: string, groupId: string, name: string): Promise<Category> {
  return invokeCommand('category_create', { ledgerId, groupId, name })
}

export async function categoryUpdate(id: string, input: { name?: string; group_id?: string; sort_order?: number; is_hidden?: boolean }): Promise<Category> {
  return invokeCommand('category_update', { id, input })
}

export async function categoryDelete(id: string, reassignToCategoryId?: string | null): Promise<void> {
  return invokeCommand('category_delete', { id, reassignToCategoryId: reassignToCategoryId ?? null })
}

export async function categorySetHidden(id: string, isHidden: boolean): Promise<Category> {
  return invokeCommand('category_set_hidden', { id, isHidden })
}

export async function categoryVisibilityBulk(changes: VisibilityChange[]): Promise<number> {
  return invokeCommand('category_visibility_bulk', { changes })
}

export async function categoryDeletionInfo(id: string): Promise<CategoryDeletionInfo> {
  return invokeCommand('category_deletion_info', { id })
}

// --- Transactions ---

export async function transactionList(
  ledgerId: string,
  accountId?: string,
  categoryId?: string,
  search?: string,
  page?: number,
  perPage?: number,
): Promise<PaginatedTransactions> {
  return invokeCommand('transaction_list', { ledgerId, accountId, categoryId, search, page, perPage }, validatePaginatedTransactions)
}

export async function transactionPayeeSuggestions(
  ledgerId: string,
  search?: string,
  limit?: number,
): Promise<PayeeSuggestion[]> {
  return invokeCommand('transaction_payee_suggestions', { ledgerId, search, limit })
}

export async function transactionPayeeLastCategory(ledgerId: string, payee: string): Promise<string | null> {
  return invokeCommand('transaction_payee_last_category', { ledgerId, payee })
}

export async function transactionGet(id: string): Promise<Transaction> {
  return invokeCommand('transaction_get', { id })
}

export async function transactionCreateRegular(ledgerId: string, input: CreateTransactionInput): Promise<Transaction> {
  return invokeCommand('transaction_create_regular', { ledgerId, input })
}

export async function transactionCreateTransfer(ledgerId: string, input: CreateTransferInput): Promise<TransferResult> {
  return invokeCommand('transaction_create_transfer', { ledgerId, input })
}

export async function transactionUpdateRegular(ledgerId: string, id: string, input: UpdateTransactionInput): Promise<Transaction> {
  return invokeCommand('transaction_update_regular', { ledgerId, id, input })
}

export async function transactionUpdateTransfer(
  ledgerId: string,
  id: string,
  input: UpdateTransactionInput,
): Promise<TransferUpdateResult> {
  return invokeCommand('transaction_update_transfer', { ledgerId, id, input })
}

export async function transactionConvertToTransfer(
  ledgerId: string,
  id: string,
  input: CreateTransferInput,
): Promise<TransferResult> {
  return invokeCommand('transaction_convert_to_transfer', { ledgerId, id, input })
}

export async function transactionConvertToRegular(
  ledgerId: string,
  id: string,
  input: UpdateTransactionInput,
): Promise<Transaction> {
  return invokeCommand('transaction_convert_to_regular', { ledgerId, id, input })
}

export async function transactionDelete(ledgerId: string, id: string): Promise<void> {
  return invokeCommand('transaction_delete', { ledgerId, id })
}

export async function transactionBulkUpdate(ledgerId: string, input: { transaction_ids: string[]; category_id?: string; account_id?: string; payee?: string; memo?: string }): Promise<BulkUpdateResult> {
  return invokeCommand('transaction_bulk_update', { ledgerId, input })
}

export async function transactionSetCleared(ledgerId: string, id: string, cleared: boolean): Promise<Transaction> {
  return invokeCommand('transaction_set_cleared', { ledgerId, id, cleared })
}

export async function transactionBulkSetCleared(ledgerId: string, transactionIds: string[]): Promise<BulkUpdateResult> {
  return invokeCommand('transaction_bulk_set_cleared', { ledgerId, transactionIds })
}

export async function transactionReconciliationSummary(ledgerId: string, accountId?: string): Promise<ReconciliationSummary> {
  return invokeCommand('transaction_reconciliation_summary', { ledgerId, accountId })
}

export async function transactionReconcileCleared(ledgerId: string, accountId?: string): Promise<ReconciliationResult> {
  return invokeCommand('transaction_reconcile_cleared', { ledgerId, accountId })
}

export async function transactionBulkDelete(ledgerId: string, transactionIds: string[]): Promise<BulkDeleteResult> {
  return invokeCommand('transaction_bulk_delete', { ledgerId, transactionIds })
}

export async function transactionBulkMakeTransfer(
  ledgerId: string,
  transactionIds: string[],
  toAccountId: string,
): Promise<TransferResult[]> {
  return invokeCommand('transaction_bulk_make_transfer', { ledgerId, transactionIds, toAccountId })
}

// --- Recurring Transactions ---

export async function recurringTransactionList(
  ledgerId: string,
  accountId?: string,
): Promise<RecurringRule[]> {
  return invokeCommand('recurring_transaction_list', { ledgerId, accountId })
}

export async function recurringTransactionPreview(
  input: RecurrencePreviewInput,
): Promise<RecurrencePreview> {
  return invokeCommand('recurring_transaction_preview', { input })
}

export async function recurringTransactionCreate(
  ledgerId: string,
  input: CreateRecurringRuleInput,
): Promise<RecurringRuleSaveResult> {
  return invokeCommand('recurring_transaction_create', { ledgerId, input })
}

export async function recurringTransactionUpdate(
  ledgerId: string,
  id: string,
  input: UpdateRecurringRuleInput,
): Promise<RecurringRuleSaveResult> {
  return invokeCommand('recurring_transaction_update', { ledgerId, id, input })
}

export async function recurringTransactionStop(
  ledgerId: string,
  id: string,
  expectedRevision: number,
): Promise<RecurringRule> {
  return invokeCommand('recurring_transaction_stop', { ledgerId, id, expectedRevision })
}

export async function recurringTransactionEnterNext(
  ledgerId: string,
  id: string,
): Promise<RecurringMaterializationResult> {
  return invokeCommand('recurring_transaction_enter_next', { ledgerId, id })
}

export async function recurringTransactionMaterializeDue(
  ledgerId: string,
): Promise<RecurringMaterializationResult> {
  return invokeCommand('recurring_transaction_materialize_due', { ledgerId })
}

// --- Automated loan interest ---

/** Load settings, effective-dated rates, and generated postings. */
export async function loanInterestGetSettings(accountId: string): Promise<LoanInterestSettings> {
  return invokeCommand('loan_interest_get_settings', { accountId })
}

export async function loanInterestListSettings(ledgerId: string): Promise<LoanInterestSettings[]> {
  return invokeCommand('loan_interest_list_settings', { ledgerId })
}

export async function loanInterestGet(accountId: string): Promise<LoanInterestDetails> {
  return invokeCommand('loan_interest_get', { accountId })
}

export async function loanInterestConfigure(
  ledgerId: string,
  input: CreateLoanInterestSettingsInput,
): Promise<LoanInterestDetails> {
  return invokeCommand('loan_interest_configure', { ledgerId, input })
}

export async function loanInterestConfigurationPreview(
  ledgerId: string,
  input: CreateLoanInterestSettingsInput,
): Promise<LoanInterestConfigurationPreview> {
  return invokeCommand('loan_interest_configuration_preview', { ledgerId, input })
}

export async function loanInterestUpdateSettings(
  accountId: string,
  input: UpdateLoanInterestSettingsInput,
): Promise<LoanInterestDetails> {
  return invokeCommand('loan_interest_update_settings', { accountId, input })
}

export async function loanInterestProjection(
  accountId: string,
  year: number,
  month: number,
): Promise<LoanInterestProjection> {
  return invokeCommand('loan_interest_get_projection', { accountId, year, month })
}

export async function loanInterestPosting(id: string): Promise<LoanInterestPosting> {
  return invokeCommand('loan_interest_get_posting', { id })
}

export async function loanInterestAddRate(
  input: AddLoanInterestRateInput,
): Promise<LoanInterestRefreshResult> {
  return invokeCommand('loan_interest_add_rate', { input })
}

export async function loanInterestAddRatePreview(
  input: AddLoanInterestRateInput,
): Promise<LoanInterestRateChangePreview> {
  return invokeCommand('loan_interest_add_rate_preview', { input })
}

export async function loanInterestListRates(accountId: string): Promise<LoanInterestRate[]> {
  return invokeCommand('loan_interest_list_rates', { accountId })
}

export async function loanInterestListPostings(accountId: string): Promise<LoanInterestPosting[]> {
  return invokeCommand('loan_interest_list_postings', { accountId })
}

export async function loanInterestRecalculationPreview(
  accountId: string,
  asOf?: string,
): Promise<LoanInterestRecalculationPreview> {
  return invokeCommand('loan_interest_recalculation_preview', { accountId, asOf: asOf ?? null })
}

export async function loanInterestRecalculateApply(
  accountId: string,
  asOf?: string,
): Promise<LoanInterestMaterializationAccountResult> {
  return invokeCommand('loan_interest_recalculate_apply', { accountId, asOf: asOf ?? null })
}

export async function loanInterestMatchStatement(
  input: CreateLoanStatementAdjustmentInput,
): Promise<LoanInterestMatchStatementResult> {
  return invokeCommand('loan_interest_match_statement', { input })
}

export async function loanInterestMaterializeDue(
  ledgerId: string,
  asOf?: string,
): Promise<LoanInterestMaterializationResult> {
  return invokeCommand('loan_interest_materialize_due', { ledgerId, asOf: asOf ?? null })
}

export async function loanInterestDeleteSettings(accountId: string): Promise<void> {
  return invokeCommand('loan_interest_delete_settings', { accountId })
}

// --- Budgets ---

export async function budgetGetMonth(ledgerId: string, year: number, month: number): Promise<MonthSummary> {
  return invokeCommand('budget_get_month', { ledgerId, year, month }, validateMonthSummary)
}

export async function budgetGetMonthRange(ledgerId: string, input: { start_year: number; start_month: number; end_year: number; end_month: number }): Promise<MonthSummary[]> {
  return invokeCommand('budget_get_month_range', { ledgerId, input })
}

export async function budgetUpdateAmount(ledgerId: string, categoryId: string, year: number, month: number, budgetedMinor: number): Promise<Budget> {
  return invokeCommand('budget_update_amount', { ledgerId, categoryId, year, month, budgetedMinor })
}

export async function budgetCopyFromPrevious(ledgerId: string, year: number, month: number): Promise<Budget[]> {
  return invokeCommand('budget_copy_from_previous', { ledgerId, year, month })
}

export async function budgetCalculateHistorical(ledgerId: string, categoryId: string, calculationType: string, year: number, month: number): Promise<HistoricalCalculation> {
  return invokeCommand('budget_calculate_historical', { ledgerId, categoryId, calculationType, year, month })
}

export async function budgetBulkCalculateHistorical(ledgerId: string, calculationType: string, year: number, month: number): Promise<BulkBudgetResult> {
  return invokeCommand('budget_bulk_calculate_historical', { ledgerId, calculationType, year, month })
}

// --- Imports ---

export async function importCsvPreview(ledgerId: string, filePath: string, dateFormat?: string): Promise<CsvPreviewResult> {
  return invokeCommand('import_csv_preview', { ledgerId, filePath, dateFormat })
}

export async function importCsvExecute(
  ledgerId: string,
  accountId: string,
  filePath: string,
  dateFormat?: string,
): Promise<CsvImportResult> {
  return invokeCommand('import_csv_execute', { ledgerId, accountId, filePath, dateFormat })
}

export async function importYnabParse(
  ledgerId: string,
  registerCsvPath: string,
  planCsvPath: string,
  dateFormat?: string,
): Promise<unknown> {
  return invokeCommand('import_ynab_parse', { ledgerId, registerCsvPath, planCsvPath, dateFormat })
}

export async function importYnabExecute(input: unknown): Promise<unknown> {
  return invokeCommand('import_ynab_execute', { input })
}
