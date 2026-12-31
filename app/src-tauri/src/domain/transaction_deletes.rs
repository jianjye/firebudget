//! Atomic, guarded deletion of transactions for local agents
//! (`delete_transactions`). The preview runs the real deletion inside a
//! rolled-back SQLite transaction; a commit takes a safety backup first.
//!
//! - Deleting either side of a transfer deletes both sides.
//! - Starting Balance rows, generated loan interest and rows on closed
//!   accounts (either side of a transfer) are refused.
//! - Reconciled rows (either side) are reported as warnings and need
//!   `allow_reconciled` to commit.

use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::path::PathBuf;

use rusqlite::Connection;
use serde::Serialize;

use crate::db::repositories::{accounts, ledgers, transactions as repo};
use crate::domain::backup;
use crate::domain::transactions::{
    is_starting_balance, parse_year_month, recalculate_budget_for_transaction,
};
use crate::errors::AppError;
use crate::types::dto::TransactionDto;

pub const MAX_DELETE_ROWS: usize = 200;

#[derive(Debug, Clone)]
pub struct DeleteInput {
    pub transaction_ids: Vec<String>,
    pub dry_run: bool,
    pub allow_reconciled: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct DeletedRow {
    pub id: String,
    pub account_id: String,
    pub date: String,
    pub payee: String,
    pub category_id: Option<String>,
    pub amount_minor: i64,
    pub memo: Option<String>,
    pub reconciled: bool,
    /// For a transfer side that was not listed itself: the listed row it
    /// belongs to.
    pub counterpart_of: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct AccountBalanceChange {
    pub account_id: String,
    pub balance_before_minor: i64,
    pub balance_after_minor: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct DeleteProblem {
    pub index: usize,
    pub transaction_id: String,
    pub problem: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct DeleteWarning {
    pub transaction_id: String,
    pub code: &'static str,
    pub message: &'static str,
}

#[derive(Debug, Serialize)]
pub struct DeleteResult {
    pub dry_run: bool,
    /// Rows deleted, including transfer counterparts.
    pub deleted: Vec<DeletedRow>,
    pub accounts: Vec<AccountBalanceChange>,
    pub warnings: Vec<DeleteWarning>,
    #[serde(skip)]
    pub affected_accounts: Vec<String>,
    #[serde(skip)]
    pub affected_months: Vec<(i32, i32)>,
}

#[derive(Debug)]
pub enum DeleteError {
    InvalidRows(Vec<DeleteProblem>),
    Reconciled(Vec<DeleteWarning>),
    App(AppError),
}

impl From<AppError> for DeleteError {
    fn from(e: AppError) -> Self {
        Self::App(e)
    }
}

impl From<rusqlite::Error> for DeleteError {
    fn from(e: rusqlite::Error) -> Self {
        Self::App(e.into())
    }
}

/// Previews with `dry_run`; otherwise rechecks, takes a backup and commits
/// atomically. Dry runs and refused commits take no backup.
pub fn delete_with_snapshot(
    conn: &mut Connection,
    ledger_id: &str,
    input: DeleteInput,
    snapshot_dir: &dyn Fn() -> Result<PathBuf, AppError>,
) -> Result<DeleteResult, DeleteError> {
    let preview = delete_batch(
        conn,
        ledger_id,
        &DeleteInput {
            dry_run: true,
            ..input.clone()
        },
    )?;
    if input.dry_run {
        return Ok(preview);
    }
    if !preview.warnings.is_empty() && !input.allow_reconciled {
        return Err(DeleteError::Reconciled(preview.warnings));
    }
    let ledger = ledgers::get(conn, ledger_id)?;
    backup::create_safety_backup_at(conn, &ledger.name, &snapshot_dir()?)?;
    delete_batch(conn, ledger_id, &input)
}

fn row(t: &TransactionDto, counterpart_of: Option<&str>) -> DeletedRow {
    DeletedRow {
        id: t.id.clone(),
        account_id: t.account_id.clone(),
        date: t.date.clone(),
        payee: t.payee.clone(),
        category_id: t.category_id.clone(),
        amount_minor: t.amount_minor,
        memo: t.memo.clone(),
        reconciled: t.reconciled_at.is_some(),
        counterpart_of: counterpart_of.map(str::to_string),
    }
}

fn delete_batch(
    conn: &mut Connection,
    ledger_id: &str,
    input: &DeleteInput,
) -> Result<DeleteResult, DeleteError> {
    if input.transaction_ids.is_empty() || input.transaction_ids.len() > MAX_DELETE_ROWS {
        return Err(AppError::validation("transaction_ids must contain 1 to 200 IDs").into());
    }
    let tx = conn.transaction()?;
    let listed: HashSet<&str> = input.transaction_ids.iter().map(String::as_str).collect();
    let mut seen = HashSet::new();
    let mut problems = Vec::new();
    // Ordered by first appearance; a counterpart follows its listed side.
    let mut rows: Vec<(TransactionDto, Option<String>)> = Vec::new();
    let mut queued = HashSet::new();

    for (index, id) in input.transaction_ids.iter().enumerate() {
        let inspected = (|| -> Result<Vec<(TransactionDto, Option<String>)>, AppError> {
            if !seen.insert(id.clone()) {
                return Err(AppError::validation("Duplicate transaction_id in batch"));
            }
            let t = repo::get(&tx, id)
                .map_err(|_| AppError::not_found("Transaction not found in this budget"))?;
            if t.ledger_id != ledger_id {
                return Err(AppError::not_found("Transaction not found in this budget"));
            }
            if is_starting_balance(&t) {
                return Err(AppError::validation(
                    "Starting Balance rows cannot be deleted here; the user can delete them in FireBudget",
                ));
            }
            let mut sides = vec![(t.clone(), None)];
            if let Some(pair_id) = &t.transfer_pair_id {
                let pair = repo::get_by_transfer_pair(&tx, pair_id, &t.id)?;
                if pair.ledger_id != ledger_id
                    || t.transfer_account_id.as_deref() != Some(pair.account_id.as_str())
                    || pair.transfer_account_id.as_deref() != Some(t.account_id.as_str())
                {
                    return Err(AppError::validation("Transfer pair is inconsistent"));
                }
                // When both sides are listed, each is deleted as itself.
                if !listed.contains(pair.id.as_str()) {
                    sides.push((pair, Some(t.id.clone())));
                }
            }
            for (side, _) in &sides {
                if repo::is_loan_interest_generated(&tx, &side.id)? {
                    return Err(AppError::validation(
                        "Automatically generated loan transactions cannot be deleted",
                    ));
                }
                if accounts::get(&tx, &side.account_id)?.closed_at.is_some() {
                    return Err(AppError::validation(
                        "Cannot delete transactions on closed accounts",
                    ));
                }
            }
            Ok(sides)
        })();
        match inspected {
            Ok(sides) => {
                for side in sides {
                    if queued.insert(side.0.id.clone()) {
                        rows.push(side);
                    }
                }
            }
            Err(error) => problems.push(DeleteProblem {
                index,
                transaction_id: id.clone(),
                problem: error.to_string(),
            }),
        }
    }
    if !problems.is_empty() {
        return Err(DeleteError::InvalidRows(problems));
    }

    let warnings: Vec<DeleteWarning> = rows
        .iter()
        .filter(|(t, _)| t.reconciled_at.is_some())
        .map(|(t, counterpart_of)| DeleteWarning {
            transaction_id: t.id.clone(),
            code: "reconciled_transaction",
            message: if counterpart_of.is_some() {
                "The transfer counterpart is reconciled; deleting it changes a reconciled balance. Obtain the user's agreement first."
            } else {
                "This transaction is reconciled; deleting it changes a reconciled balance. Obtain the user's agreement first."
            },
        })
        .collect();
    if !input.dry_run && !warnings.is_empty() && !input.allow_reconciled {
        return Err(DeleteError::Reconciled(warnings)); // tx drops: rollback
    }

    let mut earliest: BTreeMap<String, String> = BTreeMap::new();
    let mut months = BTreeSet::new();
    for (t, _) in &rows {
        let entry = earliest
            .entry(t.account_id.clone())
            .or_insert_with(|| t.date.clone());
        if t.date < *entry {
            *entry = t.date.clone();
        }
        if t.budget_impact {
            months.insert(parse_year_month(&t.date));
        }
    }
    let balance_before: BTreeMap<String, i64> = earliest
        .keys()
        .map(|a| Ok((a.clone(), repo::account_balance(&tx, a)?)))
        .collect::<Result<_, AppError>>()?;

    for (t, _) in &rows {
        repo::delete(&tx, &t.id)?;
    }
    for (account_id, from) in &earliest {
        crate::domain::running_balances::recalculate(&tx, account_id, Some(from))?;
    }
    for (t, _) in &rows {
        recalculate_budget_for_transaction(&tx, ledger_id, t)?;
    }

    let mut balances = Vec::new();
    for (account_id, before) in &balance_before {
        balances.push(AccountBalanceChange {
            account_id: account_id.clone(),
            balance_before_minor: *before,
            balance_after_minor: repo::account_balance(&tx, account_id)?,
        });
    }
    let result = DeleteResult {
        dry_run: input.dry_run,
        deleted: rows
            .iter()
            .map(|(t, counterpart_of)| row(t, counterpart_of.as_deref()))
            .collect(),
        accounts: balances,
        warnings,
        affected_accounts: earliest.into_keys().collect(),
        affected_months: months.into_iter().collect(),
    };
    if input.dry_run {
        tx.rollback()?;
    } else {
        tx.commit()?;
    }
    Ok(result)
}
