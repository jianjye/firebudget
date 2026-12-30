pub mod payloads;

use rusqlite::Connection;
use serde::Serialize;
use tauri::{AppHandle, Emitter};

use crate::db::repositories::transactions as txn_repo;
use crate::errors::AppError;

// Event names match desktop/src/lib/desktopEvents.ts.
pub const EVENT_RUNNING_BALANCES_UPDATED: &str = "running_balances_updated";
pub const EVENT_BUDGETS_UPDATED: &str = "budgets_updated";
pub const EVENT_CATEGORY_BUDGET_UPDATED: &str = "category_budget_updated";
pub const EVENT_TRANSACTION_CREATED: &str = "transaction_created";
pub const EVENT_TRANSACTION_UPDATED: &str = "transaction_updated";
pub const EVENT_TRANSACTION_DELETED: &str = "transaction_deleted";
pub const EVENT_IMPORT_COMPLETE: &str = "import_complete";
pub const EVENT_CATEGORY_DELETED: &str = "category_deleted";
pub const EVENT_CATEGORY_GROUP_DELETED: &str = "category_group_deleted";
pub const EVENT_RECURRING_TRANSACTIONS_CHANGED: &str = "recurring_transactions_changed";
pub const EVENT_CATEGORIES_CHANGED: &str = "categories_changed";

/// Emit a Tauri event. Errors are swallowed intentionally — an event emit
/// failure must not roll back a successful mutation.
pub fn emit<T: Serialize + Clone>(app: &AppHandle, event: &str, payload: T) {
    if let Err(e) = app.emit(event, payload) {
        eprintln!("[events] failed to emit {event}: {e}");
    }
}

/// Build a running_balances_updated payload by reading the account's current
/// transactions from the DB. Called after a mutation has committed.
pub fn build_running_balances_payload(
    conn: &Connection,
    account_id: &str,
) -> Result<payloads::RunningBalancesUpdatedPayload, AppError> {
    let txns = txn_repo::list_for_running_balance(conn, account_id, None)?;
    Ok(payloads::RunningBalancesUpdatedPayload {
        account_id: account_id.to_string(),
        transactions: txns
            .iter()
            .map(|t| payloads::RunningBalanceEntry {
                id: t.id.clone(),
                running_balance_minor: t.running_balance_minor,
            })
            .collect(),
    })
}

/// Lightweight "a budget mutation happened" payload. The frontend treats this
/// as a cache-invalidation signal and refetches the month summary on receipt.
#[derive(Debug, Clone, Serialize)]
pub struct BudgetsInvalidatedPayload {
    pub ledger_id: String,
    pub year: i32,
    pub month: i32,
}
