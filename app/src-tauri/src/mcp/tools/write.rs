//! Write MCP tools. Each maps a domain call and its typed errors onto the
//! spec's error codes; the financial rules live in `domain/`.

use std::collections::HashSet;
use std::path::{Path, PathBuf};

use rusqlite::Connection;
use serde::Deserialize;
use serde_json::{json, Value};

use super::{app_error, args, resolve_ledger, Effects, ToolError};
use crate::db::repositories::{accounts as account_repo, categories as cat_repo, category_groups};
use crate::domain::imports::statement_import_with_snapshot;
use crate::domain::{budgets, import_revert, payees, recurring};
use crate::domain::statement_import::{StatementImportError, StatementImportInput, StatementRow};
use crate::domain::transaction_deletes::{self, DeleteError, DeleteInput};
use crate::domain::transaction_edits::{self, EditError, EditInput, TransactionEdit};
use crate::domain::transactions::{
    reconcile_to_statement_preview, set_cleared_preview_checked, ClearError,
};
use crate::errors::AppError;

const MAX_CLEAR_IDS: usize = 1000;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ImportArgs {
    ledger_id: Option<String>,
    account_id: String,
    source: Option<String>,
    dry_run: bool,
    #[serde(default = "yes")]
    mark_cleared: bool,
    #[serde(default)]
    acknowledge_warnings: bool,
    rows: Vec<StatementRow>,
}

fn yes() -> bool {
    true
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct EditArgs {
    ledger_id: Option<String>,
    dry_run: bool,
    #[serde(default)]
    allow_reconciled: bool,
    rows: Vec<TransactionEdit>,
}

pub fn run_edit_transactions(
    conn: &mut Connection,
    a: Value,
    snapshot_dir: &dyn Fn() -> Result<PathBuf, AppError>,
) -> Result<(Value, Effects), ToolError> {
    let a: EditArgs = args(a)?;
    if a.rows.is_empty() || a.rows.len() > transaction_edits::MAX_EDIT_ROWS {
        return Err(ToolError::new(
            "invalid_arguments",
            "rows must contain 1 to 200 edits",
        ));
    }
    let ledger = resolve_ledger(conn, a.ledger_id)?;
    let result = transaction_edits::edit_with_snapshot(
        conn,
        &ledger,
        EditInput {
            dry_run: a.dry_run,
            allow_reconciled: a.allow_reconciled,
            rows: a.rows,
        },
        snapshot_dir,
    );
    let result = match result {
        Ok(result) => result,
        Err(EditError::InvalidRows(rows)) => return Err(ToolError {
            code: "invalid_rows".into(), message: "Some edits cannot be applied; nothing was updated. Fix every listed row and retry.".into(),
            rows: Some(json!(rows)),
        }),
        Err(EditError::Reconciled(rows)) => return Err(ToolError {
            code: "reconciled_locked".into(), message: "Some affected transactions are reconciled; nothing was updated. Show the preview and warnings, obtain the user's agreement, then commit with allow_reconciled=true.".into(),
            rows: Some(json!(rows)),
        }),
        Err(EditError::App(error)) => return Err(error.into()),
    };
    let mut effects = Effects::default();
    if !result.dry_run {
        if result.moved_accounts {
            // A moved row leaves one account's list and joins another's:
            // refresh everything, as an import does.
            effects.import_complete = Some((ledger.clone(), result.affected_months.clone()));
        }
        effects.updated_transactions = result
            .transactions
            .iter()
            .map(|change| crate::db::repositories::transactions::get(conn, &change.after.id))
            .collect::<Result<_, _>>()?;
        effects.running_balance_accounts = result.affected_accounts.clone();
        effects.budget_months = result
            .affected_months
            .iter()
            .map(|&(year, month)| (ledger.clone(), year, month))
            .collect();
    }
    let out = serde_json::to_value(result)
        .map_err(|error| ToolError::new("internal", error.to_string()))?;
    Ok((out, effects))
}

/// `snapshot_dir` comes from the tool host and is resolved only for a commit,
/// so dry runs have no filesystem side effects.
pub fn run_import_transactions(
    conn: &mut Connection,
    a: Value,
    snapshot_dir: &dyn Fn() -> Result<PathBuf, AppError>,
) -> Result<(Value, Effects), ToolError> {
    let dry_run = a.get("dry_run").and_then(Value::as_bool).unwrap_or(false);
    let snapshot_dir = if dry_run {
        PathBuf::new()
    } else {
        snapshot_dir()?
    };
    run_import_transactions_at(conn, a, &snapshot_dir)
}

/// `run_import_transactions` with a resolved snapshot directory (tests pass a tempdir).
pub(crate) fn run_import_transactions_at(
    conn: &mut Connection,
    a: Value,
    snapshot_dir: &Path,
) -> Result<(Value, Effects), ToolError> {
    let a: ImportArgs = args(a)?;
    let ledger = resolve_ledger(conn, a.ledger_id)?;
    let input = StatementImportInput {
        account_id: a.account_id,
        source: a.source,
        dry_run: a.dry_run,
        mark_cleared: a.mark_cleared,
        acknowledge_warnings: a.acknowledge_warnings,
        rows: a.rows,
    };
    match statement_import_with_snapshot(conn, &ledger, input, snapshot_dir) {
        Ok(r) => {
            let mut effects = Effects::default();
            if !r.dry_run {
                effects.running_balance_accounts = r.affected_accounts.clone();
                effects.import_complete = Some((ledger, r.affected_months.clone()));
            }
            let out = serde_json::to_value(&r)
                .map_err(|e| ToolError::new("internal", e.to_string()))?;
            Ok((out, effects))
        }
        Err(StatementImportError::InvalidRows(p)) => Err(ToolError {
            code: "invalid_rows".into(),
            message: format!(
                "{} row problem(s) found; nothing was imported. Fix every listed row and retry.",
                p.len()
            ),
            rows: Some(json!(p)),
        }),
        Err(StatementImportError::WarningsUnacknowledged(rows)) => Err(ToolError {
            code: "warnings_unacknowledged".into(),
            message: "Some rows may duplicate existing transactions; nothing was imported. Show them to the user, drop rows they want skipped, then retry with acknowledge_warnings=true.".into(),
            rows: Some(json!(rows)),
        }),
        Err(StatementImportError::App(e)) => Err(e.into()),
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CategoryArgs {
    ledger_id: Option<String>,
    group_id: String,
    name: String,
}

pub fn run_create_category(conn: &mut Connection, a: Value) -> Result<(Value, Effects), ToolError> {
    let a: CategoryArgs = args(a)?;
    let ledger = resolve_ledger(conn, a.ledger_id)?;
    let group = category_groups::get(conn, &a.group_id).map_err(|_| {
        ToolError::new(
            "invalid_arguments",
            format!("group_id '{}' not found; call list_categories", a.group_id),
        )
    })?;
    if group.ledger_id != ledger || group.is_system_category_group || group.is_hidden {
        return Err(ToolError::new(
            "invalid_arguments",
            "group_id must be a visible, non-built-in group in this budget; call list_categories",
        ));
    }
    let wanted = a.name.trim().to_lowercase();
    if wanted.is_empty() {
        return Err(ToolError::new(
            "invalid_arguments",
            "name must not be empty",
        ));
    }
    if let Some(existing) = cat_repo::list_by_group(conn, &group.id)?
        .into_iter()
        .find(|c| c.name.trim().to_lowercase() == wanted)
    {
        return Err(ToolError {
            code: "already_exists".into(),
            message: format!(
                "Category '{}' already exists in this group (id {}); use it instead.",
                existing.name, existing.id
            ),
            rows: Some(json!({"id": existing.id})),
        });
    }
    let c = crate::domain::categories::create_category(conn, &ledger, &group.id, &a.name)?;
    let effects = Effects {
        categories_changed: Some(ledger),
        ..Default::default()
    };
    Ok((
        json!({"id": c.id, "group_id": c.group_id, "name": c.name}),
        effects,
    ))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ClearArgs {
    ledger_id: Option<String>,
    transaction_ids: Vec<String>,
    cleared: bool,
    dry_run: bool,
}

pub fn run_set_cleared(conn: &mut Connection, a: Value) -> Result<(Value, Effects), ToolError> {
    let a: ClearArgs = args(a)?;
    if a.transaction_ids.is_empty() || a.transaction_ids.len() > MAX_CLEAR_IDS {
        return Err(ToolError::new(
            "invalid_arguments",
            "transaction_ids must contain 1 to 1000 IDs",
        ));
    }
    let ledger = resolve_ledger(conn, a.ledger_id)?;
    // Dedupe (first-seen order) so `updated` counts unique rows.
    let mut seen = HashSet::new();
    let ids: Vec<String> = a
        .transaction_ids
        .into_iter()
        .filter(|id| seen.insert(id.clone()))
        .collect();
    match set_cleared_preview_checked(conn, &ledger, &ids, a.cleared, a.dry_run) {
        Ok((result, updated)) => Ok((
            json!(result),
            Effects {
                updated_transactions: updated,
                ..Default::default()
            },
        )),
        Err(ClearError::Offenders(o)) => Err(ToolError {
            code: "invalid_rows".into(),
            message: "Some transactions cannot change; nothing was updated. Remove the listed IDs and retry.".into(),
            rows: Some(json!(o)),
        }),
        Err(ClearError::App(e)) => Err(e.into()),
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ReconcileArgs {
    ledger_id: Option<String>,
    account_id: String,
    statement_balance_minor: i64,
    dry_run: bool,
}

pub fn run_reconcile(conn: &mut Connection, a: Value) -> Result<(Value, Effects), ToolError> {
    let a: ReconcileArgs = args(a)?;
    let ledger = resolve_ledger(conn, a.ledger_id)?;
    let (result, updated) = reconcile_to_statement_preview(
        conn,
        &ledger,
        &a.account_id,
        a.statement_balance_minor,
        a.dry_run,
    )?;
    if !a.dry_run && !result.balances_match {
        return Err(ToolError {
            code: "balance_mismatch".into(),
            message: "Cleared balance does not equal the statement balance; nothing was locked. Find missing or extra cleared rows with list_transactions and preview corrections with set_cleared.".into(),
            rows: Some(json!({
                "cleared_balance_minor": result.cleared_balance_minor,
                "statement_balance_minor": result.statement_balance_minor,
                "difference_minor": result.difference_minor,
            })),
        });
    }
    Ok((
        json!(result),
        Effects {
            updated_transactions: updated,
            ..Default::default()
        },
    ))
}

fn invalid_rows<T: serde::Serialize>(message: &str, rows: T) -> ToolError {
    ToolError {
        code: "invalid_rows".into(),
        message: message.into(),
        rows: Some(json!(rows)),
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AssignRowArgs {
    /// Overrides the call's `month` for this row.
    month: Option<String>,
    category_id: String,
    assigned_minor: i64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AssignArgs {
    ledger_id: Option<String>,
    /// Default month for rows that do not name their own.
    month: Option<String>,
    dry_run: bool,
    rows: Vec<AssignRowArgs>,
}

const ASSIGN_ROWS_INVALID: &str =
    "Some rows cannot be assigned; nothing was changed. Fix every listed row and retry.";

/// Previews or commits assigned amounts across one or more months. Commits take
/// no backup: the preview shows the previous amounts, as with a budget edit in
/// the app.
pub fn run_set_budget_amounts(conn: &mut Connection, a: Value) -> Result<(Value, Effects), ToolError> {
    let a: AssignArgs = args(a)?;
    let ledger = resolve_ledger(conn, a.ledger_id)?;
    let default_month = a.month.as_deref().map(super::read::parse_month).transpose()?;
    let mut rows = Vec::with_capacity(a.rows.len());
    let mut problems = Vec::new();
    for (index, r) in a.rows.into_iter().enumerate() {
        let month = match r.month.as_deref() {
            Some(m) => super::read::parse_month(m).map_err(|e| e.message),
            None => default_month.ok_or_else(|| "month missing; set it on the row or the call".to_string()),
        };
        match month {
            Ok((year, month)) => rows.push(budgets::AssignRow {
                year,
                month,
                category_id: r.category_id,
                assigned_minor: r.assigned_minor,
            }),
            Err(problem) => problems.push(budgets::AssignProblem { index, category_id: r.category_id, problem }),
        }
    }
    if !problems.is_empty() {
        return Err(invalid_rows(ASSIGN_ROWS_INVALID, problems));
    }
    let result = budgets::assign_budgets(conn, &ledger, &rows, a.dry_run).map_err(|e| match e {
        budgets::AssignError::InvalidRows(rows) => invalid_rows(ASSIGN_ROWS_INVALID, rows),
        budgets::AssignError::App(e) => app_error(e, "invalid_arguments"),
    })?;
    let mut effects = Effects::default();
    if !a.dry_run && result.updated > 0 {
        // The UI refreshes the whole budget on any budgets event, so one for the
        // earliest month is enough.
        if let Some((y, m)) = rows.iter().map(|r| (r.year, r.month)).min() {
            effects.budget_months = vec![(ledger, y, m)];
        }
    }
    Ok((json!(result), effects))
}

/// Effects for changes that can touch many rows across accounts: a full
/// refresh (`import_complete`) plus running balances.
fn broad_refresh(ledger: String, accounts: Vec<String>, months: Vec<(i32, i32)>) -> Effects {
    Effects {
        running_balance_accounts: accounts,
        import_complete: Some((ledger, months)),
        ..Default::default()
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RenameArgs {
    ledger_id: Option<String>,
    from: Vec<String>,
    to: String,
    dry_run: bool,
    #[serde(default)]
    allow_reconciled: bool,
}

pub fn run_rename_payee(
    conn: &mut Connection,
    a: Value,
    snapshot_dir: &dyn Fn() -> Result<PathBuf, AppError>,
) -> Result<(Value, Effects), ToolError> {
    let a: RenameArgs = args(a)?;
    let ledger = resolve_ledger(conn, a.ledger_id)?;
    let input = payees::RenameInput {
        from: a.from,
        to: a.to,
        dry_run: a.dry_run,
        allow_reconciled: a.allow_reconciled,
    };
    let result = match payees::rename_with_snapshot(conn, &ledger, input, snapshot_dir) {
        Ok(r) => r,
        Err(payees::RenameError::Reconciled(ids)) => return Err(ToolError {
            code: "reconciled_locked".into(),
            message: "Some rows to rename are reconciled; nothing was changed. Show the preview, obtain the user's agreement, then commit with allow_reconciled=true.".into(),
            rows: Some(json!(ids)),
        }),
        Err(payees::RenameError::App(e)) => return Err(app_error(e, "invalid_arguments")),
    };
    let effects = if result.dry_run || result.updated == 0 {
        Effects::default()
    } else {
        // Payee names do not change balances; refresh lists only.
        broad_refresh(ledger, vec![], result.affected_months.clone())
    };
    Ok((json!(result), effects))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct DeleteArgs {
    ledger_id: Option<String>,
    transaction_ids: Vec<String>,
    dry_run: bool,
    #[serde(default)]
    allow_reconciled: bool,
}

pub fn run_delete_transactions(
    conn: &mut Connection,
    a: Value,
    snapshot_dir: &dyn Fn() -> Result<PathBuf, AppError>,
) -> Result<(Value, Effects), ToolError> {
    let a: DeleteArgs = args(a)?;
    if a.transaction_ids.is_empty() || a.transaction_ids.len() > transaction_deletes::MAX_DELETE_ROWS {
        return Err(ToolError::new(
            "invalid_arguments",
            "transaction_ids must contain 1 to 200 IDs",
        ));
    }
    let ledger = resolve_ledger(conn, a.ledger_id)?;
    let input = DeleteInput {
        transaction_ids: a.transaction_ids,
        dry_run: a.dry_run,
        allow_reconciled: a.allow_reconciled,
    };
    let result = match transaction_deletes::delete_with_snapshot(conn, &ledger, input, snapshot_dir) {
        Ok(r) => r,
        Err(DeleteError::InvalidRows(rows)) => return Err(invalid_rows(
            "Some transactions cannot be deleted; nothing was deleted. Remove or fix every listed ID and retry.",
            rows,
        )),
        Err(DeleteError::Reconciled(rows)) => return Err(ToolError {
            code: "reconciled_locked".into(),
            message: "Some rows to delete are reconciled; nothing was deleted. Show the preview and warnings, obtain the user's agreement, then commit with allow_reconciled=true.".into(),
            rows: Some(json!(rows)),
        }),
        Err(DeleteError::App(e)) => return Err(app_error(e, "invalid_arguments")),
    };
    let effects = if result.dry_run {
        Effects::default()
    } else {
        broad_refresh(ledger, result.affected_accounts.clone(), result.affected_months.clone())
    };
    Ok((json!(result), effects))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CreateAccountArgs {
    ledger_id: Option<String>,
    name: String,
    #[serde(rename = "type")]
    account_type: String,
    transfer_category_id: Option<String>,
    opening_balance_minor: Option<i64>,
    opening_date: Option<String>,
    dry_run: bool,
}

/// Previews (in a rolled-back transaction) or creates an account through the
/// app's own domain path. Creating adds rows without changing existing ones,
/// so a commit takes no backup.
pub fn run_create_account(conn: &mut Connection, a: Value) -> Result<(Value, Effects), ToolError> {
    let a: CreateAccountArgs = args(a)?;
    let ledger = resolve_ledger(conn, a.ledger_id)?;
    let wanted = a.name.trim().to_lowercase();
    if let Some(existing) = account_repo::list(conn, &ledger)?
        .into_iter()
        .find(|acc| acc.name.trim().to_lowercase() == wanted)
    {
        return Err(ToolError {
            code: "already_exists".into(),
            message: format!(
                "Account '{}' already exists in this budget (id {}{}); use it instead.",
                existing.name,
                existing.id,
                if existing.closed_at.is_some() { ", closed" } else { "" }
            ),
            rows: Some(json!({"id": existing.id})),
        });
    }
    if let Some(date) = a.opening_date.as_deref() {
        crate::domain::transactions::validate_date_format(date)
            .map_err(|e| app_error(e, "invalid_arguments"))?;
        if date > crate::domain::timestamps::today_local().format("%Y-%m-%d").to_string().as_str() {
            return Err(ToolError::new(
                "invalid_arguments",
                "opening_date must not be in the future",
            ));
        }
    }
    let input = crate::types::dto::CreateAccountInput {
        name: a.name,
        account_type: a.account_type,
        transfer_category_id: a.transfer_category_id,
        opening_balance_minor: a.opening_balance_minor,
    };
    let tx = conn.transaction().map_err(AppError::from)?;
    let (account, starting) = crate::domain::accounts::create_account_in_tx(
        &tx,
        &ledger,
        input,
        a.opening_date.as_deref(),
    )
    .map_err(|e| app_error(e, "invalid_arguments"))?;
    if a.dry_run {
        tx.rollback().map_err(AppError::from)?;
    } else {
        tx.commit().map_err(AppError::from)?;
    }
    let out = json!({
        "dry_run": a.dry_run,
        "account": {
            // A preview's id is discarded; the commit assigns a new one.
            "id": if a.dry_run { Value::Null } else { json!(account.id) },
            "name": account.name,
            "type": account.account_type,
            "transfer_category_id": account.transfer_category_id,
        },
        "starting_balance": {
            "date": starting.date,
            "amount_minor": starting.amount_minor,
            "category_id": starting.category_id,
            "budget_impact": starting.budget_impact,
        },
    });
    let effects = if a.dry_run {
        Effects::default()
    } else {
        let months = if starting.budget_impact {
            vec![crate::domain::transactions::parse_year_month(&starting.date)]
        } else {
            vec![]
        };
        broad_refresh(ledger, vec![account.id], months)
    };
    Ok((out, effects))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RevertArgs {
    ledger_id: Option<String>,
    import_id: String,
    dry_run: bool,
}

pub fn run_revert_import(
    conn: &mut Connection,
    a: Value,
    snapshot_dir: &dyn Fn() -> Result<PathBuf, AppError>,
) -> Result<(Value, Effects), ToolError> {
    let a: RevertArgs = args(a)?;
    let ledger = resolve_ledger(conn, a.ledger_id)?;
    match import_revert::revert_with_snapshot(conn, &ledger, &a.import_id, a.dry_run, snapshot_dir) {
        Ok(r) => {
            let effects = if r.dry_run {
                Effects::default()
            } else {
                broad_refresh(ledger, r.affected_accounts.clone(), r.affected_months.clone())
            };
            Ok((json!(r), effects))
        }
        Err(import_revert::RevertError::Blocked(rows)) => Err(ToolError {
            code: "revert_blocked".into(),
            message: "This import cannot be reverted because rows changed after it; nothing was changed. Resolve each listed row, or revert the later import it names, then retry; otherwise restore the backup taken before the import.".into(),
            rows: Some(json!(rows)),
        }),
        Err(import_revert::RevertError::App(e)) => Err(app_error(e, "not_revertible")),
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RecurringEndDateArgs {
    ledger_id: Option<String>,
    rule_id: String,
    /// A YYYY-MM-DD date, or null to clear. Required so clearing is explicit.
    end_date: Value,
    dry_run: bool,
}

/// Preview or set/clear a recurring rule's end date (inclusive). Entered rows
/// are never touched; upcoming dates past the end date stop being generated.
pub fn run_set_recurring_end_date(
    conn: &mut Connection,
    a: Value,
) -> Result<(Value, Effects), ToolError> {
    let a: RecurringEndDateArgs = args(a)?;
    let ledger = resolve_ledger(conn, a.ledger_id)?;
    let end_date = match &a.end_date {
        Value::Null => None,
        Value::String(date) => {
            crate::domain::transactions::validate_date_format(date).map_err(|_| {
                ToolError::new(
                    "invalid_arguments",
                    format!("end_date '{date}' is not a YYYY-MM-DD date"),
                )
            })?;
            Some(date.as_str())
        }
        _ => {
            return Err(ToolError::new(
                "invalid_arguments",
                "end_date must be a YYYY-MM-DD date or null",
            ))
        }
    };
    let not_found = || {
        ToolError::new(
            "not_found",
            format!(
                "rule_id '{}' not found; read rule_id from list_scheduled",
                a.rule_id
            ),
        )
    };
    let rule = match crate::db::repositories::recurring_transactions::get(conn, &a.rule_id) {
        Ok(rule) if rule.ledger_id == ledger => rule,
        Ok(_) | Err(AppError::NotFound(_)) => return Err(not_found()),
        Err(e) => return Err(e.into()),
    };
    let change = recurring::set_end_date(conn, &ledger, &rule.id, end_date, a.dry_run)
        .map_err(|e| app_error(e, "invalid_arguments"))?;
    let r = &change.rule;
    let out = json!({
        "dry_run": a.dry_run,
        "changed": change.changed,
        "rule": {
            "rule_id": r.id,
            "kind": r.rule_kind,
            "account_id": r.source_account_id,
            "transfer_account_id": r.destination_account_id,
            "payee": r.payee,
            "amount_minor": r.amount_minor,
            "schedule": format!("every {} {} from {}", r.interval_count, r.interval_unit, r.start_date),
            "next_date": r.next_date,
            "end_date": r.end_date,
        },
        "end_date_before": change.end_date_before,
        "end_date_after": change.end_date_after,
        "removed_upcoming": change.removed_upcoming,
        "removed_more": change.removed_more,
        "added_upcoming": change.added_upcoming,
        "added_more": change.added_more,
        "ended": change.ended_after,
    });
    let effects = Effects {
        recurring_changed: (!a.dry_run && change.changed).then_some(ledger),
        ..Default::default()
    };
    Ok((out, effects))
}
