//! Undo one MCP statement import (`revert_import`) from its journal
//! (`statement_import_journal`, written by `statement_import`).
//!
//! - `created` rows (and both sides of a created transfer) are deleted.
//! - `linked` transfers are deleted and the regular row they replaced is restored.
//! - `matched` rows lose the import tag and any cleared flag the import set.
//!
//! The revert refuses, changing nothing, if a row it would delete or restore
//! was edited, reconciled or used by a later import since. Clearing or
//! unclearing a created row afterwards does not block it.
//!
//! A created row that no longer exists (deleted, or converted in the app,
//! since) is skipped with an `already_removed` warning. When both sides
//! of a linked transfer are gone, the regular row it replaced is not restored
//! either. A row a later import replaced still blocks.

use std::collections::{BTreeMap, BTreeSet};
use std::path::PathBuf;

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;

use crate::db::repositories::{accounts, categories, ledgers, transactions as txn_repo};
use crate::domain::backup;
use crate::domain::timestamps::now_iso;
use crate::domain::transactions::{parse_year_month, recalculate_budget_for_transaction};
use crate::errors::AppError;
use crate::types::dto::TransactionDto;

#[derive(Debug, Clone, Serialize)]
pub struct RevertRow {
    pub id: String,
    pub account_id: String,
    pub date: String,
    pub payee: String,
    pub amount_minor: i64,
}

impl From<&TransactionDto> for RevertRow {
    fn from(t: &TransactionDto) -> Self {
        Self {
            id: t.id.clone(),
            account_id: t.account_id.clone(),
            date: t.date.clone(),
            payee: t.payee.clone(),
            amount_minor: t.amount_minor,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct AccountBalanceChange {
    pub account_id: String,
    pub balance_before_minor: i64,
    pub balance_after_minor: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct RevertWarning {
    pub transaction_id: String,
    pub code: &'static str,
    pub message: &'static str,
    /// The row as this import left it.
    pub row: RevertRow,
}

#[derive(Debug, Clone, Serialize)]
pub struct RevertProblem {
    pub transaction_id: String,
    pub problem: String,
}

#[derive(Debug, Serialize)]
pub struct RevertResult {
    pub dry_run: bool,
    pub import_id: String,
    pub source: String,
    /// Rows deleted, including both sides of transfers.
    pub removed: Vec<RevertRow>,
    /// Regular rows restored in place of a linked transfer counterpart.
    pub restored: Vec<RevertRow>,
    /// Matched rows whose import tag or import-set cleared flag is undone.
    pub untagged_ids: Vec<String>,
    pub uncleared_ids: Vec<String>,
    pub accounts: Vec<AccountBalanceChange>,
    /// Rows this import created that are already gone and were skipped.
    pub warnings: Vec<RevertWarning>,
    #[serde(skip)]
    pub affected_accounts: Vec<String>,
    #[serde(skip)]
    pub affected_months: Vec<(i32, i32)>,
}

#[derive(Debug)]
pub enum RevertError {
    /// Nothing changed; each listed row blocks the revert.
    Blocked(Vec<RevertProblem>),
    App(AppError),
}

impl From<AppError> for RevertError {
    fn from(e: AppError) -> Self {
        Self::App(e)
    }
}
impl From<rusqlite::Error> for RevertError {
    fn from(e: rusqlite::Error) -> Self {
        Self::App(AppError::from(e))
    }
}

struct Entry {
    kind: String,
    transaction_id: String,
    pair_transaction_id: Option<String>,
    tagged: bool,
    cleared_by_import: bool,
    original: Option<TransactionDto>,
    after: Option<TransactionDto>,
    pair_after: Option<TransactionDto>,
}

fn parse(json: Option<String>) -> Result<Option<TransactionDto>, AppError> {
    json.map(|j| serde_json::from_str(&j).map_err(|e| AppError::Internal(e.to_string())))
        .transpose()
}

/// True when a row differs from its post-import snapshot in anything except
/// its cleared flag and the derived running balance. A transfer's payee is
/// ignored because renaming an account rewrites it.
fn edited_since(now: &TransactionDto, then: &TransactionDto) -> bool {
    now.account_id != then.account_id
        || now.category_id != then.category_id
        || (now.payee != then.payee && now.transfer_pair_id.is_none())
        || now.memo != then.memo
        || now.amount_minor != then.amount_minor
        || now.date != then.date
        || now.transfer_pair_id != then.transfer_pair_id
        || now.transfer_account_id != then.transfer_account_id
        || now.transfer_type != then.transfer_type
        || now.budget_impact != then.budget_impact
        || now.recurring_occurrence_id != then.recurring_occurrence_id
        || now.import_id != then.import_id
}

/// Previews with `dry_run`; otherwise takes a backup (only when the revert
/// will be applied) and commits atomically.
pub fn revert_with_snapshot(
    conn: &mut Connection,
    ledger_id: &str,
    import_id: &str,
    dry_run: bool,
    snapshot_dir: &dyn Fn() -> Result<PathBuf, AppError>,
) -> Result<RevertResult, RevertError> {
    let preview = revert(conn, ledger_id, import_id, true)?;
    if dry_run {
        return Ok(preview);
    }
    let ledger = ledgers::get(conn, ledger_id)?;
    backup::create_safety_backup_at(conn, &ledger.name, &snapshot_dir()?)?;
    revert(conn, ledger_id, import_id, false)
}

fn revert(
    conn: &mut Connection,
    ledger_id: &str,
    import_id: &str,
    dry_run: bool,
) -> Result<RevertResult, RevertError> {
    let import: Option<(String, String, String)> = conn
        .query_row(
            "SELECT ledger_id, filename, status FROM imports WHERE id = ?1",
            [import_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?;
    let Some((import_ledger, source, status)) = import else {
        return Err(AppError::not_found(format!("import_id '{import_id}' not found")).into());
    };
    if import_ledger != ledger_id {
        return Err(AppError::not_found(format!("import_id '{import_id}' not found")).into());
    }
    if status == "reverted" {
        return Err(AppError::validation("This import has already been reverted").into());
    }
    let entries = load_entries(conn, import_id)?;
    if entries.is_empty() {
        return Err(AppError::validation(
            "This import has no revert record. Only MCP statement imports made since revert support was added can be reverted, and permanently deleting an account removes the record of every import that touched it. Restore a backup or fix the rows in FireBudget instead.",
        )
        .into());
    }

    let tx = conn.transaction()?;
    let mut problems = Vec::new();
    let mut to_delete: Vec<TransactionDto> = Vec::new();
    let mut to_restore: Vec<TransactionDto> = Vec::new();
    let mut untag: Vec<String> = Vec::new();
    let mut unclear: Vec<String> = Vec::new();
    let mut warnings: Vec<RevertWarning> = Vec::new();

    for e in &entries {
        let mut block = |id: &str, problem: &str| {
            problems.push(RevertProblem {
                transaction_id: id.to_string(),
                problem: problem.to_string(),
            })
        };
        if e.kind == "matched" {
            let Ok(t) = txn_repo::get(&tx, &e.transaction_id) else {
                // Deleted since: nothing to restore, unless a later import
                // replaced it and would bring it back with this import's marks.
                if e.tagged || e.cleared_by_import {
                    for later in later_imports_replacing(&tx, import_id, &e.transaction_id)? {
                        block(&e.transaction_id, &format!("row was replaced by later import {later}; revert that import first"));
                    }
                }
                continue;
            };
            // A cleared date that differs from the import's was set by someone else.
            let still_imports_clear = e.after.as_ref().is_some_and(|a| a.cleared_at == t.cleared_at);
            if e.cleared_by_import && t.cleared_at.is_some() && still_imports_clear {
                if t.reconciled_at.is_some() {
                    block(&t.id, "matched row was cleared by this import and has since been reconciled");
                    continue;
                }
                unclear.push(t.id.clone());
            }
            if e.tagged && t.import_id.as_deref() == Some(import_id) {
                untag.push(t.id.clone());
            }
            continue;
        }
        // created / linked: every row this import made must be as it left
        // them, or already gone.
        let sides = [
            (Some(&e.transaction_id), e.after.as_ref()),
            (e.pair_transaction_id.as_ref(), e.pair_after.as_ref()),
        ];
        let mut sides_present = 0;
        let mut gone: Vec<&TransactionDto> = Vec::new();
        for (id, then) in sides {
            let (Some(id), Some(then)) = (id, then) else {
                continue;
            };
            match txn_repo::get(&tx, id) {
                Err(_) => {
                    let replacing = later_imports_replacing(&tx, import_id, id)?;
                    for later in &replacing {
                        block(id, &format!("row was replaced by later import {later}; revert that import first"));
                    }
                    if replacing.is_empty() {
                        gone.push(then);
                    }
                    continue;
                }
                Ok(now) if now.reconciled_at.is_some() => block(id, "row created by this import is reconciled"),
                Ok(now) if edited_since(&now, then) => block(id, "row created by this import was edited since"),
                Ok(now) => to_delete.push(now),
            }
            sides_present += 1;
            for later in other_imports_using(&tx, import_id, id)? {
                block(id, &format!("row is used by later import {later}; revert that import first"));
            }
        }
        let linked_gone = e.kind == "linked" && sides_present == 0 && !gone.is_empty();
        for then in &gone {
            warnings.push(RevertWarning {
                transaction_id: then.id.clone(),
                code: "already_removed",
                message: if linked_gone {
                    "This row was deleted or converted since; it is skipped, and the regular row the import replaced with it is not restored."
                } else {
                    "This row was deleted or converted since; it is skipped. A row it was converted into stays."
                },
                row: RevertRow::from(*then),
            });
        }
        if e.kind == "linked" && !linked_gone {
            if let Some(original) = &e.original {
                if txn_repo::get(&tx, &original.id).is_ok() {
                    block(&original.id, "the replaced row already exists again");
                }
                if original.category_id.as_deref().is_some_and(|c| categories::get(&tx, c).is_err()) {
                    block(&original.id, "the replaced row's category has been deleted");
                }
                if let Some(occurrence) = &original.recurring_occurrence_id {
                    let exists: bool = tx.query_row(
                        "SELECT EXISTS (SELECT 1 FROM recurring_occurrences WHERE id = ?1)",
                        [occurrence],
                        |r| r.get(0),
                    )?;
                    if !exists {
                        block(&original.id, "the replaced row's recurring schedule has been deleted");
                    }
                }
                to_restore.push(original.clone());
            }
        }
    }
    for t in to_delete.iter().chain(&to_restore) {
        let problem = match accounts::get(&tx, &t.account_id) {
            Err(_) => Some("row is on an account that has been deleted"),
            Ok(a) if a.closed_at.is_some() => Some("row is on an account that has been closed; reopen it first"),
            Ok(_) => None,
        };
        if let Some(problem) = problem {
            problems.push(RevertProblem { transaction_id: t.id.clone(), problem: problem.into() });
        }
    }
    if !problems.is_empty() {
        return Err(RevertError::Blocked(problems));
    }

    let mut accounts: BTreeMap<String, String> = BTreeMap::new(); // account -> earliest date
    let mut months = BTreeSet::new();
    let mut remember = |t: &TransactionDto| {
        let e = accounts.entry(t.account_id.clone()).or_insert_with(|| t.date.clone());
        if t.date < *e {
            *e = t.date.clone();
        }
        months.insert(parse_year_month(&t.date));
    };
    for t in to_delete.iter().chain(&to_restore) {
        remember(t);
    }
    let balance_before: BTreeMap<String, i64> = accounts
        .keys()
        .map(|a| Ok((a.clone(), txn_repo::account_balance(&tx, a)?)))
        .collect::<Result<_, AppError>>()?;

    let now = now_iso();
    for t in &to_delete {
        txn_repo::delete(&tx, &t.id)?;
    }
    for t in &to_restore {
        txn_repo::insert(&tx, t)?;
    }
    for id in &untag {
        tx.execute(
            "UPDATE transactions SET import_id = NULL, updated_at = ?2 WHERE id = ?1",
            params![id, now],
        )?;
    }
    for id in &unclear {
        txn_repo::set_cleared_at(&tx, ledger_id, id, None, &now)?;
    }
    for (account_id, from) in &accounts {
        crate::domain::running_balances::recalculate(&tx, account_id, Some(from))?;
    }
    for t in to_delete.iter().chain(&to_restore) {
        recalculate_budget_for_transaction(&tx, ledger_id, t)?;
    }
    for id in untag.iter().chain(&unclear) {
        let t = txn_repo::get(&tx, id)?;
        accounts.entry(t.account_id.clone()).or_insert(t.date.clone());
        months.insert(parse_year_month(&t.date));
    }
    let mut balances = Vec::new();
    for (account_id, before) in &balance_before {
        balances.push(AccountBalanceChange {
            account_id: account_id.clone(),
            balance_before_minor: *before,
            balance_after_minor: txn_repo::account_balance(&tx, account_id)?,
        });
    }
    tx.execute(
        "UPDATE imports SET status = 'reverted', updated_at = ?2 WHERE id = ?1",
        params![import_id, now],
    )?;
    let result = RevertResult {
        dry_run,
        import_id: import_id.to_string(),
        source,
        removed: to_delete.iter().map(RevertRow::from).collect(),
        restored: to_restore.iter().map(RevertRow::from).collect(),
        untagged_ids: untag,
        uncleared_ids: unclear,
        accounts: balances,
        warnings,
        affected_accounts: accounts.into_keys().collect(),
        affected_months: months.into_iter().collect(),
    };
    if dry_run {
        tx.rollback()?;
    } else {
        tx.commit()?;
    }
    Ok(result)
}

fn load_entries(conn: &Connection, import_id: &str) -> Result<Vec<Entry>, AppError> {
    let mut stmt = conn.prepare(
        "SELECT kind, transaction_id, pair_transaction_id, tagged, cleared_by_import,
                original_json, after_json, pair_after_json
           FROM statement_import_journal WHERE import_id = ?1 ORDER BY seq",
    )?;
    let raw = stmt
        .query_map([import_id], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, Option<String>>(2)?,
                r.get::<_, i32>(3)? != 0,
                r.get::<_, i32>(4)? != 0,
                r.get::<_, Option<String>>(5)?,
                r.get::<_, Option<String>>(6)?,
                r.get::<_, Option<String>>(7)?,
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    raw.into_iter()
        .map(|(kind, id, pair, tagged, cleared, original, after, pair_after)| {
            Ok(Entry {
                kind,
                transaction_id: id,
                pair_transaction_id: pair,
                tagged,
                cleared_by_import: cleared,
                original: parse(original)?,
                after: parse(after)?,
                pair_after: parse(pair_after)?,
            })
        })
        .collect()
}

/// Other not-reverted imports that converted `transaction_id` into a transfer.
fn later_imports_replacing(
    conn: &Connection,
    import_id: &str,
    transaction_id: &str,
) -> Result<Vec<String>, AppError> {
    let mut stmt = conn.prepare(
        "SELECT DISTINCT j.import_id FROM statement_import_journal j
           JOIN imports i ON i.id = j.import_id
          WHERE j.import_id <> ?1 AND i.status <> 'reverted' AND j.kind = 'linked'
            AND json_extract(j.original_json, '$.id') = ?2",
    )?;
    let ids = stmt
        .query_map(params![import_id, transaction_id], |r| r.get(0))?
        .collect::<Result<Vec<String>, _>>()?;
    Ok(ids)
}

/// Other not-reverted imports whose journal references `transaction_id`.
fn other_imports_using(
    conn: &Connection,
    import_id: &str,
    transaction_id: &str,
) -> Result<Vec<String>, AppError> {
    let mut stmt = conn.prepare(
        "SELECT DISTINCT j.import_id FROM statement_import_journal j
           JOIN imports i ON i.id = j.import_id
          WHERE j.import_id <> ?1 AND i.status <> 'reverted'
            AND (j.transaction_id = ?2 OR j.pair_transaction_id = ?2)",
    )?;
    let ids = stmt
        .query_map(params![import_id, transaction_id], |r| r.get(0))?
        .collect::<Result<Vec<String>, _>>()?;
    Ok(ids)
}
