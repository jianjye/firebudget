//! Atomic partial edits for local agents. Preview uses the real mutation path
//! inside a rolled-back SQLite transaction; commits require a safety snapshot.

use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::path::PathBuf;

use rusqlite::Connection;
use serde::{Deserialize, Deserializer, Serialize};

use crate::db::repositories::{
    accounts, categories, category_groups, ledgers, transactions as repo,
};
use crate::domain::{backup, transactions};
use crate::errors::AppError;
use crate::types::dto::{TransactionDto, UpdateTransactionInput};
use crate::types::system_category::SystemCategory;

pub const MAX_EDIT_ROWS: usize = 200;

// Omission preserves a field. Null is only supported for category_id, where it
// deliberately removes the category rather than silently acting as omission.
fn present<'de, D, T>(d: D) -> Result<Option<T>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    T::deserialize(d).map(Some)
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Changes {
    #[serde(default, deserialize_with = "present")]
    pub memo: Option<String>,
    #[serde(default, deserialize_with = "present")]
    pub payee: Option<String>,
    #[serde(default, deserialize_with = "present")]
    pub category_id: Option<Option<String>>,
    #[serde(default, deserialize_with = "present")]
    pub date: Option<String>,
    #[serde(default, deserialize_with = "present")]
    pub amount_minor: Option<i64>,
    /// Moves a regular row to another open account in the same budget.
    #[serde(default, deserialize_with = "present")]
    pub account_id: Option<String>,
}

impl Changes {
    fn is_empty(&self) -> bool {
        self.memo.is_none()
            && self.payee.is_none()
            && self.category_id.is_none()
            && self.date.is_none()
            && self.amount_minor.is_none()
            && self.account_id.is_none()
    }

    fn input(&self) -> UpdateTransactionInput {
        UpdateTransactionInput {
            memo: self.memo.clone(),
            payee: self.payee.clone(),
            category_id: self.category_id.clone().flatten(),
            date: self.date.clone(),
            amount_minor: self.amount_minor,
            account_id: self.account_id.clone(),
        }
    }

    fn changes_transaction(&self, t: &TransactionDto) -> bool {
        self.memo
            .as_ref()
            .is_some_and(|v| t.memo.as_ref() != Some(v))
            || self.payee.as_ref().is_some_and(|v| v.trim() != t.payee)
            || self
                .category_id
                .as_ref()
                .is_some_and(|v| v != &t.category_id)
            || self.date.as_ref().is_some_and(|v| v != &t.date)
            || self.amount_minor.is_some_and(|v| v != t.amount_minor)
            || self.account_id.as_ref().is_some_and(|v| v != &t.account_id)
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TransactionEdit {
    pub transaction_id: String,
    pub changes: Changes,
}

#[derive(Debug, Clone)]
pub struct EditInput {
    pub dry_run: bool,
    pub allow_reconciled: bool,
    pub rows: Vec<TransactionEdit>,
}

#[derive(Debug, Serialize)]
pub struct RowProblem {
    pub index: usize,
    pub transaction_id: String,
    pub problem: String,
}

#[derive(Debug)]
pub enum EditError {
    InvalidRows(Vec<RowProblem>),
    Reconciled(Vec<EditWarning>),
    App(AppError),
}

impl From<AppError> for EditError {
    fn from(error: AppError) -> Self {
        Self::App(error)
    }
}

impl From<rusqlite::Error> for EditError {
    fn from(error: rusqlite::Error) -> Self {
        Self::App(error.into())
    }
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct TransactionState {
    pub id: String,
    pub account_id: String,
    pub category_id: Option<String>,
    pub payee: String,
    pub memo: Option<String>,
    pub amount_minor: i64,
    pub date: String,
    pub cleared: bool,
    pub reconciled: bool,
}

impl From<&TransactionDto> for TransactionState {
    fn from(t: &TransactionDto) -> Self {
        Self {
            id: t.id.clone(),
            account_id: t.account_id.clone(),
            category_id: t.category_id.clone(),
            payee: t.payee.clone(),
            memo: t.memo.clone(),
            amount_minor: t.amount_minor,
            date: t.date.clone(),
            cleared: t.cleared_at.is_some(),
            reconciled: t.reconciled_at.is_some(),
        }
    }
}

#[derive(Debug, Serialize)]
pub struct TransactionChange {
    pub before: TransactionState,
    pub after: TransactionState,
}

#[derive(Debug, Serialize)]
pub struct EditWarning {
    pub transaction_id: String,
    pub code: &'static str,
    pub financial_change: bool,
    pub message: &'static str,
}

#[derive(Debug, Serialize)]
pub struct EditResult {
    pub dry_run: bool,
    /// Number of changed transactions, including changed transfer counterparts.
    pub updated: usize,
    pub transactions: Vec<TransactionChange>,
    pub warnings: Vec<EditWarning>,
    pub affected_accounts: Vec<String>,
    pub affected_months: Vec<(i32, i32)>,
    /// True when any row moved to another account.
    #[serde(skip)]
    pub moved_accounts: bool,
}

/// The resolver is deliberately called only after a valid, non-noop preview.
/// Dry runs and rejected commits create neither directories nor backups.
pub fn edit_with_snapshot(
    conn: &mut Connection,
    ledger_id: &str,
    input: EditInput,
    snapshot_dir: &dyn Fn() -> Result<PathBuf, AppError>,
) -> Result<EditResult, EditError> {
    let mut preview = edit_batch(
        conn,
        ledger_id,
        &EditInput {
            dry_run: true,
            ..input.clone()
        },
    )?;
    if input.dry_run {
        return Ok(preview);
    }
    if !preview.warnings.is_empty() && !input.allow_reconciled {
        return Err(EditError::Reconciled(preview.warnings));
    }
    if preview.updated == 0 {
        preview.dry_run = false;
        return Ok(preview);
    }
    let ledger = ledgers::get(conn, ledger_id)?;
    backup::create_safety_backup_at(conn, &ledger.name, &snapshot_dir()?)?;
    edit_batch(conn, ledger_id, &input)
}

fn financial_changed(before: &TransactionState, after: &TransactionState) -> bool {
    before.amount_minor != after.amount_minor
        || before.date != after.date
        || before.category_id != after.category_id
        || before.account_id != after.account_id
}

fn edit_batch(
    conn: &mut Connection,
    ledger_id: &str,
    input: &EditInput,
) -> Result<EditResult, EditError> {
    if input.rows.is_empty() || input.rows.len() > MAX_EDIT_ROWS {
        return Err(AppError::validation("rows must contain 1 to 200 edits").into());
    }
    let tx = conn.transaction()?;
    let mut seen_ids = HashSet::new();
    let mut seen_pairs = HashSet::new();
    let mut before = BTreeMap::<String, TransactionDto>::new();
    let mut problems = Vec::new();
    // Validate and capture *every* original before any row is changed.
    for (index, row) in input.rows.iter().enumerate() {
        let inspected = (|| -> Result<(), AppError> {
            if row.changes.is_empty() {
                return Err(AppError::validation("changes must not be empty"));
            }
            if !seen_ids.insert(row.transaction_id.clone()) {
                return Err(AppError::validation("Duplicate transaction_id in batch"));
            }
            let t = repo::get(&tx, &row.transaction_id)?;
            if t.ledger_id != ledger_id {
                return Err(AppError::not_found("Transaction not found in this budget"));
            }
            if let Some(target) = &row.changes.account_id {
                if t.transfer_pair_id.is_some() && target != &t.account_id {
                    return Err(AppError::validation(
                        "Transfers cannot move between accounts; delete the transfer with delete_transactions and import it again on the right account",
                    ));
                }
                let account = accounts::get(&tx, target).map_err(|_| {
                    AppError::validation("account_id not found in this budget; call list_accounts")
                })?;
                if account.ledger_id != ledger_id {
                    return Err(AppError::validation(
                        "account_id not found in this budget; call list_accounts",
                    ));
                }
                if account.closed_at.is_some() {
                    return Err(AppError::validation(
                        "Cannot move transactions to a closed account",
                    ));
                }
            }
            let mut touched = vec![t.clone()];
            if let Some(pair_id) = &t.transfer_pair_id {
                if !seen_pairs.insert(pair_id.clone()) {
                    return Err(AppError::validation(
                        "Submit only one side of a transfer pair per batch",
                    ));
                }
                let pair = repo::get_by_transfer_pair(&tx, pair_id, &t.id)?;
                if pair.ledger_id != ledger_id
                    || t.transfer_account_id.as_deref() != Some(pair.account_id.as_str())
                    || pair.transfer_account_id.as_deref() != Some(t.account_id.as_str())
                {
                    return Err(AppError::validation("Transfer pair is inconsistent"));
                }
                touched.push(pair);
            }
            for touched_row in touched {
                if repo::is_loan_interest_generated(&tx, &touched_row.id)? {
                    return Err(AppError::validation(
                        "Automatically generated loan transactions cannot be edited",
                    ));
                }
                if accounts::get(&tx, &touched_row.account_id)?
                    .closed_at
                    .is_some()
                {
                    return Err(AppError::validation(
                        "Cannot edit transactions on closed accounts",
                    ));
                }
                before.insert(touched_row.id.clone(), touched_row);
            }
            if let Some(Some(id)) = &row.changes.category_id {
                let cat = categories::get(&tx, id)?;
                let group = category_groups::get(&tx, &cat.group_id)?;
                if cat.ledger_id != ledger_id
                    || cat.is_hidden
                    || group.is_hidden
                    || (cat.is_system_category
                        && cat.system_key.as_deref() != Some(SystemCategory::Inflow.key()))
                {
                    return Err(AppError::validation(
                        "Category must be visible and assignable in this budget",
                    ));
                }
            }
            Ok(())
        })();
        if let Err(error) = inspected {
            problems.push(RowProblem {
                index,
                transaction_id: row.transaction_id.clone(),
                problem: error.to_string(),
            });
        }
    }
    if !problems.is_empty() {
        return Err(EditError::InvalidRows(problems));
    }

    // The shared updater performs the same Starting Balance, transfer, account,
    // date, amount and budget validation as desktop edits, without committing.
    for (index, row) in input.rows.iter().enumerate() {
        if !row
            .changes
            .changes_transaction(&before[&row.transaction_id])
        {
            continue;
        }
        let mut update = row.changes.input();
        // Naming the row's current account is not a move; the updater would
        // refuse it on a transfer.
        if update.account_id.as_deref() == Some(before[&row.transaction_id].account_id.as_str()) {
            update.account_id = None;
        }
        if let Err(error) = transactions::update_transaction_in_tx(
            &tx,
            ledger_id,
            &row.transaction_id,
            update,
            row.changes.category_id == Some(None),
        ) {
            return Err(EditError::InvalidRows(vec![RowProblem {
                index,
                transaction_id: row.transaction_id.clone(),
                problem: error.to_string(),
            }]));
        }
    }

    let mut changes = Vec::new();
    let mut warnings = Vec::new();
    let mut affected_accounts = BTreeSet::new();
    let mut affected_months = BTreeSet::new();
    for original in before.values() {
        let current = repo::get(&tx, &original.id)?;
        let old = TransactionState::from(original);
        let new = TransactionState::from(&current);
        if old == new {
            continue;
        }
        let financial = financial_changed(&old, &new);
        if old.reconciled {
            warnings.push(EditWarning { transaction_id: old.id.clone(), code: "reconciled_transaction",
                financial_change: financial,
                message: if financial { "Editing this reconciled transaction may invalidate statement balances and budget history." }
                    else { "This transaction is reconciled; obtain the user's agreement before overriding its lock." },
            });
        }
        if old.date != new.date
            || old.amount_minor != new.amount_minor
            || old.account_id != new.account_id
        {
            affected_accounts.insert(original.account_id.clone());
            affected_accounts.insert(current.account_id.clone());
        }
        if financial {
            for t in [original, &current] {
                if t.budget_impact {
                    let date = chrono::NaiveDate::parse_from_str(&t.date, "%Y-%m-%d")
                        .map_err(|_| AppError::validation("Transaction has an invalid date"))?;
                    use chrono::Datelike;
                    affected_months.insert((date.year(), date.month() as i32));
                }
            }
        }
        changes.push(TransactionChange {
            before: old,
            after: new,
        });
    }
    // A reconciled counterpart protects the pair even when only the source's
    // payee changes (and the counterpart itself therefore stays unchanged).
    for original in before.values().filter(|t| t.reconciled_at.is_some()) {
        if warnings.iter().any(|w| w.transaction_id == original.id) {
            continue;
        }
        let Some(pair_id) = &original.transfer_pair_id else {
            continue;
        };
        let pair_changes: Vec<_> = changes
            .iter()
            .filter(|change| before[&change.before.id].transfer_pair_id.as_ref() == Some(pair_id))
            .collect();
        if !pair_changes.is_empty() {
            warnings.push(EditWarning {
                transaction_id: original.id.clone(), code: "reconciled_transaction",
                financial_change: pair_changes.iter().any(|c| financial_changed(&c.before, &c.after)),
                message: "The transfer counterpart is reconciled; obtain the user's agreement before overriding its lock.",
            });
        }
    }
    if !input.dry_run && !warnings.is_empty() && !input.allow_reconciled {
        return Err(EditError::Reconciled(warnings)); // tx drops: rollback
    }
    // No-op edits must not advance timestamps or trigger backup/event churn.
    if input.dry_run || changes.is_empty() {
        tx.rollback()?;
    } else {
        tx.commit()?;
    }
    let moved_accounts = changes.iter().any(|c| c.before.account_id != c.after.account_id);
    Ok(EditResult {
        dry_run: input.dry_run,
        moved_accounts,
        updated: changes.len(),
        transactions: changes,
        warnings,
        affected_accounts: affected_accounts.into_iter().collect(),
        affected_months: affected_months.into_iter().collect(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::{
        accounts as account_domain, categories as category_domain, ledgers as ledger_domain,
    };
    use crate::types::dto::{
        CreateAccountInput, CreateLedgerInput, CreateTransactionInput, CreateTransferInput,
    };
    use serde_json::json;

    struct Fx {
        conn: Connection,
        dir: tempfile::TempDir,
        ledger: String,
        account: String,
        other: String,
        category: String,
    }

    fn fx() -> Fx {
        let dir = tempfile::tempdir().unwrap();
        let mut conn = crate::db::connection::open_connection(&dir.path().join("app.db")).unwrap();
        crate::db::migrations::run_all(&conn).unwrap();
        let ledger = ledger_domain::create_ledger(
            &mut conn,
            CreateLedgerInput {
                name: "Test".into(),
                description: None,
                currency: None,
                date_format: None,
                number_format: None,
            },
        )
        .unwrap()
        .id;
        let group = category_domain::create_category_group(&conn, &ledger, "Spending")
            .unwrap()
            .id;
        let category = category_domain::create_category(&conn, &ledger, &group, "Groceries")
            .unwrap()
            .id;
        let mut make = |name: &str| {
            account_domain::create_account(
                &mut conn,
                &ledger,
                CreateAccountInput {
                    name: name.into(),
                    account_type: "cash".into(),
                    transfer_category_id: None,
                    opening_balance_minor: None,
                },
            )
            .unwrap()
            .id
        };
        let account = make("Checking");
        let other = make("Savings");
        Fx {
            conn,
            dir,
            ledger,
            account,
            other,
            category,
        }
    }

    fn row(f: &mut Fx) -> String {
        transactions::create_transaction(
            &mut f.conn,
            &f.ledger,
            CreateTransactionInput {
                account_id: f.account.clone(),
                category_id: Some(f.category.clone()),
                payee: "Shop".into(),
                memo: Some("Old memo".into()),
                amount_minor: -8900,
                date: "2026-09-03".into(),
            },
        )
        .unwrap()
        .id
    }

    fn patch(id: &str, changes: serde_json::Value) -> TransactionEdit {
        serde_json::from_value(json!({"transaction_id":id,"changes":changes})).unwrap()
    }

    fn run(
        f: &mut Fx,
        rows: Vec<TransactionEdit>,
        dry_run: bool,
        allow_reconciled: bool,
    ) -> Result<EditResult, EditError> {
        let dir = f.dir.path().join("backups");
        edit_with_snapshot(
            &mut f.conn,
            &f.ledger,
            EditInput {
                rows,
                dry_run,
                allow_reconciled,
            },
            &|| Ok(dir.clone()),
        )
    }

    fn state(f: &Fx, id: &str) -> TransactionDto {
        repo::get(&f.conn, id).unwrap()
    }

    fn lock(f: &mut Fx, id: &str) {
        transactions::set_cleared_checked(&mut f.conn, &f.ledger, &[id.to_owned()], true).unwrap();
        let account = state(f, id).account_id;
        transactions::reconcile_cleared(&mut f.conn, &f.ledger, Some(&account)).unwrap();
    }

    fn transfer(f: &mut Fx) -> (String, String) {
        let t = crate::domain::transfers::create_transfer(
            &mut f.conn,
            &f.ledger,
            CreateTransferInput {
                from_account_id: f.account.clone(),
                to_account_id: f.other.clone(),
                amount_minor: 10000,
                date: "2026-09-03".into(),
                memo: Some("Old transfer memo".into()),
            },
        )
        .unwrap();
        (t.outflow_transaction.id, t.inflow_transaction.id)
    }

    #[test]
    fn partial_edits_preserve_omitted_fields_and_clear_memo_and_category() {
        let mut f = fx();
        let id = row(&mut f);
        let changes = patch(&id, json!({"memo":"", "category_id":null}));
        let preview = run(&mut f, vec![changes.clone()], true, false).unwrap();
        assert_eq!(preview.updated, 1);
        assert_eq!(preview.transactions[0].after.memo.as_deref(), Some(""));
        assert!(preview.transactions[0].after.category_id.is_none());
        assert_eq!(state(&f, &id).memo.as_deref(), Some("Old memo"));
        assert!(!f.dir.path().join("backups").exists());
        run(&mut f, vec![changes], false, false).unwrap();
        let after = state(&f, &id);
        assert_eq!(after.memo.as_deref(), Some(""));
        assert!(after.category_id.is_none());
        assert!(!after.category_has_value);
        assert_eq!(after.payee, "Shop");
        assert_eq!(after.date, "2026-09-03");
        assert_eq!(after.amount_minor, -8900);
    }

    #[test]
    fn reconciled_preview_warns_and_commit_requires_override_preserving_lock() {
        let mut f = fx();
        let id = row(&mut f);
        lock(&mut f, &id);
        let before = state(&f, &id);
        let changes = patch(&id, json!({"memo":"USD 20.00 @ 4.45"}));
        let preview = run(&mut f, vec![changes.clone()], true, false).unwrap();
        assert_eq!(preview.warnings.len(), 1);
        assert!(!preview.warnings[0].financial_change);
        assert!(matches!(
            run(&mut f, vec![changes.clone()], false, false),
            Err(EditError::Reconciled(_))
        ));
        assert!(!f.dir.path().join("backups").exists());
        assert_eq!(state(&f, &id).memo, before.memo);
        run(&mut f, vec![changes], false, true).unwrap();
        let after = state(&f, &id);
        assert_eq!(after.reconciled_at, before.reconciled_at);
        assert_eq!(after.cleared_at, before.cleared_at);
    }

    #[test]
    fn reconciled_counterpart_blocks_even_a_payee_only_edit() {
        let mut f = fx();
        let (out, into) = transfer(&mut f);
        lock(&mut f, &into);
        let edit = patch(&out, json!({"payee":"Changed description"}));
        assert!(matches!(
            run(&mut f, vec![edit], false, false),
            Err(EditError::Reconciled(_))
        ));
        assert_eq!(state(&f, &out).payee, "Transfer: Savings");
    }

    #[test]
    fn financial_transfer_edits_preview_both_sides_and_recalculate_balances() {
        let mut f = fx();
        let (out, into) = transfer(&mut f);
        lock(&mut f, &into);
        let changes = patch(
            &out,
            json!({"amount_minor":-12500,"date":"2026-10-03","memo":""}),
        );
        let preview = run(&mut f, vec![changes.clone()], true, false).unwrap();
        assert_eq!(preview.updated, 2);
        assert!(preview.warnings[0].financial_change);
        assert_eq!(state(&f, &out).amount_minor, -10000);
        assert_eq!(state(&f, &into).amount_minor, 10000);
        run(&mut f, vec![changes], false, true).unwrap();
        assert_eq!(state(&f, &out).amount_minor, -12500);
        assert_eq!(state(&f, &into).amount_minor, 12500);
        assert_eq!(state(&f, &into).date, "2026-10-03");
        assert_eq!(state(&f, &into).memo.as_deref(), Some(""));
        assert_eq!(state(&f, &into).running_balance_minor, 12500);
        assert_eq!(state(&f, &out).running_balance_minor, -12500);
    }

    #[test]
    fn batch_rolls_back_earlier_edits_when_later_mutation_fails() {
        let mut f = fx();
        let a = row(&mut f);
        let b = row(&mut f);
        f.conn.execute_batch(&format!("CREATE TRIGGER reject_second BEFORE UPDATE ON transactions WHEN OLD.id = '{b}' BEGIN SELECT RAISE(ABORT, 'fixture rejection'); END;")).unwrap();
        let edits = vec![
            patch(&a, json!({"memo":"Changed"})),
            patch(&b, json!({"memo":"Changed"})),
        ];
        assert!(run(&mut f, edits, false, false).is_err());
        assert_eq!(state(&f, &a).memo.as_deref(), Some("Old memo"));
        assert_eq!(state(&f, &b).memo.as_deref(), Some("Old memo"));
        assert!(!f.dir.path().join("backups").exists());
    }

    #[test]
    fn budget_recalculation_failure_rolls_back_the_edit() {
        let mut f = fx();
        let id = row(&mut f);
        crate::domain::budgets::set_budget_amount(
            &mut f.conn,
            &f.ledger,
            &f.category,
            2026,
            9,
            20000,
        )
        .unwrap();
        f.conn.execute_batch("CREATE TRIGGER reject_budget BEFORE UPDATE ON budgets BEGIN SELECT RAISE(ABORT, 'fixture budget failure'); END;").unwrap();
        assert!(run(
            &mut f,
            vec![patch(&id, json!({"amount_minor":-10000}))],
            false,
            false
        )
        .is_err());
        assert_eq!(state(&f, &id).amount_minor, -8900);
        assert_eq!(state(&f, &id).running_balance_minor, -8900);
        assert!(!f.dir.path().join("backups").exists());
    }

    #[test]
    fn running_balance_overflow_rejects_and_rolls_back() {
        let mut f = fx();
        let id = row(&mut f);
        row(&mut f);
        assert!(run(
            &mut f,
            vec![patch(&id, json!({"amount_minor":i64::MIN + 1}))],
            false,
            false
        )
        .is_err());
        assert_eq!(state(&f, &id).amount_minor, -8900);
    }

    #[test]
    fn budget_overflow_rejects_and_rolls_back() {
        let mut f = fx();
        let id = row(&mut f);
        crate::domain::budgets::set_budget_amount(
            &mut f.conn,
            &f.ledger,
            &f.category,
            2026,
            9,
            20000,
        )
        .unwrap();
        assert!(run(
            &mut f,
            vec![patch(&id, json!({"amount_minor":i64::MAX - 100}))],
            false,
            false
        )
        .is_err());
        assert_eq!(state(&f, &id).amount_minor, -8900);
    }

    #[test]
    fn budget_carry_overflow_returns_error() {
        let mut f = fx();
        let id = row(&mut f);
        crate::domain::budgets::set_budget_amount(
            &mut f.conn,
            &f.ledger,
            &f.category,
            2026,
            9,
            20000,
        )
        .unwrap();
        f.conn
            .execute(
                "UPDATE transactions SET amount_minor=?1 WHERE id=?2",
                rusqlite::params![i64::MAX - 100, id],
            )
            .unwrap();
        assert!(crate::domain::budgets::calculate_previous_available(
            &f.conn,
            &f.ledger,
            &f.category,
            2026,
            10
        )
        .is_err());
    }

    #[test]
    fn noncanonical_dates_are_rejected_without_mutation() {
        let mut f = fx();
        let id = row(&mut f);
        for date in ["-0001-09-03", "2026-9-3"] {
            assert!(run(&mut f, vec![patch(&id, json!({"date":date}))], true, false).is_err());
            assert_eq!(state(&f, &id).date, "2026-09-03");
        }
    }

    #[test]
    fn failed_backup_stops_commit_before_any_mutation() {
        let mut f = fx();
        let id = row(&mut f);
        let input = EditInput {
            rows: vec![patch(&id, json!({"memo":"Changed"}))],
            dry_run: false,
            allow_reconciled: false,
        };
        assert!(edit_with_snapshot(&mut f.conn, &f.ledger, input, &|| Err(
            AppError::StorageError("fixture failure".into())
        ))
        .is_err());
        assert_eq!(state(&f, &id).memo.as_deref(), Some("Old memo"));
    }

    #[test]
    fn commit_failure_after_preflight_rolls_back_the_entire_batch() {
        let mut f = fx();
        let a = row(&mut f);
        let b = row(&mut f);
        let path = f.dir.path().join("app.db");
        let backups = f.dir.path().join("backups");
        let input = EditInput {
            rows: vec![
                patch(&a, json!({"memo":"Changed"})),
                patch(&b, json!({"memo":"Changed"})),
            ],
            dry_run: false,
            allow_reconciled: false,
        };
        let result = edit_with_snapshot(&mut f.conn, &f.ledger, input, &|| {
            // Introduce a SQLite failure after the preview rolled back, so
            // this exercises rollback in the actual commit transaction.
            Connection::open(&path)?.execute_batch(&format!("CREATE TRIGGER reject_commit BEFORE UPDATE ON transactions WHEN OLD.id = '{b}' BEGIN SELECT RAISE(ABORT, 'fixture commit failure'); END;"))?;
            Ok(backups.clone())
        });
        assert!(result.is_err());
        assert_eq!(state(&f, &a).memo.as_deref(), Some("Old memo"));
        assert_eq!(state(&f, &b).memo.as_deref(), Some("Old memo"));
        assert_eq!(std::fs::read_dir(backups).unwrap().count(), 1);
    }

    #[test]
    fn backup_contains_the_pre_edit_data() {
        let mut f = fx();
        let id = row(&mut f);
        run(
            &mut f,
            vec![patch(&id, json!({"memo":"New memo"}))],
            false,
            false,
        )
        .unwrap();
        let path = std::fs::read_dir(f.dir.path().join("backups"))
            .unwrap()
            .next()
            .unwrap()
            .unwrap()
            .path();
        let mut archive = zip::ZipArchive::new(std::fs::File::open(path).unwrap()).unwrap();
        let mut db = archive.by_name("firebudget.sqlite3").unwrap();
        let restored_path = f.dir.path().join("restored.db");
        std::io::copy(&mut db, &mut std::fs::File::create(&restored_path).unwrap()).unwrap();
        let restored = Connection::open(restored_path).unwrap();
        assert_eq!(
            repo::get(&restored, &id).unwrap().memo.as_deref(),
            Some("Old memo")
        );
        assert_eq!(state(&f, &id).memo.as_deref(), Some("New memo"));
    }

    #[test]
    fn noop_rows_in_a_mixed_batch_do_not_advance_timestamps() {
        let mut f = fx();
        let a = row(&mut f);
        let b = row(&mut f);
        f.conn
            .execute(
                "UPDATE transactions SET updated_at = 'old timestamp' WHERE id = ?1",
                [&a],
            )
            .unwrap();
        run(
            &mut f,
            vec![
                patch(&a, json!({"memo":"Old memo"})),
                patch(&b, json!({"memo":"New memo"})),
            ],
            false,
            false,
        )
        .unwrap();
        assert_eq!(state(&f, &a).updated_at, "old timestamp");
        assert_eq!(state(&f, &b).memo.as_deref(), Some("New memo"));
    }

    #[test]
    fn noop_commit_needs_no_backup() {
        let mut f = fx();
        let id = row(&mut f);
        let result = run(
            &mut f,
            vec![patch(&id, json!({"memo":"Old memo"}))],
            false,
            false,
        )
        .unwrap();
        assert_eq!(result.updated, 0);
        assert!(!f.dir.path().join("backups").exists());
    }

    #[test]
    fn protected_rows_and_invalid_batch_shapes_are_rejected() {
        let mut f = fx();
        let id = row(&mut f);
        let (out, into) = transfer(&mut f);
        for edits in [
            vec![patch(&id, json!({}))],
            vec![
                patch(&id, json!({"memo":"A"})),
                patch(&id, json!({"memo":"B"})),
            ],
            vec![
                patch(&out, json!({"memo":"A"})),
                patch(&into, json!({"memo":"B"})),
            ],
            vec![patch(&out, json!({"amount_minor":i64::MIN}))],
            vec![patch(&out, json!({"category_id":null}))],
        ] {
            assert!(run(&mut f, edits, true, true).is_err());
        }
        let other_ledger = ledger_domain::create_ledger(
            &mut f.conn,
            CreateLedgerInput {
                name: "Other".into(),
                description: None,
                currency: None,
                date_format: None,
                number_format: None,
            },
        )
        .unwrap()
        .id;
        assert!(edit_with_snapshot(
            &mut f.conn,
            &other_ledger,
            EditInput {
                rows: vec![patch(&id, json!({"memo":"A"}))],
                dry_run: true,
                allow_reconciled: true
            },
            &|| panic!("must not resolve backup")
        )
        .is_err());
        account_domain::close_account(&f.conn, &f.other).unwrap();
        assert!(run(&mut f, vec![patch(&out, json!({"memo":"A"}))], true, true).is_err());
    }

    #[test]
    fn invalid_date_and_foreign_or_hidden_categories_cannot_change_rows() {
        let mut f = fx();
        let id = row(&mut f);
        let foreign = ledger_domain::create_ledger(
            &mut f.conn,
            CreateLedgerInput {
                name: "Foreign".into(),
                description: None,
                currency: None,
                date_format: None,
                number_format: None,
            },
        )
        .unwrap()
        .id;
        let group = category_domain::create_category_group(&f.conn, &foreign, "Other")
            .unwrap()
            .id;
        let category = category_domain::create_category(&f.conn, &foreign, &group, "Foreign")
            .unwrap()
            .id;
        for changes in [
            json!({"date":"2026-02-30"}),
            json!({"payee":"  "}),
            json!({"category_id":category}),
        ] {
            assert!(run(&mut f, vec![patch(&id, changes)], false, false).is_err());
        }
        category_domain::set_category_hidden(&f.conn, &f.category, true).unwrap();
        let hidden = f.category.clone();
        assert!(run(
            &mut f,
            vec![patch(&id, json!({"category_id":hidden}))],
            false,
            false
        )
        .is_err());
        assert_eq!(state(&f, &id).date, "2026-09-03");
        assert_eq!(state(&f, &id).payee, "Shop");
        assert!(!f.dir.path().join("backups").exists());
    }

    #[test]
    fn starting_balance_and_generated_interest_protections_survive_override() {
        let mut f = fx();
        let starting = transactions::create_transaction(
            &mut f.conn,
            &f.ledger,
            CreateTransactionInput {
                account_id: f.account.clone(),
                category_id: Some(f.category.clone()),
                payee: "Starting Balance".into(),
                memo: None,
                amount_minor: 0,
                date: "2026-09-01".into(),
            },
        )
        .unwrap()
        .id;
        for changes in [json!({"category_id":null}), json!({"payee":"Renamed"})] {
            assert!(run(&mut f, vec![patch(&starting, changes)], true, true).is_err());
        }
        assert!(run(
            &mut f,
            vec![patch(
                &starting,
                json!({"memo":"Opening debt","amount_minor":-2000})
            )],
            true,
            true
        )
        .is_ok());
        let generated = row(&mut f);
        f.conn.execute("INSERT INTO loan_interest_settings (account_id,ledger_id,method,accrual_start_date,payee,enabled,created_at,updated_at) VALUES (?1,?2,'monthly_opening_actual_365','2026-01-01','Loan interest',1,'now','now')",rusqlite::params![f.account,f.ledger]).unwrap();
        f.conn.execute("INSERT INTO loan_interest_postings (id,account_id,ledger_id,year,month,period_start,period_end,opening_balance_minor,interest_amount_minor,calculation_json,calculation_version,transaction_id,created_at,updated_at) VALUES ('posting',?1,?2,2026,9,'2026-09-01','2026-09-30',100000,8900,'{}',1,?3,'now','now')",rusqlite::params![f.account,f.ledger,generated]).unwrap();
        assert!(run(
            &mut f,
            vec![patch(&generated, json!({"memo":"A"}))],
            true,
            true
        )
        .is_err());
    }
}
