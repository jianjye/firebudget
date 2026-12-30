use tauri::{AppHandle, State};

use crate::db::repositories::accounts as account_repo;
use crate::domain::accounts as account_domain;
use crate::errors::AppError;
use crate::events::{self, EVENT_RUNNING_BALANCES_UPDATED};
use crate::state::AppState;
use crate::types::dto::{
    AccountDeletionInfoDto, AccountDto, BalanceDetailsDto, CreateAccountInput, UpdateAccountInput,
};

#[tauri::command]
pub fn account_list(
    state: State<'_, AppState>,
    ledger_id: String,
) -> Result<Vec<AccountDto>, AppError> {
    let conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    account_repo::list(&conn, &ledger_id)
}

#[tauri::command]
pub fn account_get(state: State<'_, AppState>, id: String) -> Result<AccountDto, AppError> {
    let conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    account_repo::get(&conn, &id)
}

#[tauri::command]
pub fn account_create(
    app: AppHandle,
    state: State<'_, AppState>,
    ledger_id: String,
    input: CreateAccountInput,
) -> Result<AccountDto, AppError> {
    let mut conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    let has_opening = input.opening_balance_minor.unwrap_or(0) != 0;
    let account = account_domain::create_account(&mut conn, &ledger_id, input)?;
    if has_opening {
        // A starting-balance transaction was inserted. Emit running balances so
        // the sidebar balance and any transaction list see it immediately.
        if let Ok(payload) = events::build_running_balances_payload(&conn, &account.id) {
            events::emit(&app, EVENT_RUNNING_BALANCES_UPDATED, payload);
        }
    }
    Ok(account)
}

#[tauri::command]
pub fn account_update(
    state: State<'_, AppState>,
    id: String,
    input: UpdateAccountInput,
) -> Result<AccountDto, AppError> {
    let conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    account_domain::update_account(&conn, &id, input)
}

#[tauri::command]
pub fn account_close(state: State<'_, AppState>, id: String) -> Result<AccountDto, AppError> {
    let conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    account_domain::close_account(&conn, &id)
}

#[tauri::command]
pub fn account_reopen(state: State<'_, AppState>, id: String) -> Result<AccountDto, AppError> {
    let conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    account_domain::reopen_account(&conn, &id)
}

#[tauri::command]
pub fn account_balance_details(
    state: State<'_, AppState>,
    id: String,
) -> Result<BalanceDetailsDto, AppError> {
    let conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    account_domain::balance_details(&conn, &id)
}

#[tauri::command]
pub fn account_deletion_info(
    state: State<'_, AppState>,
    id: String,
) -> Result<AccountDeletionInfoDto, AppError> {
    let conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    account_domain::account_deletion_info(&conn, &id)
}

#[tauri::command]
pub fn account_delete(state: State<'_, AppState>, id: String) -> Result<(), AppError> {
    let mut conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    account_domain::delete_account(&mut conn, &id)
}
