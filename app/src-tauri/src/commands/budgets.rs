use tauri::{AppHandle, State};

use crate::domain::budgets as budget_domain;
use crate::domain::monthly_summary;
use crate::errors::AppError;
use crate::events::{self, BudgetsInvalidatedPayload, EVENT_BUDGETS_UPDATED};
use crate::state::AppState;
use crate::types::dto::{
    BudgetDto, BulkBudgetResultDto, HistoricalCalculationDto, MonthRangeInput,
};

fn emit_budgets_invalidated(app: &AppHandle, ledger_id: &str, year: i32, month: i32) {
    events::emit(
        app,
        EVENT_BUDGETS_UPDATED,
        BudgetsInvalidatedPayload {
            ledger_id: ledger_id.to_string(),
            year,
            month,
        },
    );
}

/// Widest range one request may ask for: the budget screen's 6-month view.
const MAX_MONTHS_PER_RANGE: i32 = 6;

/// Validates a month range and returns how many months it spans.
fn month_range_len(input: &MonthRangeInput) -> Result<i32, AppError> {
    if input.start_month < 1
        || input.start_month > 12
        || input.end_month < 1
        || input.end_month > 12
    {
        return Err(AppError::validation("Month must be between 1 and 12"));
    }

    let start = input.start_year * 12 + input.start_month;
    let end = input.end_year * 12 + input.end_month;
    if end < start {
        return Err(AppError::validation(
            "End month must be on or after start month",
        ));
    }

    let month_count = end - start + 1;
    if month_count > MAX_MONTHS_PER_RANGE {
        return Err(AppError::validation(format!(
            "Maximum {MAX_MONTHS_PER_RANGE} months per request. Use multiple requests for larger ranges."
        )));
    }

    Ok(month_count)
}

#[tauri::command]
pub fn budget_get_month(
    state: State<'_, AppState>,
    ledger_id: String,
    year: i32,
    month: i32,
) -> Result<monthly_summary::MonthSummary, AppError> {
    let conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    monthly_summary::get_month_summary(&conn, &ledger_id, year, month)
}

#[tauri::command]
pub fn budget_get_month_range(
    state: State<'_, AppState>,
    ledger_id: String,
    input: MonthRangeInput,
) -> Result<Vec<monthly_summary::MonthSummary>, AppError> {
    let month_count = month_range_len(&input)?;

    let conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;

    let mut results = Vec::new();
    let mut y = input.start_year;
    let mut m = input.start_month;
    for _ in 0..month_count {
        results.push(monthly_summary::get_month_summary(&conn, &ledger_id, y, m)?);
        if m == 12 {
            y += 1;
            m = 1;
        } else {
            m += 1;
        }
    }
    Ok(results)
}

#[tauri::command]
pub fn budget_update_amount(
    app: AppHandle,
    state: State<'_, AppState>,
    ledger_id: String,
    category_id: String,
    year: i32,
    month: i32,
    budgeted_minor: i64,
) -> Result<BudgetDto, AppError> {
    let mut conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    let budget = budget_domain::set_budget_amount(
        &mut conn,
        &ledger_id,
        &category_id,
        year,
        month,
        budgeted_minor,
    )?;
    emit_budgets_invalidated(&app, &ledger_id, year, month);
    Ok(budget)
}

#[tauri::command]
pub fn budget_copy_from_previous(
    app: AppHandle,
    state: State<'_, AppState>,
    ledger_id: String,
    year: i32,
    month: i32,
) -> Result<Vec<BudgetDto>, AppError> {
    let mut conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    let budgets = budget_domain::copy_from_previous_month(&mut conn, &ledger_id, year, month)?;
    emit_budgets_invalidated(&app, &ledger_id, year, month);
    Ok(budgets)
}

#[tauri::command]
pub fn budget_calculate_historical(
    state: State<'_, AppState>,
    ledger_id: String,
    category_id: String,
    calculation_type: String,
    year: i32,
    month: i32,
) -> Result<HistoricalCalculationDto, AppError> {
    let conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    budget_domain::calculate_historical(
        &conn,
        &ledger_id,
        &category_id,
        &calculation_type,
        year,
        month,
    )
}

#[tauri::command]
pub fn budget_bulk_calculate_historical(
    app: AppHandle,
    state: State<'_, AppState>,
    ledger_id: String,
    calculation_type: String,
    year: i32,
    month: i32,
) -> Result<BulkBudgetResultDto, AppError> {
    let mut conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    let result = budget_domain::bulk_calculate_historical(
        &mut conn,
        &ledger_id,
        &calculation_type,
        year,
        month,
    )?;
    emit_budgets_invalidated(&app, &ledger_id, year, month);
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn range(start_year: i32, start_month: i32, end_year: i32, end_month: i32) -> MonthRangeInput {
        MonthRangeInput {
            start_year,
            start_month,
            end_year,
            end_month,
        }
    }

    #[test]
    fn month_range_allows_the_six_month_budget_view() {
        assert_eq!(month_range_len(&range(2026, 4, 2026, 4)).unwrap(), 1);
        assert_eq!(month_range_len(&range(2025, 12, 2026, 2)).unwrap(), 3);
        assert_eq!(month_range_len(&range(2025, 10, 2026, 3)).unwrap(), 6);
    }

    #[test]
    fn month_range_rejects_more_than_six_months() {
        assert!(month_range_len(&range(2025, 10, 2026, 4)).is_err());
    }

    #[test]
    fn month_range_rejects_invalid_months_and_reversed_ranges() {
        assert!(month_range_len(&range(2026, 0, 2026, 3)).is_err());
        assert!(month_range_len(&range(2026, 1, 2026, 13)).is_err());
        assert!(month_range_len(&range(2026, 3, 2026, 1)).is_err());
    }
}
