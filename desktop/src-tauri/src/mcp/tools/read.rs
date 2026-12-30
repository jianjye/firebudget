//! Read-only MCP tools. Outputs are compact: no timestamps, sort orders, or
//! internal flags.

use rusqlite::Connection;
use serde::Deserialize;
use serde_json::{json, Value};

use super::{app_error, args, resolve_ledger, Effects, ToolError};
use crate::db::repositories::{
    accounts as account_repo, categories as cat_repo, category_groups, ledgers as ledger_repo,
    transactions as txn_repo,
};
use crate::domain::transactions::validate_date_format;
use crate::domain::{budgets, monthly_summary, scheduled, spending};
use crate::types::system_category::SystemCategory;

const PAYEES_DEFAULT_LIMIT: i64 = 50;
const PAYEES_MAX_LIMIT: i64 = 200;
const TRANSACTIONS_DEFAULT_LIMIT: i64 = 200;
const TRANSACTIONS_MAX_LIMIT: i64 = 1000;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Empty {}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct LedgerOnly {
    ledger_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AccountsArgs {
    ledger_id: Option<String>,
    #[serde(default)]
    include_closed: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PayeesArgs {
    ledger_id: Option<String>,
    query: Option<String>,
    limit: Option<i64>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct TxnArgs {
    ledger_id: Option<String>,
    account_id: Option<String>,
    from: Option<String>,
    to: Option<String>,
    payee: Option<String>,
    memo: Option<String>,
    /// Absent = any; null = uncategorized; string = that category.
    #[serde(default, deserialize_with = "explicit_null")]
    category_id: Option<Option<String>>,
    amount_minor: Option<i64>,
    min_amount_minor: Option<i64>,
    max_amount_minor: Option<i64>,
    cleared: Option<bool>,
    reconciled: Option<bool>,
    limit: Option<i64>,
}

/// Distinguishes an explicit `null` (`Some(None)`) from an absent field (`None`).
fn explicit_null<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<Option<String>>, D::Error> {
    Option::<String>::deserialize(d).map(Some)
}

/// Parses `YYYY-MM` into (year, month).
pub(crate) fn parse_month(s: &str) -> Result<(i32, i32), ToolError> {
    let bad = || ToolError::new("invalid_arguments", format!("'{s}' is not a YYYY-MM month"));
    let (y, m) = s.split_once('-').ok_or_else(bad)?;
    if y.len() != 4 || m.len() != 2 {
        return Err(bad());
    }
    let (y, m): (i32, i32) = (y.parse().map_err(|_| bad())?, m.parse().map_err(|_| bad())?);
    if !(1..=12).contains(&m) || y < 2000 {
        return Err(bad());
    }
    Ok((y, m))
}

fn check_date(d: &str) -> Result<(), ToolError> {
    validate_date_format(d).map_err(|_| {
        ToolError::new("invalid_arguments", format!("'{d}' is not a YYYY-MM-DD date"))
    })
}

pub fn run_list_ledgers(conn: &mut Connection, a: Value) -> Result<(Value, Effects), ToolError> {
    let _: Empty = args(a)?;
    let out: Vec<Value> = ledger_repo::list(conn)?
        .into_iter()
        .filter(|l| l.setup_status == "ready")
        .map(|l| {
            json!({"id": l.id, "name": l.name, "currency": l.currency,
                   "minor_unit": l.currency_minor_unit})
        })
        .collect();
    Ok((json!(out), Effects::default()))
}

pub fn run_list_accounts(conn: &mut Connection, a: Value) -> Result<(Value, Effects), ToolError> {
    let a: AccountsArgs = args(a)?;
    let ledger = resolve_ledger(conn, a.ledger_id)?;
    let mut out = Vec::new();
    for acc in account_repo::list(conn, &ledger)? {
        let closed = acc.closed_at.is_some();
        if closed && !a.include_closed {
            continue;
        }
        let (last_at, reconciled_balance, latest) = txn_repo::reconciliation_status(conn, &acc.id)?;
        let mut row = json!({
            "id": acc.id,
            "name": acc.name,
            "type": acc.account_type,
            "closed": closed,
            // The repo's SQL always fills this via COALESCE(SUM(...), 0).
            "balance_minor": acc.current_balance_minor.unwrap_or(0),
            "cleared_balance_minor": txn_repo::cleared_totals(conn, &ledger, Some(&acc.id))?.0,
        });
        if let Some(last_at) = last_at {
            let (id, date) = latest.unwrap_or_default();
            row["last_reconciliation"] = json!({
                "reconciled_at": last_at,
                "reconciled_balance_minor": reconciled_balance,
                "latest_transaction_id": id,
                "latest_transaction_date": date,
            });
        }
        out.push(row);
    }
    Ok((json!(out), Effects::default()))
}

pub fn run_list_categories(conn: &mut Connection, a: Value) -> Result<(Value, Effects), ToolError> {
    let a: LedgerOnly = args(a)?;
    let ledger = resolve_ledger(conn, a.ledger_id)?;
    let cats = cat_repo::list(conn, &ledger)?;
    let inflow = SystemCategory::Inflow.key();
    let mut out = Vec::new();
    for g in category_groups::list(conn, &ledger)? {
        if g.is_hidden {
            continue;
        }
        let items: Vec<Value> = cats
            .iter()
            .filter(|c| c.group_id == g.id && !c.is_hidden)
            // Of the built-ins only inflow may be assigned, so only it is listed.
            .filter(|c| !c.is_system_category || c.system_key.as_deref() == Some(inflow))
            .map(|c| match &c.system_key {
                Some(k) => json!({"id": c.id, "name": c.name, "system_key": k}),
                None => json!({"id": c.id, "name": c.name}),
            })
            .collect();
        if !items.is_empty() {
            out.push(json!({"group_id": g.id, "group_name": g.name, "categories": items}));
        }
    }
    Ok((json!(out), Effects::default()))
}

pub fn run_list_payees(conn: &mut Connection, a: Value) -> Result<(Value, Effects), ToolError> {
    let a: PayeesArgs = args(a)?;
    let ledger = resolve_ledger(conn, a.ledger_id)?;
    let limit = a
        .limit
        .unwrap_or(PAYEES_DEFAULT_LIMIT)
        .clamp(1, PAYEES_MAX_LIMIT);
    let payees = txn_repo::payee_usage(conn, &ledger, a.query.as_deref(), limit)?;
    Ok((json!(payees), Effects::default()))
}

pub fn run_list_transactions(
    conn: &mut Connection,
    a: Value,
) -> Result<(Value, Effects), ToolError> {
    let a: TxnArgs = args(a)?;
    let ledger = resolve_ledger(conn, a.ledger_id)?;
    for d in a.from.iter().chain(&a.to) {
        check_date(d)?;
    }
    if a.amount_minor.is_some() && (a.min_amount_minor.is_some() || a.max_amount_minor.is_some()) {
        return Err(ToolError::new(
            "invalid_arguments",
            "pass either amount_minor or min_amount_minor/max_amount_minor, not both",
        ));
    }
    let limit = a
        .limit
        .unwrap_or(TRANSACTIONS_DEFAULT_LIMIT)
        .clamp(1, TRANSACTIONS_MAX_LIMIT);
    let filter = txn_repo::TxnSearch {
        account_id: a.account_id,
        from: a.from,
        to: a.to,
        payee: a.payee.filter(|p| !p.trim().is_empty()),
        memo: a.memo.filter(|m| !m.trim().is_empty()),
        category_id: a.category_id,
        min_amount_minor: a.amount_minor.or(a.min_amount_minor),
        max_amount_minor: a.amount_minor.or(a.max_amount_minor),
        cleared: a.cleared,
        reconciled: a.reconciled,
    };
    let (rows, truncated) = txn_repo::search(conn, &ledger, &filter, limit)?;
    let txns: Vec<Value> = rows
        .into_iter()
        .map(|t| {
            json!({
                "id": t.id,
                "date": t.date,
                "account_id": t.account_id,
                "account_name": t.account_name,
                "payee": t.payee,
                "memo": t.memo,
                "amount_minor": t.amount_minor,
                "category_id": t.category_id,
                "transfer_account_id": t.transfer_account_id,
                "cleared": t.cleared_at.is_some(),
                "reconciled": t.reconciled_at.is_some(),
                "import_id": t.import_id,
            })
        })
        .collect();
    Ok((
        json!({"transactions": txns, "truncated": truncated}),
        Effects::default(),
    ))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct MonthArgs {
    ledger_id: Option<String>,
    month: String,
}

pub fn run_get_budget_month(conn: &mut Connection, a: Value) -> Result<(Value, Effects), ToolError> {
    let a: MonthArgs = args(a)?;
    let ledger = resolve_ledger(conn, a.ledger_id)?;
    let (year, month) = parse_month(&a.month)?;
    let s = monthly_summary::get_month_summary(conn, &ledger, year, month)?;
    let groups: Vec<Value> = s
        .groups
        .iter()
        .filter(|g| !g.is_system && !g.is_hidden)
        .map(|g| {
            let cats: Vec<Value> = g
                .categories
                .iter()
                .filter(|c| !c.is_hidden)
                .map(|c| {
                    json!({"id": c.category_id, "name": c.category_name,
                           "assigned_minor": c.budgeted_minor, "activity_minor": c.activity_minor,
                           "available_minor": c.available_minor})
                })
                .collect();
            json!({"group_id": g.group_id, "group_name": g.group_name,
                   "assigned_minor": g.budgeted_minor, "activity_minor": g.activity_minor,
                   "available_minor": g.available_minor, "categories": cats})
        })
        .collect();
    let h = &s.hidden_categories_summary;
    Ok((
        json!({
            "month": a.month,
            "available_to_budget_minor": s.available_to_budget_minor,
            "income_minor": s.income_minor,
            "assigned_minor": s.budgeted_minor,
            "activity_minor": s.activity_minor,
            "overspent_minor": s.overspent_minor,
            "not_budgeted_last_month_minor": s.not_budgeted_last_month_minor,
            "overspent_last_month_minor": s.overspent_last_month_minor,
            "groups": groups,
            "hidden_categories": {"count": h.count, "assigned_minor": h.budgeted_minor,
                                  "activity_minor": h.activity_minor, "available_minor": h.available_minor},
        }),
        Effects::default(),
    ))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RangeArgs {
    ledger_id: Option<String>,
    from: String,
    to: Option<String>,
    #[serde(default)]
    category_ids: Vec<String>,
}

/// Months `get_budget_range` returns when `to` is omitted (the app's 6-month view).
const RANGE_DEFAULT_MONTHS: i32 = 6;
const RANGE_MAX_MONTHS: i32 = 36;

/// Budget per month over a range, column-wise: each category is listed once
/// with one value per month, in the order of `months`. Same rows and figures as
/// `get_budget_month` (visible, non-built-in categories), without group totals.
pub fn run_get_budget_range(conn: &mut Connection, a: Value) -> Result<(Value, Effects), ToolError> {
    let a: RangeArgs = args(a)?;
    let ledger = resolve_ledger(conn, a.ledger_id)?;
    let from = parse_month(&a.from)?;
    let start = budgets::month_index(from.0, from.1);
    let end = match a.to.as_deref() {
        Some(to) => {
            let to = parse_month(to)?;
            budgets::month_index(to.0, to.1)
        }
        None => start + RANGE_DEFAULT_MONTHS - 1,
    };
    let invalid = |m: String| ToolError::new("invalid_arguments", m);
    if end < start {
        return Err(invalid("to must be the same month as from or later".into()));
    }
    if end - start + 1 > RANGE_MAX_MONTHS {
        return Err(invalid(format!("at most {RANGE_MAX_MONTHS} months per request")));
    }
    let wanted: std::collections::HashSet<&str> = a.category_ids.iter().map(String::as_str).collect();

    let n = (end - start + 1) as usize;
    let mut months = Vec::with_capacity(n);
    let (mut atb, mut income, mut overspent) = (Vec::new(), Vec::new(), Vec::new());
    // Category id -> row, kept in the order categories first appear.
    let mut order: Vec<String> = Vec::new();
    let mut cats: std::collections::HashMap<String, Value> = std::collections::HashMap::new();
    for (i, idx) in (start..=end).enumerate() {
        let (y, m) = budgets::month_from_index(idx);
        let s = monthly_summary::get_month_summary(conn, &ledger, y, m)?;
        months.push(format!("{y:04}-{m:02}"));
        atb.push(s.available_to_budget_minor);
        income.push(s.income_minor);
        overspent.push(s.overspent_minor);
        for g in s.groups.iter().filter(|g| !g.is_system && !g.is_hidden) {
            for c in g.categories.iter().filter(|c| !c.is_hidden) {
                if !wanted.is_empty() && !wanted.contains(c.category_id.as_str()) {
                    continue;
                }
                let row = cats.entry(c.category_id.clone()).or_insert_with(|| {
                    order.push(c.category_id.clone());
                    json!({"id": c.category_id, "name": c.category_name,
                           "group_id": g.group_id, "group_name": g.group_name,
                           "assigned_minor": vec![0; n], "activity_minor": vec![0; n],
                           "available_minor": vec![0; n]})
                });
                row["assigned_minor"][i] = json!(c.budgeted_minor);
                row["activity_minor"][i] = json!(c.activity_minor);
                row["available_minor"][i] = json!(c.available_minor);
            }
        }
    }
    let missing: Vec<&str> = a.category_ids.iter().map(String::as_str).filter(|id| !cats.contains_key(*id)).collect();
    if !missing.is_empty() {
        return Err(invalid(format!(
            "category_ids not found among visible categories: {}; call list_categories",
            missing.join(", ")
        )));
    }
    let categories: Vec<Value> = order.into_iter().filter_map(|id| cats.remove(&id)).collect();
    Ok((
        json!({
            "from": months.first(),
            "to": months.last(),
            "months": months,
            "available_to_budget_minor": atb,
            "income_minor": income,
            "overspent_minor": overspent,
            "categories": categories,
        }),
        Effects::default(),
    ))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SpendingArgs {
    ledger_id: Option<String>,
    from: String,
    to: String,
    #[serde(default)]
    group_by: Option<String>,
    #[serde(default)]
    category_ids: Vec<String>,
}

pub fn run_get_spending_summary(conn: &mut Connection, a: Value) -> Result<(Value, Effects), ToolError> {
    let a: SpendingArgs = args(a)?;
    let ledger = resolve_ledger(conn, a.ledger_id)?;
    let group_by = match a.group_by.as_deref().unwrap_or("category") {
        "category" => spending::GroupBy::Category,
        "group" => spending::GroupBy::Group,
        "payee" => spending::GroupBy::Payee,
        other => {
            return Err(ToolError::new(
                "invalid_arguments",
                format!("group_by '{other}' must be category, group or payee"),
            ))
        }
    };
    let out = spending::spending_summary(
        conn,
        &ledger,
        parse_month(&a.from)?,
        parse_month(&a.to)?,
        group_by,
        &a.category_ids,
    )
    .map_err(|e| app_error(e, "invalid_arguments"))?;
    Ok((json!(out), Effects::default()))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ScheduledArgs {
    ledger_id: Option<String>,
    account_id: Option<String>,
    from: String,
    to: String,
}

const MAX_SCHEDULED_DAYS: i64 = 400;

pub fn run_list_scheduled(conn: &mut Connection, a: Value) -> Result<(Value, Effects), ToolError> {
    let a: ScheduledArgs = args(a)?;
    let ledger = resolve_ledger(conn, a.ledger_id)?;
    check_date(&a.from)?;
    check_date(&a.to)?;
    let days = chrono::NaiveDate::parse_from_str(&a.to, "%Y-%m-%d").unwrap()
        - chrono::NaiveDate::parse_from_str(&a.from, "%Y-%m-%d").unwrap();
    if days.num_days() > MAX_SCHEDULED_DAYS {
        return Err(ToolError::new(
            "invalid_arguments",
            format!("from..to may span at most {MAX_SCHEDULED_DAYS} days"),
        ));
    }
    let rows = scheduled::list_scheduled(conn, &ledger, a.account_id.as_deref(), &a.from, &a.to)
        .map_err(|e| app_error(e, "invalid_arguments"))?;
    Ok((json!(rows), Effects::default()))
}
