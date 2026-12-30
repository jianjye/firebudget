//! Statement import for agents (MCP `import_transactions`). See
//! docs/202610081717-mcp-v1-spec.md "import_transactions".

use std::collections::{BTreeSet, HashMap, HashSet};

use chrono::{Days, NaiveDate};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};

use crate::db::repositories::{accounts, categories, category_groups, transactions as txn_repo};
use crate::domain::timestamps::now_iso;
use crate::domain::transactions::{
    insert_regular_transaction, is_starting_balance, parse_year_month, validate_date_format,
};
use crate::errors::AppError;
use crate::types::dto::{CreateTransactionInput, TransactionDto};
use crate::types::ids::new_id;
use crate::types::system_category::SystemCategory;

pub const MAX_ROWS: usize = 500;
const MATCH_WINDOW_DAYS: u64 = 3;
pub const WARNING_POSSIBLE_DUPLICATE: &str = "possible_duplicate";

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct StatementRow {
    pub date: String,
    pub payee: String,
    pub amount_minor: i64,
    #[serde(default)]
    pub memo: Option<String>,
    #[serde(default)]
    pub category_id: Option<String>,
    #[serde(default)]
    pub transfer_account_id: Option<String>,
}

#[derive(Debug, Clone)]
pub struct StatementImportInput {
    pub account_id: String,
    pub source: Option<String>,
    pub dry_run: bool,
    pub mark_cleared: bool,
    pub acknowledge_warnings: bool,
    pub rows: Vec<StatementRow>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RowOutcome { Created, Matched, TransferCreated, TransferLinked }

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct RowWarning { pub code: String, pub transaction_ids: Vec<String> }

#[derive(Debug, Clone, Serialize)]
pub struct RowResult {
    pub index: usize,
    pub outcome: RowOutcome,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub transaction_id: Option<String>,
    pub warnings: Vec<RowWarning>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct ImportSummary { pub created: usize, pub matched: usize, pub transfer_created: usize, pub transfer_linked: usize }

#[derive(Debug, Clone, Serialize)]
pub struct StatementImportResult {
    pub dry_run: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub import_id: Option<String>,
    pub summary: ImportSummary,
    pub rows: Vec<RowResult>,
    #[serde(skip)]
    pub affected_accounts: Vec<String>,
    #[serde(skip)]
    pub affected_months: Vec<(i32, i32)>,
}

#[derive(Debug, Clone, Serialize)]
pub struct RowProblem { pub index: usize, pub field: String, pub problem: String }

#[derive(Debug)]
pub enum StatementImportError {
    InvalidRows(Vec<RowProblem>),
    WarningsUnacknowledged(Vec<RowResult>),
    App(AppError),
}

impl From<AppError> for StatementImportError {
    fn from(e: AppError) -> Self { Self::App(e) }
}
impl From<rusqlite::Error> for StatementImportError {
    fn from(e: rusqlite::Error) -> Self { Self::App(AppError::from(e)) }
}

/// Tracks what the import touched so recalculation runs once per account and
/// category, from the earliest affected date.
#[derive(Default)]
pub(crate) struct Touched {
    pub accounts: HashMap<String, String>,              // account_id -> earliest date
    pub categories: HashMap<String, (i32, i32)>,        // category_id -> earliest (y, m)
    /// Accounts and months whose rows changed in any way (including a matched
    /// row gaining cleared_at or import_id); drives UI event emission.
    pub notify_accounts: BTreeSet<String>,
    pub notify_months: BTreeSet<(i32, i32)>,
}

impl Touched {
    pub(crate) fn notify(&mut self, t: &TransactionDto) {
        self.notify_accounts.insert(t.account_id.clone());
        self.notify_months.insert(parse_year_month(&t.date));
    }

    pub(crate) fn txn(&mut self, t: &TransactionDto) {
        self.notify(t);
        let e = self.accounts.entry(t.account_id.clone()).or_insert_with(|| t.date.clone());
        if t.date < *e { *e = t.date.clone(); }
        let ym = parse_year_month(&t.date);
        if let (true, Some(cat)) = (t.budget_impact, t.category_id.as_ref()) {
            let c = self.categories.entry(cat.clone()).or_insert(ym);
            if ym < *c { *c = ym; }
        }
    }
}

pub fn import_statement(
    conn: &mut Connection,
    ledger_id: &str,
    input: StatementImportInput,
) -> Result<StatementImportResult, StatementImportError> {
    let problems = validate(conn, ledger_id, &input)?;
    if !problems.is_empty() {
        return Err(StatementImportError::InvalidRows(problems));
    }

    let tx = conn.transaction().map_err(|e| AppError::StorageError(e.to_string()))?;
    let import_id = new_id();
    let now = now_iso();
    tx.execute(
        "INSERT INTO imports (id, ledger_id, filename, status, total_rows, imported_count, created_at, updated_at)
         VALUES (?1, ?2, ?3, 'completed', ?4, 0, ?5, ?5)",
        params![import_id, ledger_id, input.source.as_deref().unwrap_or("MCP statement import"),
                input.rows.len() as i64, now],
    )?;

    let mut consumed: HashSet<String> = HashSet::new();
    let mut touched = Touched::default();
    let mut to_clear: Vec<String> = Vec::new();
    let mut results = Vec::with_capacity(input.rows.len());
    let mut linked_existing: Vec<Option<String>> = Vec::with_capacity(input.rows.len());
    let mut journal: Vec<JournalEntry> = Vec::with_capacity(input.rows.len());
    let mut summary = ImportSummary::default();

    for (index, row) in input.rows.iter().enumerate() {
        let applied = if row.transfer_account_id.is_some() {
            apply_transfer_row(
                &tx, ledger_id, &input.account_id, &import_id, row, &mut consumed, &mut touched)?
        } else {
            apply_regular_row(&tx, ledger_id, &input.account_id, &import_id, row, &mut consumed, &mut touched)?
        };
        match applied.outcome {
            RowOutcome::Created => summary.created += 1,
            RowOutcome::Matched => summary.matched += 1,
            RowOutcome::TransferCreated => summary.transfer_created += 1,
            RowOutcome::TransferLinked => summary.transfer_linked += 1,
        }
        to_clear.push(applied.source_txn_id.clone());
        linked_existing.push(applied.linked_existing_id);
        journal.push(applied.journal);
        results.push(RowResult {
            index,
            outcome: applied.outcome,
            transaction_id: Some(applied.source_txn_id),
            warnings: applied.warnings,
        });
    }

    let mut cleared_by_import: HashSet<String> = HashSet::new();
    if input.mark_cleared {
        for id in &to_clear {
            let t = txn_repo::get(&tx, id)?;
            if t.cleared_at.is_none() {
                txn_repo::set_cleared_at(&tx, ledger_id, id, Some(&now), &now)?;
                touched.notify(&t);
                cleared_by_import.insert(id.clone());
            }
        }
    }

    for (account_id, from) in &touched.accounts {
        crate::domain::running_balances::recalculate(&tx, account_id, Some(from))?;
    }
    for (category_id, (y, m)) in &touched.categories {
        crate::domain::budgets::recalculate_from(&tx, ledger_id, category_id, *y, *m)?;
    }

    let created_or_linked = summary.created + summary.transfer_created + summary.transfer_linked;
    tx.execute("UPDATE imports SET imported_count = ?1 WHERE id = ?2",
               params![created_or_linked as i64, import_id])?;

    let has_warnings = results.iter().any(|r| !r.warnings.is_empty());
    if !input.dry_run && has_warnings && !input.acknowledge_warnings {
        drop(tx); // rollback
        let warned = results.into_iter().filter(|r| !r.warnings.is_empty()).collect();
        return Err(StatementImportError::WarningsUnacknowledged(warned));
    }

    let affected_accounts: Vec<String> = touched.notify_accounts.iter().cloned().collect();
    let affected_months: Vec<(i32, i32)> = touched.notify_months.iter().copied().collect();

    if input.dry_run {
        drop(tx); // rollback
        // Only IDs of rows that exist after the rollback are reported.
        for (r, existing) in results.iter_mut().zip(linked_existing) {
            match r.outcome {
                RowOutcome::Matched => {}
                RowOutcome::TransferLinked => r.transaction_id = existing,
                RowOutcome::Created | RowOutcome::TransferCreated => r.transaction_id = None,
            }
        }
        return Ok(StatementImportResult { dry_run: true, import_id: None, summary, rows: results,
                                          affected_accounts, affected_months });
    }

    write_journal(&tx, ledger_id, &import_id, &journal, &cleared_by_import)?;
    tx.commit().map_err(|e| AppError::StorageError(e.to_string()))?;
    Ok(StatementImportResult { dry_run: false, import_id: Some(import_id), summary, rows: results,
                               affected_accounts, affected_months })
}

pub(crate) struct Applied {
    pub outcome: RowOutcome,
    pub source_txn_id: String,
    /// For `TransferLinked`: the counterpart's pre-existing row ID. A dry run
    /// reports it because the new source-side row is rolled back.
    pub linked_existing_id: Option<String>,
    pub warnings: Vec<RowWarning>,
    /// What `revert_import` needs to undo this row exactly.
    pub journal: JournalEntry,
}

/// One row's effect, written to `statement_import_journal` on commit.
#[derive(Debug, Clone)]
pub(crate) struct JournalEntry {
    pub kind: &'static str,
    pub transaction_id: String,
    pub pair_transaction_id: Option<String>,
    /// A matched row got this import's `import_id` (it had none before).
    pub tagged: bool,
    /// For `linked`: the regular row that was converted into the transfer counterpart.
    pub original: Option<TransactionDto>,
}

impl JournalEntry {
    fn created(id: &str) -> Self {
        Self { kind: "created", transaction_id: id.into(), pair_transaction_id: None,
               tagged: false, original: None }
    }
    fn matched(id: &str, tagged: bool) -> Self {
        Self { kind: "matched", transaction_id: id.into(), pair_transaction_id: None, tagged, original: None }
    }
}

/// Records each row's effect with a snapshot of the rows as this import left
/// them, so a revert can tell whether anything was edited afterwards.
fn write_journal(
    tx: &Connection, ledger_id: &str, import_id: &str, journal: &[JournalEntry],
    cleared_by_import: &HashSet<String>,
) -> Result<(), AppError> {
    let snapshot = |id: &str| -> Result<String, AppError> {
        serde_json::to_string(&txn_repo::get(tx, id)?).map_err(|e| AppError::Internal(e.to_string()))
    };
    for (seq, e) in journal.iter().enumerate() {
        let original = e.original.as_ref()
            .map(serde_json::to_string).transpose().map_err(|e| AppError::Internal(e.to_string()))?;
        let pair_after = e.pair_transaction_id.as_deref().map(snapshot).transpose()?;
        tx.execute(
            "INSERT INTO statement_import_journal
               (import_id, ledger_id, seq, kind, transaction_id, pair_transaction_id, tagged,
                cleared_by_import, original_json, after_json, pair_after_json)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
            params![import_id, ledger_id, seq as i64, e.kind, e.transaction_id, e.pair_transaction_id,
                    e.tagged as i32, cleared_by_import.contains(&e.transaction_id) as i32, original,
                    snapshot(&e.transaction_id)?, pair_after],
        )?;
    }
    Ok(())
}

pub(crate) fn window(date: &str) -> (String, String) {
    let d = NaiveDate::parse_from_str(date, "%Y-%m-%d").expect("validated");
    let fmt = |d: NaiveDate| d.format("%Y-%m-%d").to_string();
    (fmt(d.checked_sub_days(Days::new(MATCH_WINDOW_DAYS)).unwrap_or(d)),
     fmt(d.checked_add_days(Days::new(MATCH_WINDOW_DAYS)).unwrap_or(d)))
}

/// Candidates in `account_id` for `amount`, excluding consumed rows and
/// Starting Balance rows.
pub(crate) fn candidates(
    tx: &Connection, ledger_id: &str, account_id: &str, amount: i64, date: &str,
    consumed: &HashSet<String>,
) -> Result<Vec<TransactionDto>, AppError> {
    let (start, end) = window(date);
    Ok(txn_repo::find_statement_match_candidates(tx, ledger_id, account_id, amount, &start, &end)?
        .into_iter()
        .filter(|t| !consumed.contains(&t.id) && !is_starting_balance(t))
        .collect())
}

pub(crate) fn tag_import(tx: &Connection, t: &TransactionDto, import_id: &str) -> Result<bool, AppError> {
    if t.import_id.is_none() {
        let mut t = t.clone();
        t.import_id = Some(import_id.to_string());
        t.updated_at = now_iso();
        txn_repo::update(tx, &t)?;
        return Ok(true);
    }
    Ok(false)
}

fn apply_regular_row(
    tx: &Connection, ledger_id: &str, account_id: &str, import_id: &str, row: &StatementRow,
    consumed: &mut HashSet<String>, touched: &mut Touched,
) -> Result<Applied, AppError> {
    let cands = candidates(tx, ledger_id, account_id, row.amount_minor, &row.date, consumed)?;
    if cands.len() == 1 {
        let t = &cands[0];
        consumed.insert(t.id.clone());
        let tagged = tag_import(tx, t, import_id)?;
        if tagged {
            touched.notify(t);
        }
        return Ok(Applied { outcome: RowOutcome::Matched, source_txn_id: t.id.clone(), linked_existing_id: None,
                           warnings: vec![], journal: JournalEntry::matched(&t.id, tagged) });
    }
    let warnings = if cands.len() > 1 {
        vec![RowWarning { code: WARNING_POSSIBLE_DUPLICATE.into(),
                          transaction_ids: cands.iter().map(|t| t.id.clone()).collect() }]
    } else { vec![] };
    let mut t = insert_regular_transaction(tx, ledger_id, CreateTransactionInput {
        account_id: account_id.to_string(),
        category_id: row.category_id.clone(),
        payee: row.payee.trim().to_string(),
        memo: row.memo.clone().filter(|m| !m.trim().is_empty()),
        amount_minor: row.amount_minor,
        date: row.date.clone(),
    }, None)?;
    t.import_id = Some(import_id.to_string());
    txn_repo::update(tx, &t)?;
    consumed.insert(t.id.clone());
    touched.txn(&t);
    let journal = JournalEntry::created(&t.id);
    Ok(Applied { outcome: RowOutcome::Created, source_txn_id: t.id, linked_existing_id: None, warnings, journal })
}

pub(crate) fn apply_transfer_row(
    tx: &Connection, ledger_id: &str, account_id: &str, import_id: &str, row: &StatementRow,
    consumed: &mut HashSet<String>, touched: &mut Touched,
) -> Result<Applied, AppError> {
    use crate::domain::transactions::convert_regular_to_transfer_in_tx;
    use crate::domain::transfers::insert_transfer;
    use crate::types::dto::CreateTransferInput;

    let target = row.transfer_account_id.as_deref().expect("transfer row");
    let mut warnings = Vec::new();
    let mut dup_ids: Vec<String> = Vec::new();

    // 1. Source side: only existing transfers to the same target can match.
    let source = candidates(tx, ledger_id, account_id, row.amount_minor, &row.date, consumed)?;
    let (transfers, regulars): (Vec<_>, Vec<_>) =
        source.into_iter().partition(|t| t.transfer_account_id.as_deref() == Some(target));
    if transfers.len() == 1 {
        let t = &transfers[0];
        consumed.insert(t.id.clone());
        let tagged = tag_import(tx, t, import_id)?;
        if tagged {
            touched.notify(t);
        }
        let lookalikes: Vec<String> =
            regulars.iter().filter(|r| r.transfer_pair_id.is_none()).map(|r| r.id.clone()).collect();
        if !lookalikes.is_empty() {
            warnings.push(RowWarning { code: WARNING_POSSIBLE_DUPLICATE.into(), transaction_ids: lookalikes });
        }
        return Ok(Applied { outcome: RowOutcome::Matched, source_txn_id: t.id.clone(), linked_existing_id: None,
                           warnings, journal: JournalEntry::matched(&t.id, tagged) });
    }
    if transfers.len() > 1 {
        dup_ids.extend(transfers.iter().map(|t| t.id.clone()));
    }
    dup_ids.extend(regulars.iter().filter(|t| t.transfer_pair_id.is_none()).map(|t| t.id.clone()));

    let (from, to) = if row.amount_minor < 0 { (account_id, target) } else { (target, account_id) };
    let amount = row.amount_minor.checked_abs().expect("i64::MIN rejected in validation");

    // 2. Counterpart: one unreconciled regular row with the opposite amount in the target account.
    let counter: Vec<TransactionDto> =
        candidates(tx, ledger_id, target, -row.amount_minor, &row.date, consumed)?
            .into_iter()
            .filter(|t| t.transfer_pair_id.is_none() && t.reconciled_at.is_none())
            .collect();

    let mut linked_existing_id = None;
    let mut original = None;
    let (outcome, result) = if counter.len() == 1 {
        let c = &counter[0];
        touched.txn(c); // the old row's category/budget month must be recalculated too
        let r = convert_regular_to_transfer_in_tx(tx, ledger_id, c, &CreateTransferInput {
            from_account_id: from.to_string(),
            to_account_id: to.to_string(),
            amount_minor: amount,
            date: c.date.clone(),
            memo: c.memo.clone(),
        })?;
        // Preserve the counterpart's cleared state on its side of the new pair.
        let counter_side =
            if r.outflow_transaction.account_id == target { &r.outflow_transaction } else { &r.inflow_transaction };
        if let Some(cleared) = c.cleared_at.as_deref() {
            txn_repo::set_cleared_at(tx, ledger_id, &counter_side.id, Some(cleared), &now_iso())?;
        }
        consumed.insert(counter_side.id.clone());
        linked_existing_id = Some(c.id.clone());
        original = Some(c.clone());
        (RowOutcome::TransferLinked, r)
    } else {
        if counter.len() > 1 {
            dup_ids.extend(counter.iter().map(|t| t.id.clone()));
        }
        let r = insert_transfer(tx, ledger_id, &CreateTransferInput {
            from_account_id: from.to_string(),
            to_account_id: to.to_string(),
            amount_minor: amount,
            date: row.date.clone(),
            memo: row.memo.clone().filter(|m| !m.trim().is_empty()),
        }, None)?;
        (RowOutcome::TransferCreated, r)
    };

    let (source_side, counter_side) = if result.outflow_transaction.account_id == account_id {
        (result.outflow_transaction.clone(), result.inflow_transaction.clone())
    } else {
        (result.inflow_transaction.clone(), result.outflow_transaction.clone())
    };
    tag_import(tx, &source_side, import_id)?;
    consumed.insert(source_side.id.clone());
    touched.txn(&result.outflow_transaction);
    touched.txn(&result.inflow_transaction);

    if !dup_ids.is_empty() {
        warnings.push(RowWarning { code: WARNING_POSSIBLE_DUPLICATE.into(), transaction_ids: dup_ids });
    }
    let journal = JournalEntry {
        kind: if original.is_some() { "linked" } else { "created" },
        transaction_id: source_side.id.clone(),
        pair_transaction_id: Some(counter_side.id.clone()),
        tagged: false,
        original,
    };
    Ok(Applied { outcome, source_txn_id: source_side.id, linked_existing_id, warnings, journal })
}

fn validate(conn: &Connection, ledger_id: &str, input: &StatementImportInput)
    -> Result<Vec<RowProblem>, AppError>
{
    let mut problems = Vec::new();
    let mut p = |index: usize, field: &str, problem: String|
        problems.push(RowProblem { index, field: field.to_string(), problem });

    if input.rows.is_empty() || input.rows.len() > MAX_ROWS {
        return Err(AppError::validation(format!("rows must contain 1 to {MAX_ROWS} items")));
    }
    let account = accounts::get(conn, &input.account_id)
        .map_err(|_| AppError::validation("account_id not found; call list_accounts for valid IDs"))?;
    if account.ledger_id != ledger_id || account.closed_at.is_some() {
        return Err(AppError::validation("account_id must be an open account in this ledger"));
    }

    for (i, row) in input.rows.iter().enumerate() {
        if validate_date_format(&row.date).is_err() {
            p(i, "date", format!("'{}' is not a valid YYYY-MM-DD date", row.date));
        }
        if row.payee.trim().is_empty() {
            p(i, "payee", "payee is required".into());
        }
        if row.amount_minor == 0 || row.amount_minor == i64::MIN {
            p(i, "amount_minor", "amount_minor must be non-zero minor units (negative = money out)".into());
        }
        if row.category_id.is_some() && row.transfer_account_id.is_some() {
            p(i, "category_id", "set either category_id or transfer_account_id, not both".into());
            continue;
        }
        if let Some(cat_id) = &row.category_id {
            if let Some(problem) = category_problem(conn, ledger_id, cat_id)? {
                p(i, "category_id", problem);
            }
        }
        if let Some(target) = &row.transfer_account_id {
            match accounts::get(conn, target) {
                Ok(t) if t.id == input.account_id =>
                    p(i, "transfer_account_id", "transfer_account_id must differ from account_id".into()),
                Ok(t) if t.ledger_id == ledger_id && t.closed_at.is_none() => {}
                _ => p(i, "transfer_account_id",
                       format!("transfer_account_id '{target}' is not an open account in this ledger; call list_accounts")),
            }
        }
    }
    Ok(problems)
}

pub(crate) fn category_problem(conn: &Connection, ledger_id: &str, cat_id: &str)
    -> Result<Option<String>, AppError>
{
    let not_found = || Some(format!("category_id '{cat_id}' not found; call list_categories for valid IDs"));
    let Ok(cat) = categories::get(conn, cat_id) else { return Ok(not_found()) };
    if cat.ledger_id != ledger_id { return Ok(not_found()); }
    if cat.is_system_category {
        return Ok(if cat.system_key.as_deref() == Some(SystemCategory::Inflow.key()) { None }
                  else { Some("built-in categories other than Available to Budget (inflow) cannot be assigned".into()) });
    }
    let group = category_groups::get(conn, &cat.group_id)?;
    if cat.is_hidden || group.is_hidden {
        return Ok(Some("category is hidden; choose a visible category".into()));
    }
    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::connection::open_test_connection;
    use crate::db::repositories::transactions as txn_repo;
    use crate::domain::accounts::create_account;
    use crate::domain::categories::{create_category, create_category_group};
    use crate::domain::ledgers::create_ledger;
    use crate::domain::transactions::create_transaction;
    use crate::types::dto::{CreateAccountInput, CreateLedgerInput, CreateTransactionInput};

    struct Fx { conn: rusqlite::Connection, ledger: String, checking: String, visa: String, groceries: String }

    fn fx() -> Fx {
        let mut conn = open_test_connection();
        let ledger = create_ledger(&mut conn, CreateLedgerInput {
            name: "Test".into(), description: None, currency: None, date_format: None, number_format: None,
        }).unwrap();
        let mk = |conn: &mut rusqlite::Connection, name: &str, ty: &str| create_account(conn, &ledger.id, CreateAccountInput {
            name: name.into(), account_type: ty.into(), transfer_category_id: None, opening_balance_minor: None,
        }).unwrap().id;
        let checking = mk(&mut conn, "Checking", "cash");
        let visa = mk(&mut conn, "Visa", "credit");
        let group = create_category_group(&conn, &ledger.id, "Everyday").unwrap();
        let groceries = create_category(&conn, &ledger.id, &group.id, "Groceries").unwrap().id;
        Fx { conn, ledger: ledger.id, checking, visa, groceries }
    }

    fn row(date: &str, payee: &str, amount: i64) -> StatementRow {
        StatementRow { date: date.into(), payee: payee.into(), amount_minor: amount, memo: None,
                       category_id: None, transfer_account_id: None }
    }

    fn input(account: &str, rows: Vec<StatementRow>) -> StatementImportInput {
        StatementImportInput { account_id: account.into(), source: Some("test.pdf".into()), dry_run: false,
                               mark_cleared: true, acknowledge_warnings: false, rows }
    }

    fn manual(f: &mut Fx, date: &str, amount: i64) -> String {
        create_transaction(&mut f.conn, &f.ledger, CreateTransactionInput {
            account_id: f.checking.clone(), category_id: None, payee: "Manual".into(), memo: None,
            amount_minor: amount, date: date.into(),
        }).unwrap().id
    }

    fn count(f: &Fx) -> i64 {
        f.conn.query_row("SELECT COUNT(*) FROM transactions WHERE account_id = ?1 AND payee != 'Starting Balance'", [&f.checking], |r| r.get(0)).unwrap()
    }

    #[test]
    fn creates_new_rows_cleared_and_tagged() {
        let mut f = fx();
        let mut r = row("2026-09-03", "Corner Grocer", -1250);
        r.category_id = Some(f.groceries.clone());
        let res = import_statement(&mut f.conn, &f.ledger.clone(), input(&f.checking.clone(), vec![r])).unwrap();
        assert_eq!(res.summary.created, 1);
        let id = res.rows[0].transaction_id.clone().unwrap();
        let t = txn_repo::get(&f.conn, &id).unwrap();
        assert_eq!(t.import_id, res.import_id);
        assert!(t.cleared_at.is_some());
        assert_eq!(t.category_id.as_deref(), Some(f.groceries.as_str()));
    }

    #[test]
    fn single_candidate_within_three_days_is_matched_not_duplicated() {
        let mut f = fx();
        let existing = manual(&mut f, "2026-09-01", -500);
        let res = import_statement(&mut f.conn, &f.ledger.clone(),
            input(&f.checking.clone(), vec![row("2026-09-04", "Coffee", -500)])).unwrap();
        assert_eq!(res.rows[0].outcome, RowOutcome::Matched);
        assert_eq!(res.rows[0].transaction_id.as_deref(), Some(existing.as_str()));
        assert_eq!(count(&f), 1);
    }

    #[test]
    fn identical_rows_consume_candidates_once() {
        // Review Focus 1
        let mut f = fx();
        manual(&mut f, "2026-09-02", -500);
        let res = import_statement(&mut f.conn, &f.ledger.clone(), input(&f.checking.clone(),
            vec![row("2026-09-02", "Coffee", -500), row("2026-09-02", "Coffee", -500)])).unwrap();
        assert_eq!(res.rows[0].outcome, RowOutcome::Matched);
        assert_eq!(res.rows[1].outcome, RowOutcome::Created);
        assert!(res.rows[1].warnings.is_empty());
        assert_eq!(count(&f), 2);
    }

    #[test]
    fn reimport_creates_nothing() {
        let mut f = fx();
        let rows = || vec![row("2026-09-03", "A", -100), row("2026-09-05", "B", -200)];
        // First pass leaves rows uncleared so the second pass (which clears them)
        // changes matched rows and must report the affected account and months.
        let mut first = input(&f.checking.clone(), rows());
        first.mark_cleared = false;
        import_statement(&mut f.conn, &f.ledger.clone(), first).unwrap();
        let res = import_statement(&mut f.conn, &f.ledger.clone(), input(&f.checking.clone(), rows())).unwrap();
        assert_eq!(res.summary.created, 0);
        assert_eq!(res.summary.matched, 2);
        assert!(res.affected_accounts.contains(&f.checking));
        assert!(!res.affected_months.is_empty());
    }

    #[test]
    fn multiple_candidates_create_with_possible_duplicate_warning() {
        let mut f = fx();
        let a = manual(&mut f, "2026-09-01", -500);
        let b = manual(&mut f, "2026-09-02", -500);
        let mut i = input(&f.checking.clone(), vec![row("2026-09-02", "Coffee", -500)]);
        i.acknowledge_warnings = true;
        let res = import_statement(&mut f.conn, &f.ledger.clone(), i).unwrap();
        assert_eq!(res.rows[0].outcome, RowOutcome::Created);
        assert_eq!(res.rows[0].warnings[0].code, "possible_duplicate");
        let mut ids = res.rows[0].warnings[0].transaction_ids.clone();
        ids.sort();
        let mut expected = vec![a, b];
        expected.sort();
        assert_eq!(ids, expected);
    }

    #[test]
    fn commit_with_warnings_requires_acknowledgement() {
        // Review Focus 3
        let mut f = fx();
        manual(&mut f, "2026-09-01", -500);
        manual(&mut f, "2026-09-02", -500);
        let before = count(&f);
        let err = import_statement(&mut f.conn, &f.ledger.clone(),
            input(&f.checking.clone(), vec![row("2026-09-02", "Coffee", -500)])).unwrap_err();
        match err {
            StatementImportError::WarningsUnacknowledged(rows) => assert_eq!(rows[0].index, 0),
            other => panic!("unexpected {other:?}"),
        }
        assert_eq!(count(&f), before);
        let mut dry = input(&f.checking.clone(), vec![row("2026-09-02", "Coffee", -500)]);
        dry.dry_run = true;
        let res = import_statement(&mut f.conn, &f.ledger.clone(), dry).unwrap();
        assert_eq!(res.rows[0].warnings.len(), 1);
    }

    #[test]
    fn dry_run_writes_nothing_and_equals_real_run() {
        let mut f = fx();
        manual(&mut f, "2026-09-01", -500);
        let rows = || vec![row("2026-09-01", "Coffee", -500), row("2026-09-09", "New", -900)];
        let mut dry = input(&f.checking.clone(), rows());
        dry.dry_run = true;
        let before = count(&f);
        let d = import_statement(&mut f.conn, &f.ledger.clone(), dry).unwrap();
        assert_eq!(count(&f), before);
        assert!(d.import_id.is_none());
        let imports: i64 = f.conn.query_row("SELECT COUNT(*) FROM imports", [], |r| r.get(0)).unwrap();
        assert_eq!(imports, 0);
        let r = import_statement(&mut f.conn, &f.ledger.clone(), input(&f.checking.clone(), rows())).unwrap();
        assert_eq!(d.summary, r.summary);
        let outcomes = |x: &StatementImportResult| x.rows.iter().map(|r| (r.outcome, r.warnings.clone())).collect::<Vec<_>>();
        assert_eq!(outcomes(&d), outcomes(&r));
        assert_eq!(d.rows[0].transaction_id, r.rows[0].transaction_id); // matched id visible on dry run
        assert!(d.rows[1].transaction_id.is_none());                     // created id hidden on dry run
    }

    #[test]
    fn invalid_rows_are_all_reported_and_nothing_written() {
        let mut f = fx();
        let mut both = row("2026-09-01", "X", -1);
        both.category_id = Some(f.groceries.clone());
        both.transfer_account_id = Some(f.visa.clone());
        let mut bad_cat = row("2026-09-01", "Y", -1);
        bad_cat.category_id = Some("nope".into());
        let rows = vec![row("2026-13-01", "Bad date", -1), row("2026-09-01", "  ", -1),
                        row("2026-09-01", "Zero", 0), both, bad_cat, row("2026-09-02", "Ok", -1)];
        let err = import_statement(&mut f.conn, &f.ledger.clone(), input(&f.checking.clone(), rows)).unwrap_err();
        let StatementImportError::InvalidRows(problems) = err else { panic!() };
        let idx: Vec<usize> = problems.iter().map(|p| p.index).collect();
        assert_eq!(idx, vec![0, 1, 2, 3, 4]);
        assert_eq!(count(&f), 0);
    }

    #[test]
    fn rejects_hidden_and_system_categories_but_allows_inflow() {
        let mut f = fx();
        let transfer_cat = crate::db::repositories::categories::find_system_category(
            &f.conn, &f.ledger, crate::types::system_category::SystemCategory::Transfer).unwrap().id;
        let inflow = crate::db::repositories::categories::find_system_category(
            &f.conn, &f.ledger, crate::types::system_category::SystemCategory::Inflow).unwrap().id;
        let mut a = row("2026-09-01", "Bad", -1);
        a.category_id = Some(transfer_cat);
        let err = import_statement(&mut f.conn, &f.ledger.clone(), input(&f.checking.clone(), vec![a])).unwrap_err();
        assert!(matches!(err, StatementImportError::InvalidRows(_)));
        let mut b = row("2026-09-01", "Salary", 500000);
        b.category_id = Some(inflow);
        assert!(import_statement(&mut f.conn, &f.ledger.clone(), input(&f.checking.clone(), vec![b])).is_ok());
    }

    #[test]
    fn mark_cleared_false_leaves_rows_uncleared() {
        let mut f = fx();
        let mut i = input(&f.checking.clone(), vec![row("2026-09-03", "A", -100)]);
        i.mark_cleared = false;
        let res = import_statement(&mut f.conn, &f.ledger.clone(), i).unwrap();
        let t = txn_repo::get(&f.conn, res.rows[0].transaction_id.as_ref().unwrap()).unwrap();
        assert!(t.cleared_at.is_none());
    }

    fn transfer(date: &str, amount: i64, target: &str) -> StatementRow {
        let mut r = row(date, "Card payment", amount);
        r.transfer_account_id = Some(target.into());
        r
    }

    fn account_rows(f: &Fx, account: &str) -> i64 {
        f.conn.query_row(
            "SELECT COUNT(*) FROM transactions WHERE account_id = ?1 AND payee != 'Starting Balance'",
            [account], |r| r.get(0)).unwrap()
    }

    #[test]
    fn transfer_row_creates_pair_cleared_on_source_side() {
        let mut f = fx();
        let res = import_statement(&mut f.conn, &f.ledger.clone(),
            input(&f.checking.clone(), vec![transfer("2026-09-20", -50000, &f.visa.clone())])).unwrap();
        assert_eq!(res.rows[0].outcome, RowOutcome::TransferCreated);
        let src = txn_repo::get(&f.conn, res.rows[0].transaction_id.as_ref().unwrap()).unwrap();
        assert_eq!(src.account_id, f.checking);
        assert_eq!(src.amount_minor, -50000);
        assert_eq!(src.transfer_account_id.as_deref(), Some(f.visa.as_str()));
        assert!(src.cleared_at.is_some());
        assert_eq!(src.import_id, res.import_id);
        let pair = txn_repo::get_by_transfer_pair(&f.conn, src.transfer_pair_id.as_ref().unwrap(), &src.id).unwrap();
        assert_eq!(pair.account_id, f.visa);
        assert_eq!(pair.amount_minor, 50000);
    }

    #[test]
    fn card_statement_links_to_existing_checking_regular_row() {
        let mut f = fx();
        let checking_row = manual(&mut f, "2026-09-19", -50000);
        let now = crate::domain::timestamps::now_iso();
        txn_repo::set_cleared_at(&f.conn, &f.ledger, &checking_row, Some(&now), &now).unwrap();
        let res = import_statement(&mut f.conn, &f.ledger.clone(),
            input(&f.visa.clone(), vec![transfer("2026-09-20", 50000, &f.checking.clone())])).unwrap();
        assert_eq!(res.rows[0].outcome, RowOutcome::TransferLinked);
        assert_eq!(account_rows(&f, &f.checking), 1, "checking side converted, not duplicated");
        let id: String = f.conn.query_row(
            "SELECT id FROM transactions WHERE account_id = ?1 AND payee != 'Starting Balance'",
            [&f.checking], |r| r.get(0)).unwrap();
        let checking_side = txn_repo::get(&f.conn, &id).unwrap();
        assert!(checking_side.transfer_pair_id.is_some());
        assert_eq!(checking_side.date, "2026-09-19", "pair keeps counterpart date");
        assert!(checking_side.cleared_at.is_some(), "counterpart keeps cleared state");
        assert!(res.affected_accounts.contains(&f.checking));
        assert!(res.affected_accounts.contains(&f.visa));
    }

    #[test]
    fn dry_run_linked_reports_existing_counterpart_id() {
        let mut f = fx();
        let checking_row = manual(&mut f, "2026-09-19", -50000);
        let mut dry = input(&f.visa.clone(), vec![transfer("2026-09-20", 50000, &f.checking.clone())]);
        dry.dry_run = true;
        let res = import_statement(&mut f.conn, &f.ledger.clone(), dry).unwrap();
        assert_eq!(res.rows[0].outcome, RowOutcome::TransferLinked);
        let id = res.rows[0].transaction_id.clone().expect("linked id visible on dry run");
        assert_eq!(id, checking_row);
        let t = txn_repo::get(&f.conn, &id).expect("dry-run id must exist after rollback");
        assert!(t.transfer_pair_id.is_none(), "dry run left the row untouched");
    }

    #[test]
    fn existing_transfer_on_source_side_is_matched() {
        let mut f = fx();
        import_statement(&mut f.conn, &f.ledger.clone(),
            input(&f.checking.clone(), vec![transfer("2026-09-20", -50000, &f.visa.clone())])).unwrap();
        let res = import_statement(&mut f.conn, &f.ledger.clone(),
            input(&f.checking.clone(), vec![transfer("2026-09-21", -50000, &f.visa.clone())])).unwrap();
        assert_eq!(res.rows[0].outcome, RowOutcome::Matched);
        assert_eq!(account_rows(&f, &f.checking), 1);
    }

    #[test]
    fn card_statement_after_checking_transfer_import_matches_visa_side() {
        let mut f = fx();
        import_statement(&mut f.conn, &f.ledger.clone(),
            input(&f.checking.clone(), vec![transfer("2026-09-20", -50000, &f.visa.clone())])).unwrap();
        let res = import_statement(&mut f.conn, &f.ledger.clone(),
            input(&f.visa.clone(), vec![transfer("2026-09-21", 50000, &f.checking.clone())])).unwrap();
        assert_eq!(res.rows[0].outcome, RowOutcome::Matched);
        assert_eq!(account_rows(&f, &f.visa), 1);
    }

    #[test]
    fn lookalike_regular_row_on_source_side_warns_but_still_creates_transfer() {
        let mut f = fx();
        let lookalike = manual(&mut f, "2026-09-20", -50000);
        let mut i = input(&f.checking.clone(), vec![transfer("2026-09-20", -50000, &f.visa.clone())]);
        i.acknowledge_warnings = true;
        let res = import_statement(&mut f.conn, &f.ledger.clone(), i).unwrap();
        assert_eq!(res.rows[0].outcome, RowOutcome::TransferCreated);
        assert_eq!(res.rows[0].warnings[0].code, "possible_duplicate");
        assert_eq!(res.rows[0].warnings[0].transaction_ids, vec![lookalike]);
    }

    #[test]
    fn reconciled_counterpart_is_never_linked() {
        let mut f = fx();
        let visa_row = create_transaction(&mut f.conn, &f.ledger, CreateTransactionInput {
            account_id: f.visa.clone(), category_id: None, payee: "Payment".into(), memo: None,
            amount_minor: 50000, date: "2026-09-19".into() }).unwrap().id;
        let now = crate::domain::timestamps::now_iso();
        txn_repo::set_cleared_at(&f.conn, &f.ledger, &visa_row, Some(&now), &now).unwrap();
        crate::domain::transactions::reconcile_cleared(&mut f.conn, &f.ledger.clone(), Some(&f.visa.clone())).unwrap();
        let res = import_statement(&mut f.conn, &f.ledger.clone(),
            input(&f.checking.clone(), vec![transfer("2026-09-20", -50000, &f.visa.clone())])).unwrap();
        assert_eq!(res.rows[0].outcome, RowOutcome::TransferCreated);
        assert!(txn_repo::get(&f.conn, &visa_row).unwrap().transfer_pair_id.is_none());
    }

    #[test]
    fn transfer_target_validation() {
        let mut f = fx();
        let rows = vec![transfer("2026-09-20", -1, &f.checking.clone()), transfer("2026-09-20", -1, "nope")];
        let err = import_statement(&mut f.conn, &f.ledger.clone(), input(&f.checking.clone(), rows)).unwrap_err();
        let StatementImportError::InvalidRows(p) = err else { panic!() };
        assert_eq!(p.iter().map(|x| x.index).collect::<Vec<_>>(), vec![0, 1]);
    }

    #[test]
    fn transfer_budget_impact_matches_gui_transfer_for_loan_and_tracking() {
        use crate::domain::transfers::create_transfer;
        use crate::types::dto::CreateTransferInput;
        for ty in ["credit", "loan", "tracking"] {
            let mut f = fx();
            let target = if ty == "credit" {
                f.visa.clone()
            } else {
                crate::domain::transfers::tests_support::create_account_with_transfer_category(
                    &mut f.conn, &f.ledger, ty)
            };
            let res = import_statement(&mut f.conn, &f.ledger.clone(),
                input(&f.checking.clone(), vec![transfer("2026-09-20", -10000, &target)])).unwrap();
            let src = txn_repo::get(&f.conn, res.rows[0].transaction_id.as_ref().unwrap()).unwrap();
            let gui = create_transfer(&mut f.conn, &f.ledger.clone(), CreateTransferInput {
                from_account_id: f.checking.clone(), to_account_id: target.clone(), amount_minor: 10000,
                date: "2026-09-25".into(), memo: None }).unwrap();
            assert_eq!(src.budget_impact, gui.outflow_transaction.budget_impact, "{ty}");
            assert_eq!(src.category_id, gui.outflow_transaction.category_id, "{ty}");
            if ty == "credit" {
                // cash -> credit is a pure movement on the Transfer system category.
                assert!(!src.budget_impact);
                let transfer_cat = categories::find_system_category(&f.conn, &f.ledger, SystemCategory::Transfer)
                    .unwrap().id;
                assert_eq!(src.category_id.as_deref(), Some(transfer_cat.as_str()));
            }
        }
    }

    /// Category month activity as the budget screen shows it.
    fn activity(f: &Fx, category_id: &str, year: i32, month: i32) -> i64 {
        crate::domain::monthly_summary::get_month_summary(&f.conn, &f.ledger, year, month).unwrap()
            .groups.iter().flat_map(|g| &g.categories)
            .find(|c| c.category_id == category_id).expect("category in month summary")
            .activity_minor
    }

    #[test]
    fn created_rows_update_running_balance_and_category_activity() {
        let mut f = fx();
        let cat = |mut r: StatementRow, c: &str| { r.category_id = Some(c.into()); r };
        let g = f.groceries.clone();
        let rows = vec![
            cat(row("2026-09-05", "Market", -2000), &g),
            cat(row("2026-09-03", "Corner Grocer", -1250), &g),
            row("2026-09-04", "Refund", 300),
        ];
        let res = import_statement(&mut f.conn, &f.ledger.clone(), input(&f.checking.clone(), rows)).unwrap();
        assert_eq!(res.summary.created, 3);
        let rb = |i: usize| txn_repo::get(&f.conn, res.rows[i].transaction_id.as_ref().unwrap())
            .unwrap().running_balance_minor;
        // Date order: 09-03 -1250, 09-04 +300, 09-05 -2000.
        assert_eq!((rb(1), rb(2), rb(0)), (-1250, -950, -2950));
        assert_eq!(txn_repo::account_balance(&f.conn, &f.checking).unwrap(), -2950);
        assert_eq!(activity(&f, &f.groceries, 2026, 9), -3250);
    }

    #[test]
    fn linked_counterpart_leaves_category_activity_and_balances_correct() {
        let mut f = fx();
        let checking_row = create_transaction(&mut f.conn, &f.ledger, CreateTransactionInput {
            account_id: f.checking.clone(), category_id: Some(f.groceries.clone()), payee: "Card payment".into(),
            memo: None, amount_minor: -50000, date: "2026-09-19".into() }).unwrap();
        assert!(checking_row.budget_impact);
        assert_eq!(activity(&f, &f.groceries, 2026, 9), -50000);

        let res = import_statement(&mut f.conn, &f.ledger.clone(),
            input(&f.visa.clone(), vec![transfer("2026-09-20", 50000, &f.checking.clone())])).unwrap();
        assert_eq!(res.rows[0].outcome, RowOutcome::TransferLinked);
        assert_eq!(activity(&f, &f.groceries, 2026, 9), 0, "Groceries no longer carries the payment");

        let checking_side: TransactionDto = {
            let id: String = f.conn.query_row(
                "SELECT id FROM transactions WHERE account_id = ?1 AND payee != 'Starting Balance'",
                [&f.checking], |r| r.get(0)).unwrap();
            txn_repo::get(&f.conn, &id).unwrap()
        };
        let transfer_cat = categories::find_system_category(&f.conn, &f.ledger, SystemCategory::Transfer)
            .unwrap().id;
        assert_eq!(checking_side.category_id.as_deref(), Some(transfer_cat.as_str()));
        assert!(!checking_side.budget_impact, "cash -> credit is a pure movement");
        assert_eq!(checking_side.amount_minor, -50000);
        assert_eq!(checking_side.running_balance_minor, -50000);

        let visa_side = txn_repo::get(&f.conn, res.rows[0].transaction_id.as_ref().unwrap()).unwrap();
        assert_eq!(visa_side.account_id, f.visa);
        assert_eq!(visa_side.amount_minor, 50000);
        assert_eq!(visa_side.running_balance_minor, 50000);
        assert_eq!(txn_repo::account_balance(&f.conn, &f.checking).unwrap(), -50000);
        assert_eq!(txn_repo::account_balance(&f.conn, &f.visa).unwrap(), 50000);
    }

    #[test]
    fn existing_transfer_plus_lookalike_matches_and_warns_without_second_pair() {
        let mut f = fx();
        let l = manual(&mut f, "2026-09-20", -50000);
        let run = |f: &mut Fx| {
            let mut i = input(&f.checking.clone(), vec![transfer("2026-09-20", -50000, &f.visa.clone())]);
            i.acknowledge_warnings = true;
            import_statement(&mut f.conn, &f.ledger.clone(), i).unwrap()
        };
        let first = run(&mut f);
        assert_eq!(first.rows[0].outcome, RowOutcome::TransferCreated);
        assert_eq!(first.rows[0].warnings[0].transaction_ids, vec![l.clone()]);
        let before = account_rows(&f, &f.checking);
        let second = run(&mut f);
        assert_eq!(second.rows[0].outcome, RowOutcome::Matched);
        assert_eq!(second.rows[0].warnings[0].transaction_ids, vec![l]);
        assert_eq!(account_rows(&f, &f.checking), before);
    }
}
