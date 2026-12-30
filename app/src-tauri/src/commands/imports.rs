use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, State};

use crate::db::repositories::ledgers as ledger_repo;
use crate::domain::{csv_import, imports as import_orchestrator, ynab_import};
use crate::errors::AppError;
use crate::events::{
    self,
    payloads::{AffectedMonthPayload, ImportCompletePayload},
    EVENT_IMPORT_COMPLETE,
};
use crate::state::AppState;

// --- CSV Import ---

#[tauri::command]
pub fn import_csv_preview(
    state: State<'_, AppState>,
    ledger_id: String,
    file_path: String,
    date_format: Option<String>,
) -> Result<csv_import::CsvPreviewResult, AppError> {
    let conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    let ledger = ledger_repo::get(&conn, &ledger_id)?;
    let df = date_format.as_deref().unwrap_or("MDY");
    csv_import::preview_csv(&file_path, df, 100, ledger.currency_minor_unit)
}

#[tauri::command]
pub fn import_csv_execute(
    app: AppHandle,
    state: State<'_, AppState>,
    ledger_id: String,
    account_id: String,
    file_path: String,
    date_format: Option<String>,
) -> Result<csv_import::CsvImportResult, AppError> {
    let mut conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    let snapshot_dir = import_orchestrator::default_snapshot_dir()?;
    let df = date_format.as_deref().unwrap_or("MDY");
    let result = import_orchestrator::csv_import_with_snapshot(
        &mut conn,
        &ledger_id,
        &account_id,
        &file_path,
        df,
        &snapshot_dir,
    )?;
    events::emit(
        &app,
        EVENT_IMPORT_COMPLETE,
        ImportCompletePayload {
            ledger_id: ledger_id.clone(),
            affected_months: result
                .affected_months
                .iter()
                .map(|month| AffectedMonthPayload {
                    year: month.year,
                    month: month.month,
                })
                .collect(),
        },
    );
    Ok(result)
}

// --- YNAB Import ---

#[derive(Debug, Clone, Serialize)]
pub struct YnabParseResponse {
    pub register: ynab_import::RegisterParseResult,
    pub plan: Option<ynab_import::PlanParseResult>,
}

#[tauri::command]
pub fn import_ynab_parse(
    state: State<'_, AppState>,
    ledger_id: String,
    register_csv_path: String,
    plan_csv_path: Option<String>,
    date_format: Option<String>,
) -> Result<YnabParseResponse, AppError> {
    let conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    let ledger = ledger_repo::get(&conn, &ledger_id)?;
    let register_content = std::fs::read_to_string(&register_csv_path)
        .map_err(|e| AppError::ImportError(format!("Failed to read register CSV: {e}")))?;

    let df = date_format.as_deref().unwrap_or("MDY");
    let register = ynab_import::parse_register(&register_content, df, ledger.currency_minor_unit)?;

    let plan = if let Some(ref plan_path) = plan_csv_path {
        let plan_content = std::fs::read_to_string(plan_path)
            .map_err(|e| AppError::ImportError(format!("Failed to read plan CSV: {e}")))?;
        Some(ynab_import::parse_plan(
            &plan_content,
            ledger.currency_minor_unit,
        )?)
    } else {
        None
    };

    Ok(YnabParseResponse { register, plan })
}

#[derive(Debug, Clone, Deserialize)]
pub struct YnabAccountInput {
    pub name: String,
    pub detected_type: String,
    pub transfer_category_key: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct YnabExecuteInput {
    pub ledger_id: String,
    pub category_groups: Vec<String>,
    pub categories: HashMap<String, Vec<String>>,
    pub accounts: Vec<YnabAccountInput>,
    pub transactions: Vec<ynab_import::YnabTransaction>,
    pub starting_balances: Vec<ynab_import::YnabTransaction>,
    pub transfer_pairs: Vec<(ynab_import::YnabTransaction, ynab_import::YnabTransaction)>,
    pub unmatched_transfers: Vec<ynab_import::YnabTransaction>,
    pub budgets: Vec<ynab_import::YnabBudgetEntry>,
}

#[tauri::command]
pub fn import_ynab_execute(
    app: AppHandle,
    state: State<'_, AppState>,
    input: YnabExecuteInput,
) -> Result<ynab_import::YnabImportResult, AppError> {
    let mut conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    let snapshot_dir = import_orchestrator::default_snapshot_dir()?;

    let ledger_id = input.ledger_id.clone();
    let data = ynab_import::YnabImportData {
        category_groups: input.category_groups,
        categories: input.categories,
        accounts: input
            .accounts
            .into_iter()
            .map(|account| ynab_import::YnabAccountConfig {
                name: account.name,
                detected_type: account.detected_type,
                transfer_category_key: account.transfer_category_key,
            })
            .collect(),
        transactions: input.transactions,
        starting_balances: input.starting_balances,
        transfer_pairs: input.transfer_pairs,
        unmatched_transfers: input.unmatched_transfers,
        budgets: input.budgets,
    };

    let result =
        import_orchestrator::ynab_import_with_snapshot(&mut conn, &ledger_id, data, &snapshot_dir)?;
    if result.success {
        events::emit(
            &app,
            EVENT_IMPORT_COMPLETE,
            ImportCompletePayload {
                ledger_id,
                affected_months: result
                    .affected_months
                    .iter()
                    .map(|month| AffectedMonthPayload {
                        year: month.year,
                        month: month.month,
                    })
                    .collect(),
            },
        );
    }
    Ok(result)
}
