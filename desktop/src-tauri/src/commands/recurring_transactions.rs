use tauri::{AppHandle, State};

use crate::domain::recurring::{self, RecurringClock, SystemRecurringClock};
use crate::errors::AppError;
use crate::events::{
    self, payloads::RecurringTransactionsChangedPayload, EVENT_RECURRING_TRANSACTIONS_CHANGED,
};
use crate::state::AppState;
use crate::types::dto::{
    CreateRecurringRuleInput, RecurrencePreviewDto, RecurrencePreviewInput,
    RecurringMaterializationResultDto, RecurringRuleDto, RecurringRuleSaveResultDto,
    UpdateRecurringRuleInput,
};

fn emit_changed(
    app: &AppHandle,
    ledger_id: &str,
    materialization: Option<RecurringMaterializationResultDto>,
) {
    events::emit(
        app,
        EVENT_RECURRING_TRANSACTIONS_CHANGED,
        RecurringTransactionsChangedPayload {
            ledger_id: ledger_id.to_string(),
            materialization,
        },
    );
}

#[tauri::command]
pub fn recurring_transaction_list(
    state: State<'_, AppState>,
    ledger_id: String,
    account_id: Option<String>,
) -> Result<Vec<RecurringRuleDto>, AppError> {
    let conn = state
        .db
        .lock()
        .map_err(|error| AppError::Internal(error.to_string()))?;
    recurring::list_projected(&conn, &ledger_id, account_id.as_deref())
}

#[tauri::command]
pub fn recurring_transaction_preview(
    input: RecurrencePreviewInput,
) -> Result<RecurrencePreviewDto, AppError> {
    recurring::preview(input)
}

#[tauri::command]
pub fn recurring_transaction_create(
    app: AppHandle,
    state: State<'_, AppState>,
    ledger_id: String,
    input: CreateRecurringRuleInput,
) -> Result<RecurringRuleSaveResultDto, AppError> {
    let mut conn = state
        .db
        .lock()
        .map_err(|error| AppError::Internal(error.to_string()))?;
    let result =
        recurring::create_rule(&mut conn, &ledger_id, input, SystemRecurringClock.today())?;
    emit_changed(&app, &ledger_id, Some(result.materialization.clone()));
    Ok(result)
}

#[tauri::command]
pub fn recurring_transaction_update(
    app: AppHandle,
    state: State<'_, AppState>,
    ledger_id: String,
    id: String,
    input: UpdateRecurringRuleInput,
) -> Result<RecurringRuleSaveResultDto, AppError> {
    let mut conn = state
        .db
        .lock()
        .map_err(|error| AppError::Internal(error.to_string()))?;
    let result = recurring::update_rule(
        &mut conn,
        &ledger_id,
        &id,
        input,
        SystemRecurringClock.today(),
    )?;
    emit_changed(&app, &ledger_id, Some(result.materialization.clone()));
    Ok(result)
}

#[tauri::command]
pub fn recurring_transaction_stop(
    app: AppHandle,
    state: State<'_, AppState>,
    ledger_id: String,
    id: String,
    expected_revision: i64,
) -> Result<RecurringRuleDto, AppError> {
    let conn = state
        .db
        .lock()
        .map_err(|error| AppError::Internal(error.to_string()))?;
    let result = recurring::stop_rule(&conn, &ledger_id, &id, expected_revision)?;
    emit_changed(&app, &ledger_id, None);
    Ok(result)
}

#[tauri::command]
pub fn recurring_transaction_enter_next(
    app: AppHandle,
    state: State<'_, AppState>,
    ledger_id: String,
    id: String,
) -> Result<RecurringMaterializationResultDto, AppError> {
    let mut conn = state
        .db
        .lock()
        .map_err(|error| AppError::Internal(error.to_string()))?;
    let result = recurring::enter_next_occurrence(&mut conn, &ledger_id, &id)?;
    emit_changed(&app, &ledger_id, Some(result.clone()));
    Ok(result)
}

#[tauri::command]
pub fn recurring_transaction_materialize_due(
    app: AppHandle,
    state: State<'_, AppState>,
    ledger_id: String,
) -> Result<RecurringMaterializationResultDto, AppError> {
    let mut conn = state
        .db
        .lock()
        .map_err(|error| AppError::Internal(error.to_string()))?;
    let result = recurring::materialize_due(&mut conn, &ledger_id, SystemRecurringClock.today())?;
    emit_changed(&app, &ledger_id, Some(result.clone()));
    Ok(result)
}
