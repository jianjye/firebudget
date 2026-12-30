use tauri::State;

use crate::db::repositories::ledgers as ledger_repo;
use crate::domain::ledgers as ledger_domain;
use crate::errors::AppError;
use crate::state::AppState;
use crate::types::dto::{
    CreateLedgerInput, CurrencyDto, LedgerDto, LedgerSetupMethod, LedgerStatsDto,
    UpdateLedgerPreferencesInput,
};

#[tauri::command]
pub fn ledger_list(state: State<'_, AppState>) -> Result<Vec<LedgerDto>, AppError> {
    let conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    ledger_repo::list(&conn)
}

#[tauri::command]
pub fn ledger_stats_list(state: State<'_, AppState>) -> Result<Vec<LedgerStatsDto>, AppError> {
    let conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    ledger_repo::stats_list(&conn)
}

#[tauri::command]
pub fn currency_list() -> Result<Vec<CurrencyDto>, AppError> {
    Ok(ledger_domain::list_currencies())
}

#[tauri::command]
pub fn ledger_create(
    state: State<'_, AppState>,
    input: CreateLedgerInput,
    setup_method: LedgerSetupMethod,
) -> Result<LedgerDto, AppError> {
    let mut conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    ledger_domain::create_ledger_for_setup(&mut conn, input, setup_method)
}

#[tauri::command]
pub fn ledger_create_sample(
    state: State<'_, AppState>,
    input: CreateLedgerInput,
) -> Result<LedgerDto, AppError> {
    let mut conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    ledger_domain::create_sample_ledger(&mut conn, input)
}

#[tauri::command]
pub fn ledger_get(state: State<'_, AppState>, id: String) -> Result<LedgerDto, AppError> {
    let conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    ledger_repo::get(&conn, &id)
}

#[tauri::command]
pub fn ledger_update_preferences(
    state: State<'_, AppState>,
    id: String,
    input: UpdateLedgerPreferencesInput,
) -> Result<LedgerDto, AppError> {
    let conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    ledger_domain::update_preferences(&conn, &id, input)
}

#[tauri::command]
pub fn ledger_delete(state: State<'_, AppState>, id: String) -> Result<(), AppError> {
    let conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    ledger_repo::delete(&conn, &id)
}
