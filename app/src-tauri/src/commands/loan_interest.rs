use chrono::NaiveDate;
use tauri::State;

use crate::db::repositories::accounts as account_repo;
use crate::domain::loan_interest as loan_domain;
use crate::errors::AppError;
use crate::state::AppState;
use crate::types::dto::{
    AddLoanInterestRateInput, CreateLoanInterestSettingsInput, CreateLoanStatementAdjustmentInput,
    LoanInterestConfigurationPreviewDto, LoanInterestDetailsDto,
    LoanInterestMaterializationFailureDto, LoanInterestMaterializationResultDto,
    LoanInterestMaterializationSummaryDto, LoanInterestPostingDto, LoanInterestProjectionDto,
    LoanInterestRateChangePreviewDto, LoanInterestRateDto, LoanInterestRecalculationPreviewDto,
    LoanInterestRefreshResultDto, LoanInterestSettingsDto, LoanStatementAdjustmentResultDto,
    UpdateLoanInterestSettingsInput,
};

fn parse_as_of(value: Option<String>) -> Result<Option<NaiveDate>, AppError> {
    value
        .map(|value| {
            NaiveDate::parse_from_str(&value, "%Y-%m-%d")
                .map_err(|_| AppError::validation(format!("Invalid date: {value}")))
        })
        .transpose()
}

#[tauri::command]
pub fn loan_interest_get_settings(
    state: State<'_, AppState>,
    account_id: String,
) -> Result<LoanInterestSettingsDto, AppError> {
    let conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    loan_domain::get_settings(&conn, &account_id)
}

#[tauri::command]
pub fn loan_interest_get(
    state: State<'_, AppState>,
    account_id: String,
) -> Result<LoanInterestDetailsDto, AppError> {
    let conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    loan_domain::details(&conn, &account_id)
}

#[tauri::command]
pub fn loan_interest_list_settings(
    state: State<'_, AppState>,
    ledger_id: String,
) -> Result<Vec<LoanInterestSettingsDto>, AppError> {
    let conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    loan_domain::list_settings(&conn, &ledger_id)
}

fn refresh_locked(
    conn: &mut rusqlite::Connection,
    account_id: &str,
) -> Result<LoanInterestRefreshResultDto, AppError> {
    let preview_before = loan_domain::recalculation_preview(conn, account_id, None).ok();
    let result = loan_domain::materialize_account(conn, account_id, None)?;
    if let Some(error) = result.failed {
        return Err(AppError::validation(error));
    }
    let affected_periods = result
        .postings
        .iter()
        .map(|posting| loan_domain::project(conn, account_id, posting.year, posting.month))
        .collect::<Result<Vec<_>, _>>()?;
    let created_posting_count = result.created_posting_count;
    let updated_posting_count = preview_before
        .as_ref()
        .map(|preview| {
            preview
                .items
                .iter()
                .filter(|item| {
                    item.mutable
                        && item.old_interest_amount_minor.is_some()
                        && (item.old_interest_amount_minor != Some(item.new_interest_amount_minor)
                            || item.old_opening_balance_minor
                                != Some(item.new_opening_balance_minor))
                })
                .count() as i64
        })
        .unwrap_or(result.updated_count);
    Ok(LoanInterestRefreshResultDto {
        account_id: account_id.to_string(),
        affected_periods,
        created_posting_count,
        updated_posting_count,
        skipped_reconciled_count: result.skipped_count,
    })
}

#[tauri::command]
pub fn loan_interest_configure(
    state: State<'_, AppState>,
    ledger_id: String,
    input: CreateLoanInterestSettingsInput,
) -> Result<LoanInterestDetailsDto, AppError> {
    let mut conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    let account = account_repo::get(&conn, &input.account_id)?;
    if account.ledger_id != ledger_id {
        return Err(AppError::validation(
            "Loan account does not belong to this ledger",
        ));
    }
    let settings = loan_domain::configure(&mut conn, input)?;
    loan_domain::details(&conn, &settings.account_id)
}

#[tauri::command]
pub fn loan_interest_configuration_preview(
    state: State<'_, AppState>,
    ledger_id: String,
    input: CreateLoanInterestSettingsInput,
) -> Result<LoanInterestConfigurationPreviewDto, AppError> {
    let conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    loan_domain::configuration_preview(&conn, &ledger_id, &input)
}

#[tauri::command]
pub fn loan_interest_update_settings(
    state: State<'_, AppState>,
    account_id: String,
    input: UpdateLoanInterestSettingsInput,
) -> Result<LoanInterestDetailsDto, AppError> {
    let conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    loan_domain::update_settings(&conn, &account_id, input)?;
    loan_domain::details(&conn, &account_id)
}

#[tauri::command]
pub fn loan_interest_add_rate(
    state: State<'_, AppState>,
    input: AddLoanInterestRateInput,
) -> Result<LoanInterestRefreshResultDto, AppError> {
    let mut conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    loan_domain::add_rate_and_refresh(&mut conn, input)
}

#[tauri::command]
pub fn loan_interest_list_rates(
    state: State<'_, AppState>,
    account_id: String,
) -> Result<Vec<LoanInterestRateDto>, AppError> {
    let conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    loan_domain::list_rates(&conn, &account_id)
}

#[tauri::command]
pub fn loan_interest_project(
    state: State<'_, AppState>,
    account_id: String,
    year: i32,
    month: i32,
) -> Result<LoanInterestProjectionDto, AppError> {
    let conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    loan_domain::project(&conn, &account_id, year, month)
}

#[tauri::command]
pub fn loan_interest_get_projection(
    state: State<'_, AppState>,
    account_id: String,
    year: i32,
    month: i32,
) -> Result<LoanInterestProjectionDto, AppError> {
    loan_interest_project(state, account_id, year, month)
}

#[tauri::command]
pub fn loan_interest_get_posting(
    state: State<'_, AppState>,
    id: String,
) -> Result<LoanInterestPostingDto, AppError> {
    let conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    loan_domain::get_posting(&conn, &id)
}

#[tauri::command]
pub fn loan_interest_add_rate_preview(
    state: State<'_, AppState>,
    input: AddLoanInterestRateInput,
) -> Result<LoanInterestRateChangePreviewDto, AppError> {
    let conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    loan_domain::rate_change_preview(&conn, &input, None)
}

#[tauri::command]
pub fn loan_interest_refresh(
    state: State<'_, AppState>,
    account_id: String,
) -> Result<LoanInterestRefreshResultDto, AppError> {
    let mut conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    refresh_locked(&mut conn, &account_id)
}

#[tauri::command]
pub fn loan_interest_list_postings(
    state: State<'_, AppState>,
    account_id: String,
) -> Result<Vec<LoanInterestPostingDto>, AppError> {
    let conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    loan_domain::list_postings(&conn, &account_id)
}

#[tauri::command]
pub fn loan_interest_recalculation_preview(
    state: State<'_, AppState>,
    account_id: String,
    as_of: Option<String>,
) -> Result<LoanInterestRecalculationPreviewDto, AppError> {
    let conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    loan_domain::recalculation_preview(&conn, &account_id, parse_as_of(as_of)?)
}

#[tauri::command]
pub fn loan_interest_recalculate_apply(
    state: State<'_, AppState>,
    account_id: String,
    as_of: Option<String>,
) -> Result<LoanInterestMaterializationResultDto, AppError> {
    let mut conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    loan_domain::materialize_account(&mut conn, &account_id, parse_as_of(as_of)?)
}

#[tauri::command]
pub fn loan_interest_materialize_due(
    state: State<'_, AppState>,
    ledger_id: String,
    as_of: Option<String>,
) -> Result<LoanInterestMaterializationSummaryDto, AppError> {
    let mut conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    let results = loan_domain::materialize_all(&mut conn, &ledger_id, parse_as_of(as_of)?)?;
    let mut summary = LoanInterestMaterializationSummaryDto {
        generated_posting_count: 0,
        created_transaction_count: 0,
        updated_transaction_count: 0,
        skipped_reconciled_count: 0,
        has_more_due: false,
        failures: Vec::new(),
        affected_periods: Vec::new(),
    };
    for result in results {
        summary.generated_posting_count += result.created_posting_count;
        summary.created_transaction_count += result.created_count;
        summary.updated_transaction_count += result.updated_count;
        summary.skipped_reconciled_count += result.skipped_count;
        summary.has_more_due |= result.has_more_due;
        if let Some(message) = result.failed {
            summary
                .failures
                .push(LoanInterestMaterializationFailureDto {
                    account_id: result.account_id.clone(),
                    message,
                });
        }
        for posting in result.postings {
            if let Ok(projection) =
                loan_domain::project(&conn, &posting.account_id, posting.year, posting.month)
            {
                summary.affected_periods.push(projection);
            }
        }
    }
    Ok(summary)
}

#[tauri::command]
pub fn loan_interest_match_statement(
    state: State<'_, AppState>,
    input: CreateLoanStatementAdjustmentInput,
) -> Result<LoanStatementAdjustmentResultDto, AppError> {
    let mut conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    loan_domain::match_statement(&mut conn, input)
}

#[tauri::command]
pub fn loan_interest_delete_settings(
    state: State<'_, AppState>,
    account_id: String,
) -> Result<(), AppError> {
    let conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    loan_domain::delete_settings(&conn, &account_id)
}
