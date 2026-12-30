use std::collections::HashSet;

use tauri::{AppHandle, State};

use crate::db::repositories::transactions as txn_repo;
use crate::domain::transactions as txn_domain;
use crate::domain::transfers as transfer_domain;
use crate::errors::AppError;
use crate::events::{
    self, payloads::TransactionCreatedPayload, payloads::TransactionDeletedPayload,
    payloads::TransactionUpdatedPayload, BudgetsInvalidatedPayload, EVENT_BUDGETS_UPDATED,
    EVENT_RUNNING_BALANCES_UPDATED, EVENT_TRANSACTION_CREATED, EVENT_TRANSACTION_DELETED,
    EVENT_TRANSACTION_UPDATED,
};
use crate::state::AppState;
use crate::types::dto::{
    BulkDeleteResultDto, BulkTransactionUpdateInput, BulkUpdateResultDto, CreateTransactionInput,
    CreateTransferInput, PaginatedTransactionsDto, PaginationDto, PayeeSuggestionDto,
    ReconciliationResultDto, ReconciliationSummaryDto, TransactionDto, TransferResultDto,
    TransferUpdateResultDto, UpdateTransactionInput,
};

fn year_month_from_date(date: &str) -> (i32, i32) {
    let parts: Vec<&str> = date.split('-').collect();
    let y: i32 = parts.first().and_then(|s| s.parse().ok()).unwrap_or(0);
    let m: i32 = parts.get(1).and_then(|s| s.parse().ok()).unwrap_or(0);
    (y, m)
}

fn emit_running_balances(app: &AppHandle, conn: &rusqlite::Connection, account_id: &str) {
    if let Ok(payload) = events::build_running_balances_payload(conn, account_id) {
        events::emit(app, EVENT_RUNNING_BALANCES_UPDATED, payload);
    }
}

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

#[tauri::command]
pub fn transaction_list(
    state: State<'_, AppState>,
    ledger_id: String,
    account_id: Option<String>,
    category_id: Option<String>,
    search: Option<String>,
    page: Option<i64>,
    per_page: Option<i64>,
) -> Result<PaginatedTransactionsDto, AppError> {
    let conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;

    let requested_per_page = per_page.filter(|value| *value > 0);
    let page = if requested_per_page.is_some() {
        page.unwrap_or(1).max(1)
    } else {
        1
    };
    let per_page = requested_per_page.unwrap_or(i64::MAX);

    let (transactions, total_count) = txn_repo::list_filtered(
        &conn,
        &ledger_id,
        account_id.as_deref(),
        category_id.as_deref(),
        search.as_deref(),
        page,
        per_page,
    )?;

    let total_pages = if requested_per_page.is_none() || total_count == 0 || per_page >= total_count
    {
        1
    } else {
        (total_count + per_page - 1) / per_page
    };
    let response_per_page = requested_per_page.unwrap_or(total_count.max(1));

    Ok(PaginatedTransactionsDto {
        transactions,
        pagination: PaginationDto {
            current_page: page,
            total_pages,
            total_count,
            per_page: response_per_page,
        },
    })
}

#[tauri::command]
pub fn transaction_payee_suggestions(
    state: State<'_, AppState>,
    ledger_id: String,
    search: Option<String>,
    limit: Option<i64>,
) -> Result<Vec<PayeeSuggestionDto>, AppError> {
    let conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;

    txn_repo::payee_suggestions(&conn, &ledger_id, search.as_deref(), limit.unwrap_or(12))
}

#[tauri::command]
pub fn transaction_payee_last_category(
    state: State<'_, AppState>,
    ledger_id: String,
    payee: String,
) -> Result<Option<String>, AppError> {
    let conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;

    txn_repo::last_category_for_payee(&conn, &ledger_id, &payee)
}

#[tauri::command]
pub fn transaction_get(state: State<'_, AppState>, id: String) -> Result<TransactionDto, AppError> {
    let conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    txn_repo::get(&conn, &id)
}

#[tauri::command]
pub fn transaction_create_regular(
    app: AppHandle,
    state: State<'_, AppState>,
    ledger_id: String,
    input: CreateTransactionInput,
) -> Result<TransactionDto, AppError> {
    let mut conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    let txn = txn_domain::create_transaction(&mut conn, &ledger_id, input)?;

    emit_running_balances(&app, &conn, &txn.account_id);
    events::emit(
        &app,
        EVENT_TRANSACTION_CREATED,
        TransactionCreatedPayload {
            transaction: txn.clone(),
        },
    );
    if txn.budget_impact {
        let (y, m) = year_month_from_date(&txn.date);
        emit_budgets_invalidated(&app, &ledger_id, y, m);
    }
    Ok(txn)
}

#[tauri::command]
pub fn transaction_create_transfer(
    app: AppHandle,
    state: State<'_, AppState>,
    ledger_id: String,
    input: CreateTransferInput,
) -> Result<TransferResultDto, AppError> {
    let mut conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    let result = transfer_domain::create_transfer(&mut conn, &ledger_id, input)?;

    emit_running_balances(&app, &conn, &result.outflow_transaction.account_id);
    emit_running_balances(&app, &conn, &result.inflow_transaction.account_id);
    events::emit(
        &app,
        EVENT_TRANSACTION_CREATED,
        TransactionCreatedPayload {
            transaction: result.outflow_transaction.clone(),
        },
    );
    events::emit(
        &app,
        EVENT_TRANSACTION_CREATED,
        TransactionCreatedPayload {
            transaction: result.inflow_transaction.clone(),
        },
    );
    let (y, m) = year_month_from_date(&result.outflow_transaction.date);
    if result.outflow_transaction.budget_impact || result.inflow_transaction.budget_impact {
        emit_budgets_invalidated(&app, &ledger_id, y, m);
    }

    Ok(TransferResultDto {
        outflow_transaction: result.outflow_transaction,
        inflow_transaction: result.inflow_transaction,
        transfer_pair_id: result.transfer_pair_id,
        transfer_type: result.transfer_type,
    })
}

#[tauri::command]
pub fn transaction_update_regular(
    app: AppHandle,
    state: State<'_, AppState>,
    ledger_id: String,
    id: String,
    input: UpdateTransactionInput,
) -> Result<TransactionDto, AppError> {
    let mut conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    // Capture the old state for emit fan-out (old account, old date)
    let old = txn_repo::get(&conn, &id)?;

    let txn = txn_domain::update_transaction(&mut conn, &ledger_id, &id, input)?;

    // Emit running balance refreshes for every account touched
    let mut accounts: HashSet<String> = HashSet::new();
    accounts.insert(old.account_id.clone());
    accounts.insert(txn.account_id.clone());
    for aid in &accounts {
        emit_running_balances(&app, &conn, aid);
    }

    events::emit(
        &app,
        EVENT_TRANSACTION_UPDATED,
        TransactionUpdatedPayload {
            transaction: txn.clone(),
        },
    );

    // Emit budgets_updated for both the old and new month
    let mut months: HashSet<(i32, i32)> = HashSet::new();
    if old.budget_impact {
        months.insert(year_month_from_date(&old.date));
    }
    if txn.budget_impact {
        months.insert(year_month_from_date(&txn.date));
    }
    for (y, m) in months {
        emit_budgets_invalidated(&app, &ledger_id, y, m);
    }

    Ok(txn)
}

#[tauri::command]
pub fn transaction_update_transfer(
    app: AppHandle,
    state: State<'_, AppState>,
    ledger_id: String,
    id: String,
    input: UpdateTransactionInput,
) -> Result<TransferUpdateResultDto, AppError> {
    let mut conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    let old = txn_repo::get(&conn, &id)?;
    let old_pair = old
        .transfer_pair_id
        .as_ref()
        .and_then(|pair_id| txn_repo::get_by_transfer_pair(&conn, pair_id, &id).ok());

    let updated = txn_domain::update_transaction(&mut conn, &ledger_id, &id, input)?;

    let paired = if let Some(ref pair_id) = updated.transfer_pair_id {
        txn_repo::get_by_transfer_pair(&conn, pair_id, &updated.id).ok()
    } else {
        None
    };

    // Running balances for every account touched across old and new state
    let mut accounts: HashSet<String> = HashSet::new();
    accounts.insert(updated.account_id.clone());
    accounts.insert(old.account_id.clone());
    if let Some(ref p) = paired {
        accounts.insert(p.account_id.clone());
    }
    if let Some(ref p) = old_pair {
        accounts.insert(p.account_id.clone());
    }
    for aid in &accounts {
        emit_running_balances(&app, &conn, aid);
    }

    events::emit(
        &app,
        EVENT_TRANSACTION_UPDATED,
        TransactionUpdatedPayload {
            transaction: updated.clone(),
        },
    );
    if let Some(ref p) = paired {
        events::emit(
            &app,
            EVENT_TRANSACTION_UPDATED,
            TransactionUpdatedPayload {
                transaction: p.clone(),
            },
        );
    }

    // Budget invalidations across all affected months
    let mut months: HashSet<(i32, i32)> = HashSet::new();
    if old.budget_impact {
        months.insert(year_month_from_date(&old.date));
    }
    if updated.budget_impact {
        months.insert(year_month_from_date(&updated.date));
    }
    if let Some(ref p) = old_pair {
        if p.budget_impact {
            months.insert(year_month_from_date(&p.date));
        }
    }
    if let Some(ref p) = paired {
        if p.budget_impact {
            months.insert(year_month_from_date(&p.date));
        }
    }
    for (y, m) in months {
        emit_budgets_invalidated(&app, &ledger_id, y, m);
    }

    Ok(TransferUpdateResultDto {
        transaction: updated,
        paired_transaction: paired,
    })
}

#[tauri::command]
pub fn transaction_convert_to_transfer(
    app: AppHandle,
    state: State<'_, AppState>,
    ledger_id: String,
    id: String,
    input: CreateTransferInput,
) -> Result<TransferResultDto, AppError> {
    let mut conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;

    let txn = txn_repo::get(&conn, &id)?;
    if txn.ledger_id != ledger_id {
        return Err(AppError::not_found("Transaction not found"));
    }
    if txn.transfer_pair_id.is_some() {
        return Err(AppError::validation("Transaction is already a transfer"));
    }

    let source_account_id = txn.account_id.clone();
    let source_date = txn.date.clone();
    let source_budget_impact = txn.budget_impact;

    let result = txn_domain::convert_regular_to_transfer(&mut conn, &ledger_id, &id, input)?;

    // Emit: deleted original, created both transfer sides, running balances for every
    // affected account, budget invalidation for the month
    events::emit(
        &app,
        EVENT_TRANSACTION_DELETED,
        TransactionDeletedPayload {
            transaction_id: id.clone(),
        },
    );
    events::emit(
        &app,
        EVENT_TRANSACTION_CREATED,
        TransactionCreatedPayload {
            transaction: result.outflow_transaction.clone(),
        },
    );
    events::emit(
        &app,
        EVENT_TRANSACTION_CREATED,
        TransactionCreatedPayload {
            transaction: result.inflow_transaction.clone(),
        },
    );

    let mut accounts: HashSet<String> = HashSet::new();
    accounts.insert(source_account_id);
    accounts.insert(result.outflow_transaction.account_id.clone());
    accounts.insert(result.inflow_transaction.account_id.clone());
    for aid in &accounts {
        emit_running_balances(&app, &conn, aid);
    }

    let mut months: HashSet<(i32, i32)> = HashSet::new();
    if source_budget_impact {
        months.insert(year_month_from_date(&source_date));
    }
    if result.outflow_transaction.budget_impact {
        months.insert(year_month_from_date(&result.outflow_transaction.date));
    }
    if result.inflow_transaction.budget_impact {
        months.insert(year_month_from_date(&result.inflow_transaction.date));
    }
    for (y, m) in months {
        emit_budgets_invalidated(&app, &ledger_id, y, m);
    }

    Ok(TransferResultDto {
        outflow_transaction: result.outflow_transaction,
        inflow_transaction: result.inflow_transaction,
        transfer_pair_id: result.transfer_pair_id,
        transfer_type: result.transfer_type,
    })
}

#[tauri::command]
pub fn transaction_convert_to_regular(
    app: AppHandle,
    state: State<'_, AppState>,
    ledger_id: String,
    id: String,
    input: UpdateTransactionInput,
) -> Result<TransactionDto, AppError> {
    let mut conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;

    let txn = txn_repo::get(&conn, &id)?;
    if txn.ledger_id != ledger_id {
        return Err(AppError::not_found("Transaction not found"));
    }
    if txn.transfer_pair_id.is_none() {
        return Err(AppError::validation("Transaction is not a transfer"));
    }

    // Capture pair info before deletion so we can emit for the other account too
    let pair = txn
        .transfer_pair_id
        .as_ref()
        .and_then(|pair_id| txn_repo::get_by_transfer_pair(&conn, pair_id, &id).ok());
    let source_account_id = txn.account_id.clone();
    let pair_account_id = pair.as_ref().map(|p| p.account_id.clone());
    let pair_id_emitted = pair.as_ref().map(|p| p.id.clone());

    let new_txn = txn_domain::convert_transfer_to_regular(&mut conn, &ledger_id, &id, input)?;

    // Emit deletions, new creation, running balances for every touched account
    events::emit(
        &app,
        EVENT_TRANSACTION_DELETED,
        TransactionDeletedPayload {
            transaction_id: id.clone(),
        },
    );
    if let Some(pid) = pair_id_emitted {
        events::emit(
            &app,
            EVENT_TRANSACTION_DELETED,
            TransactionDeletedPayload {
                transaction_id: pid,
            },
        );
    }
    events::emit(
        &app,
        EVENT_TRANSACTION_CREATED,
        TransactionCreatedPayload {
            transaction: new_txn.clone(),
        },
    );

    let mut accounts: HashSet<String> = HashSet::new();
    accounts.insert(source_account_id);
    if let Some(pa) = pair_account_id {
        accounts.insert(pa);
    }
    accounts.insert(new_txn.account_id.clone());
    for aid in &accounts {
        emit_running_balances(&app, &conn, aid);
    }

    let mut months: HashSet<(i32, i32)> = HashSet::new();
    if txn.budget_impact {
        months.insert(year_month_from_date(&txn.date));
    }
    if let Some(ref p) = pair {
        if p.budget_impact {
            months.insert(year_month_from_date(&p.date));
        }
    }
    if new_txn.budget_impact {
        months.insert(year_month_from_date(&new_txn.date));
    }
    for (y, m) in months {
        emit_budgets_invalidated(&app, &ledger_id, y, m);
    }

    Ok(new_txn)
}

#[tauri::command]
pub fn transaction_delete(
    app: AppHandle,
    state: State<'_, AppState>,
    ledger_id: String,
    id: String,
) -> Result<(), AppError> {
    let mut conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;

    // Capture state for emit fan-out before destructive op
    let txn = txn_repo::get(&conn, &id)?;
    let pair = txn
        .transfer_pair_id
        .as_ref()
        .and_then(|pair_id| txn_repo::get_by_transfer_pair(&conn, pair_id, &id).ok());

    txn_domain::delete_transaction(&mut conn, &ledger_id, &id)?;

    // Deleted events — main txn and paired if any
    events::emit(
        &app,
        EVENT_TRANSACTION_DELETED,
        TransactionDeletedPayload { transaction_id: id },
    );
    if let Some(ref p) = pair {
        events::emit(
            &app,
            EVENT_TRANSACTION_DELETED,
            TransactionDeletedPayload {
                transaction_id: p.id.clone(),
            },
        );
    }

    // Running balances on every account touched
    let mut accounts: HashSet<String> = HashSet::new();
    accounts.insert(txn.account_id);
    if let Some(ref p) = pair {
        accounts.insert(p.account_id.clone());
    }
    for aid in &accounts {
        emit_running_balances(&app, &conn, aid);
    }

    let mut months: HashSet<(i32, i32)> = HashSet::new();
    if txn.budget_impact {
        months.insert(year_month_from_date(&txn.date));
    }
    if let Some(ref p) = pair {
        if p.budget_impact {
            months.insert(year_month_from_date(&p.date));
        }
    }
    for (y, m) in months {
        emit_budgets_invalidated(&app, &ledger_id, y, m);
    }

    Ok(())
}

#[tauri::command]
pub fn transaction_bulk_update(
    app: AppHandle,
    state: State<'_, AppState>,
    ledger_id: String,
    input: BulkTransactionUpdateInput,
) -> Result<BulkUpdateResultDto, AppError> {
    let mut conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    let result = txn_domain::bulk_update(
        &mut conn,
        &ledger_id,
        input.transaction_ids,
        input.category_id,
        input.account_id,
        input.payee,
        input.memo,
    )?;

    let mut accounts: HashSet<String> = HashSet::new();
    let mut months: HashSet<(i32, i32)> = HashSet::new();
    for t in &result.updated_transactions {
        accounts.insert(t.account_id.clone());
        events::emit(
            &app,
            EVENT_TRANSACTION_UPDATED,
            TransactionUpdatedPayload {
                transaction: t.clone(),
            },
        );
        if t.budget_impact {
            months.insert(year_month_from_date(&t.date));
        }
    }
    for aid in &accounts {
        emit_running_balances(&app, &conn, aid);
    }
    for (y, m) in months {
        emit_budgets_invalidated(&app, &ledger_id, y, m);
    }

    Ok(result)
}

#[tauri::command]
pub fn transaction_set_cleared(
    app: AppHandle,
    state: State<'_, AppState>,
    ledger_id: String,
    id: String,
    cleared: bool,
) -> Result<TransactionDto, AppError> {
    let mut conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    let txn = txn_domain::set_cleared(&mut conn, &ledger_id, &id, cleared)?;

    events::emit(
        &app,
        EVENT_TRANSACTION_UPDATED,
        TransactionUpdatedPayload {
            transaction: txn.clone(),
        },
    );

    Ok(txn)
}

#[tauri::command]
pub fn transaction_bulk_set_cleared(
    app: AppHandle,
    state: State<'_, AppState>,
    ledger_id: String,
    transaction_ids: Vec<String>,
) -> Result<BulkUpdateResultDto, AppError> {
    let mut conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    let result = txn_domain::bulk_set_cleared(&mut conn, &ledger_id, transaction_ids)?;

    for transaction in &result.updated_transactions {
        events::emit(
            &app,
            EVENT_TRANSACTION_UPDATED,
            TransactionUpdatedPayload {
                transaction: transaction.clone(),
            },
        );
    }

    Ok(result)
}

#[tauri::command]
pub fn transaction_reconciliation_summary(
    state: State<'_, AppState>,
    ledger_id: String,
    account_id: Option<String>,
) -> Result<ReconciliationSummaryDto, AppError> {
    let conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    txn_domain::reconciliation_summary(&conn, &ledger_id, account_id.as_deref())
}

#[tauri::command]
pub fn transaction_reconcile_cleared(
    app: AppHandle,
    state: State<'_, AppState>,
    ledger_id: String,
    account_id: Option<String>,
) -> Result<ReconciliationResultDto, AppError> {
    let mut conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    let (result, updated_transactions) =
        txn_domain::reconcile_cleared(&mut conn, &ledger_id, account_id.as_deref())?;

    for transaction in updated_transactions {
        events::emit(
            &app,
            EVENT_TRANSACTION_UPDATED,
            TransactionUpdatedPayload { transaction },
        );
    }

    Ok(result)
}

#[tauri::command]
pub fn transaction_bulk_delete(
    app: AppHandle,
    state: State<'_, AppState>,
    ledger_id: String,
    transaction_ids: Vec<String>,
) -> Result<BulkDeleteResultDto, AppError> {
    let mut conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;

    // Capture state for the emit fan-out before destructive op
    let mut pre_delete: Vec<TransactionDto> = Vec::new();
    let mut seen_ids: HashSet<String> = HashSet::new();
    for tid in &transaction_ids {
        if let Ok(t) = txn_repo::get(&conn, tid) {
            if t.ledger_id != ledger_id {
                continue;
            }
            if seen_ids.insert(t.id.clone()) {
                // Include the paired side too so we have a full emit list
                if let Some(ref pid) = t.transfer_pair_id {
                    if let Ok(p) = txn_repo::get_by_transfer_pair(&conn, pid, &t.id) {
                        if seen_ids.insert(p.id.clone()) {
                            pre_delete.push(p);
                        }
                    }
                }
                pre_delete.push(t);
            }
        }
    }

    let result = txn_domain::bulk_delete(&mut conn, &ledger_id, transaction_ids)?;

    for t in &pre_delete {
        events::emit(
            &app,
            EVENT_TRANSACTION_DELETED,
            TransactionDeletedPayload {
                transaction_id: t.id.clone(),
            },
        );
    }

    let mut accounts: HashSet<String> = HashSet::new();
    let mut months: HashSet<(i32, i32)> = HashSet::new();
    for t in &pre_delete {
        accounts.insert(t.account_id.clone());
        if t.budget_impact {
            months.insert(year_month_from_date(&t.date));
        }
    }
    for aid in &accounts {
        emit_running_balances(&app, &conn, aid);
    }
    for (y, m) in months {
        emit_budgets_invalidated(&app, &ledger_id, y, m);
    }

    Ok(result)
}

#[tauri::command]
pub fn transaction_bulk_make_transfer(
    app: AppHandle,
    state: State<'_, AppState>,
    ledger_id: String,
    transaction_ids: Vec<String>,
    to_account_id: String,
) -> Result<Vec<TransferResultDto>, AppError> {
    let mut conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;

    // Convert each selected transaction into a transfer to the destination account.
    // Each transaction becomes an outflow transfer to to_account_id.
    let mut results = Vec::new();

    let mut accounts_touched: HashSet<String> = HashSet::new();
    let mut months: HashSet<(i32, i32)> = HashSet::new();

    for id in &transaction_ids {
        let txn = match txn_repo::get(&conn, id) {
            Ok(t) => t,
            Err(_) => continue,
        };
        if txn.ledger_id != ledger_id || txn.transfer_pair_id.is_some() {
            continue;
        }

        let from_account_id = txn.account_id.clone();
        let amount = txn.amount_minor.unsigned_abs() as i64;
        let date = txn.date.clone();
        let memo = txn.memo.clone();
        let was_budget_impact = txn.budget_impact;
        let deleted_id = id.clone();

        // Delete the original transaction
        txn_domain::delete_transaction(&mut conn, &ledger_id, id)?;

        // Create a transfer from the transaction's account to the destination
        let result = transfer_domain::create_transfer(
            &mut conn,
            &ledger_id,
            CreateTransferInput {
                from_account_id: from_account_id.clone(),
                to_account_id: to_account_id.clone(),
                amount_minor: amount,
                date: date.clone(),
                memo,
            },
        )?;

        events::emit(
            &app,
            EVENT_TRANSACTION_DELETED,
            TransactionDeletedPayload {
                transaction_id: deleted_id,
            },
        );
        events::emit(
            &app,
            EVENT_TRANSACTION_CREATED,
            TransactionCreatedPayload {
                transaction: result.outflow_transaction.clone(),
            },
        );
        events::emit(
            &app,
            EVENT_TRANSACTION_CREATED,
            TransactionCreatedPayload {
                transaction: result.inflow_transaction.clone(),
            },
        );

        accounts_touched.insert(from_account_id);
        accounts_touched.insert(to_account_id.clone());
        if was_budget_impact
            || result.outflow_transaction.budget_impact
            || result.inflow_transaction.budget_impact
        {
            months.insert(year_month_from_date(&date));
        }

        results.push(TransferResultDto {
            outflow_transaction: result.outflow_transaction,
            inflow_transaction: result.inflow_transaction,
            transfer_pair_id: result.transfer_pair_id,
            transfer_type: result.transfer_type,
        });
    }

    for aid in &accounts_touched {
        emit_running_balances(&app, &conn, aid);
    }
    for (y, m) in months {
        emit_budgets_invalidated(&app, &ledger_id, y, m);
    }

    Ok(results)
}
