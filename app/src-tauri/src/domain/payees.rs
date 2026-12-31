//! Payee maintenance for agents: rename/merge payee names across transactions.
//!
//! Payees are plain names on transactions, so a merge is a rename of several
//! names into one. Only regular rows are renamed: transfers, Starting Balance,
//! generated loan rows and closed-account rows keep their names, as in
//! `edit_transactions`.

use std::path::PathBuf;

use rusqlite::{params, Connection};
use serde::Serialize;

use crate::db::repositories::ledgers;
use crate::domain::backup;
use crate::domain::timestamps::now_iso;
use crate::domain::transactions::STARTING_BALANCE_PAYEE;
use crate::errors::AppError;

pub const MAX_RENAME_SOURCES: usize = 50;
const LISTED_ROWS: usize = 200;

#[derive(Debug, Clone)]
pub struct RenameInput {
    pub from: Vec<String>,
    pub to: String,
    pub dry_run: bool,
    pub allow_reconciled: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct RenamedRow {
    pub id: String,
    pub account_id: String,
    pub date: String,
    pub amount_minor: i64,
    pub before: String,
    pub reconciled: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct RenameSource {
    pub from: String,
    pub count: usize,
    /// Rows with this name that keep it (closed accounts, generated loan rows).
    pub skipped: usize,
}

#[derive(Debug, Serialize)]
pub struct RenameResult {
    pub dry_run: bool,
    pub to: String,
    pub updated: usize,
    /// True when `to` was already in use, so the rename merges payees.
    pub merges_into_existing: bool,
    pub sources: Vec<RenameSource>,
    pub reconciled_ids: Vec<String>,
    /// At most 200 rows; `rows_truncated` says when more change.
    pub rows: Vec<RenamedRow>,
    pub rows_truncated: bool,
    #[serde(skip)]
    pub affected_months: Vec<(i32, i32)>,
}

#[derive(Debug)]
pub enum RenameError {
    /// Commit would rename reconciled rows without `allow_reconciled`.
    Reconciled(Vec<String>),
    App(AppError),
}

impl From<AppError> for RenameError {
    fn from(e: AppError) -> Self {
        Self::App(e)
    }
}
impl From<rusqlite::Error> for RenameError {
    fn from(e: rusqlite::Error) -> Self {
        Self::App(AppError::from(e))
    }
}

/// Rows a rename may change: regular, not Starting Balance, not generated, open account.
const RENAMABLE_SQL: &str = "t.transfer_pair_id IS NULL AND t.payee <> ?2
    AND NOT EXISTS (SELECT 1 FROM loan_interest_postings p WHERE p.transaction_id = t.id)
    AND a.closed_at IS NULL";

pub fn rename_with_snapshot(
    conn: &mut Connection,
    ledger_id: &str,
    input: RenameInput,
    snapshot_dir: &dyn Fn() -> Result<PathBuf, AppError>,
) -> Result<RenameResult, RenameError> {
    let mut preview = rename(conn, ledger_id, &RenameInput { dry_run: true, ..input.clone() })?;
    if input.dry_run {
        return Ok(preview);
    }
    if !preview.reconciled_ids.is_empty() && !input.allow_reconciled {
        return Err(RenameError::Reconciled(preview.reconciled_ids));
    }
    if preview.updated == 0 {
        preview.dry_run = false;
        return Ok(preview);
    }
    let ledger = ledgers::get(conn, ledger_id)?;
    backup::create_safety_backup_at(conn, &ledger.name, &snapshot_dir()?)?;
    rename(conn, ledger_id, &input)
}

fn rename(conn: &mut Connection, ledger_id: &str, input: &RenameInput) -> Result<RenameResult, RenameError> {
    let to = input.to.trim().to_string();
    if to.is_empty() {
        return Err(AppError::validation("to must not be empty").into());
    }
    if to.eq_ignore_ascii_case(STARTING_BALANCE_PAYEE) {
        return Err(AppError::validation("Starting Balance is a reserved payee name").into());
    }
    if input.from.is_empty() || input.from.len() > MAX_RENAME_SOURCES {
        return Err(AppError::validation(format!("from must list 1 to {MAX_RENAME_SOURCES} payee names")).into());
    }
    let mut froms: Vec<String> = Vec::new();
    for f in &input.from {
        let f = f.trim().to_string();
        if f.is_empty() {
            return Err(AppError::validation("from names must not be empty").into());
        }
        if !froms.iter().any(|x| x.eq_ignore_ascii_case(&f)) {
            froms.push(f);
        }
    }

    let tx = conn.transaction()?;
    let merges_into_existing: bool = tx.query_row(
        &format!(
            "SELECT EXISTS (SELECT 1 FROM transactions t JOIN accounts a ON a.id = t.account_id
              WHERE t.ledger_id = ?1 AND t.payee = ?3 AND {RENAMABLE_SQL})"
        ),
        params![ledger_id, STARTING_BALANCE_PAYEE, to],
        |r| r.get(0),
    )?;

    let mut sources = Vec::new();
    let mut rows = Vec::new();
    for from in &froms {
        let mut stmt = tx.prepare(&format!(
            "SELECT t.id, t.account_id, t.date, t.amount_minor, t.payee, t.reconciled_at IS NOT NULL
               FROM transactions t JOIN accounts a ON a.id = t.account_id
              WHERE t.ledger_id = ?1 AND LOWER(TRIM(t.payee)) = LOWER(?3) AND t.payee <> ?4
                AND {RENAMABLE_SQL}
              ORDER BY t.date, t.created_at, t.id"
        ))?;
        let found = stmt
            .query_map(params![ledger_id, STARTING_BALANCE_PAYEE, from, to], |r| {
                Ok(RenamedRow {
                    id: r.get(0)?,
                    account_id: r.get(1)?,
                    date: r.get(2)?,
                    amount_minor: r.get(3)?,
                    before: r.get(4)?,
                    reconciled: r.get(5)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        let total: i64 = tx.query_row(
            "SELECT COUNT(*) FROM transactions t
              WHERE t.ledger_id = ?1 AND t.transfer_pair_id IS NULL AND t.payee <> ?2
                AND LOWER(TRIM(t.payee)) = LOWER(?3) AND t.payee <> ?4",
            params![ledger_id, STARTING_BALANCE_PAYEE, from, to],
            |r| r.get(0),
        )?;
        sources.push(RenameSource {
            from: from.clone(),
            count: found.len(),
            skipped: (total as usize).saturating_sub(found.len()),
        });
        rows.extend(found);
    }

    let now = now_iso();
    let mut months = std::collections::BTreeSet::new();
    for r in &rows {
        tx.execute(
            "UPDATE transactions SET payee = ?2, updated_at = ?3 WHERE id = ?1",
            params![r.id, to, now],
        )?;
        months.insert(crate::domain::transactions::parse_year_month(&r.date));
    }
    let reconciled_ids: Vec<String> = rows.iter().filter(|r| r.reconciled).map(|r| r.id.clone()).collect();
    let updated = rows.len();
    let rows_truncated = rows.len() > LISTED_ROWS;
    rows.truncate(LISTED_ROWS);
    if input.dry_run {
        tx.rollback()?;
    } else {
        tx.commit()?;
    }
    Ok(RenameResult {
        dry_run: input.dry_run,
        to,
        updated,
        merges_into_existing,
        sources,
        reconciled_ids,
        rows,
        rows_truncated,
        affected_months: months.into_iter().collect(),
    })
}
