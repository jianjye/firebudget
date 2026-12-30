use rusqlite::Connection;

use crate::db::repositories::{
    budgets as budget_repo, categories, category_groups, transactions as txn_repo,
};
use crate::domain::timestamps::now_iso;
use crate::errors::AppError;
use crate::types::dto::{
    BudgetDto, BulkBudgetResultDto, BulkBudgetResultEntry, HistoricalCalculationDto,
    MonthBreakdownEntry,
};

/// Set the budgeted amount for a category in a given month.
/// Creates or updates the budget row.
pub fn set_budget_amount(
    conn: &mut Connection,
    ledger_id: &str,
    category_id: &str,
    year: i32,
    month: i32,
    budgeted_minor: i64,
) -> Result<BudgetDto, AppError> {
    if !(1..=12).contains(&month) {
        return Err(AppError::validation("Month must be between 1 and 12"));
    }
    if year < 2000 {
        return Err(AppError::validation("Year must be 2000 or later"));
    }

    // Validate category belongs to the specified ledger
    let cat = categories::get(conn, category_id)?;
    if cat.ledger_id != ledger_id {
        return Err(AppError::validation(
            "Category does not belong to this ledger",
        ));
    }

    let now = now_iso();
    let mut budget = budget_repo::get_or_default(conn, ledger_id, category_id, year, month)?;
    budget.budgeted_minor = budgeted_minor;
    budget.updated_at = now;

    let tx = conn
        .transaction()
        .map_err(|e| AppError::StorageError(e.to_string()))?;
    budget_repo::upsert(&tx, &budget)?;
    recalculate_from(&tx, ledger_id, category_id, year, month)?;
    tx.commit()
        .map_err(|e| AppError::StorageError(e.to_string()))?;

    budget_repo::get_or_default(conn, ledger_id, category_id, year, month)
}

/// Recalculate activity_minor and available_minor for a category from a given month forward.
/// Mirrors Rails BudgetRecalculationJob.
pub fn recalculate_from(
    conn: &Connection,
    ledger_id: &str,
    category_id: &str,
    from_year: i32,
    from_month: i32,
) -> Result<(), AppError> {
    let previous_available =
        calculate_previous_available(conn, ledger_id, category_id, from_year, from_month)?;

    let budgets = budget_repo::list_for_category_from_month(
        conn,
        ledger_id,
        category_id,
        from_year,
        from_month,
    )?;

    let mut prev_avail = previous_available;
    let now = now_iso();

    for mut budget in budgets {
        let activity =
            txn_repo::activity_for_month(conn, ledger_id, category_id, budget.year, budget.month)?;
        let available = prev_avail.checked_add(budget.budgeted_minor)
            .and_then(|value| value.checked_add(activity))
            .ok_or_else(|| AppError::validation("Budget available balance is out of range"))?;

        budget.activity_minor = activity;
        budget.available_minor = available;
        budget.updated_at = now.clone();
        budget_repo::upsert(conn, &budget)?;

        prev_avail = available;
    }

    Ok(())
}

/// Calculate the available balance carried from all months before the given month.
/// available = sum(budgeted_minor before month) + sum(budget-impacting transactions before month)
pub fn calculate_previous_available(
    conn: &Connection,
    ledger_id: &str,
    category_id: &str,
    year: i32,
    month: i32,
) -> Result<i64, AppError> {
    // Sum of all budgeted amounts before this month
    let total_budgeted: i64 = conn
        .prepare(
            "SELECT COALESCE(SUM(budgeted_minor), 0) FROM budgets
             WHERE ledger_id = ?1 AND category_id = ?2
             AND ((year < ?3) OR (year = ?3 AND month < ?4))",
        )?
        .query_row(
            rusqlite::params![ledger_id, category_id, year, month],
            |row| row.get(0),
        )?;

    // Sum of all budget-affecting transactions before this month
    let month_start = format!("{year:04}-{month:02}-01");
    let total_activity: i64 = conn
        .prepare(
            "SELECT COALESCE(SUM(amount_minor), 0) FROM transactions
             WHERE ledger_id = ?1 AND category_id = ?2 AND budget_impact = 1
             AND date < ?3",
        )?
        .query_row(
            rusqlite::params![ledger_id, category_id, month_start],
            |row| row.get(0),
        )?;

    total_budgeted.checked_add(total_activity)
        .ok_or_else(|| AppError::validation("Budget available balance is out of range"))
}

/// Get a single month's budget summary for a category.
pub fn get_budget(
    conn: &Connection,
    ledger_id: &str,
    category_id: &str,
    year: i32,
    month: i32,
) -> Result<BudgetDto, AppError> {
    budget_repo::get_or_default(conn, ledger_id, category_id, year, month)
}

/// Calculate a budget suggestion for a single category. `valid_types` lists the supported types.
pub fn calculate_historical(
    conn: &Connection,
    ledger_id: &str,
    category_id: &str,
    calculation_type: &str,
    year: i32,
    month: i32,
) -> Result<HistoricalCalculationDto, AppError> {
    validate_budget_period(year, month)?;

    let valid_types = [
        "reset_to_zero",
        "match_spending",
        "zero_out_balance",
        "budgeted_last_month",
        "spent_last_month",
        "avg_budgeted_3m",
        "avg_budgeted_6m",
        "avg_budgeted_12m",
        "avg_spent_3m",
        "avg_spent_6m",
        "avg_spent_12m",
        "average_spent",
        "median_spent",
        "highest_spent",
        "lowest_spent",
        "last_month_spent",
        "last_month_budgeted",
    ];
    if !valid_types.contains(&calculation_type) {
        return Err(AppError::validation(format!(
            "Invalid calculation type: '{}'. Valid: {:?}",
            calculation_type, valid_types
        )));
    }

    let result = match calculation_type {
        "reset_to_zero" => HistoricalCalculationDto {
            calculation_type: calculation_type.to_string(),
            result_value: 0,
            month_breakdown: Vec::new(),
        },
        // Budget equal to this month's net outflows. A month with net inflow budgets 0.
        "match_spending" => {
            let activity = txn_repo::activity_for_month(conn, ledger_id, category_id, year, month)?;
            HistoricalCalculationDto {
                calculation_type: calculation_type.to_string(),
                result_value: activity
                    .checked_neg()
                    .ok_or_else(|| AppError::validation("Budget activity is out of range"))?
                    .max(0),
                month_breakdown: vec![MonthBreakdownEntry {
                    year,
                    month,
                    value: activity,
                }],
            }
        }
        // Budget that leaves this month's balance at exactly 0, using the rolled-over
        // balance first. Negative when the rollover exceeds the month's outflows.
        "zero_out_balance" => {
            let previous_available =
                calculate_previous_available(conn, ledger_id, category_id, year, month)?;
            let activity = txn_repo::activity_for_month(conn, ledger_id, category_id, year, month)?;
            let result_value = previous_available
                .checked_add(activity)
                .and_then(i64::checked_neg)
                .ok_or_else(|| AppError::validation("Budget available balance is out of range"))?;
            HistoricalCalculationDto {
                calculation_type: calculation_type.to_string(),
                result_value,
                month_breakdown: vec![MonthBreakdownEntry {
                    year,
                    month,
                    value: activity,
                }],
            }
        }
        "budgeted_last_month" | "last_month_budgeted" => {
            let (py, pm) = previous_month(year, month);
            let budget = budget_repo::get_or_default(conn, ledger_id, category_id, py, pm)?;
            HistoricalCalculationDto {
                calculation_type: calculation_type.to_string(),
                result_value: budget.budgeted_minor,
                month_breakdown: vec![MonthBreakdownEntry {
                    year: py,
                    month: pm,
                    value: budget.budgeted_minor,
                }],
            }
        }
        "spent_last_month" | "last_month_spent" => {
            let (py, pm) = previous_month(year, month);
            let activity = txn_repo::activity_for_month(conn, ledger_id, category_id, py, pm)?;
            HistoricalCalculationDto {
                calculation_type: calculation_type.to_string(),
                result_value: activity.abs(),
                month_breakdown: vec![MonthBreakdownEntry {
                    year: py,
                    month: pm,
                    value: activity.abs(),
                }],
            }
        }
        "avg_budgeted_3m" => average_budgeted(conn, ledger_id, category_id, year, month, 3)?,
        "avg_budgeted_6m" => average_budgeted(conn, ledger_id, category_id, year, month, 6)?,
        "avg_budgeted_12m" => average_budgeted(conn, ledger_id, category_id, year, month, 12)?,
        "avg_spent_3m" | "average_spent" => {
            average_spent(conn, ledger_id, category_id, year, month, 3)?
        }
        "avg_spent_6m" => average_spent(conn, ledger_id, category_id, year, month, 6)?,
        "avg_spent_12m" => average_spent(conn, ledger_id, category_id, year, month, 12)?,
        "median_spent" => {
            let entries = previous_month_entries(conn, ledger_id, category_id, year, month, 3)?;
            let mut values: Vec<i64> = entries
                .iter()
                .map(|(_, _, activity, _)| activity.abs())
                .collect();
            values.sort();
            HistoricalCalculationDto {
                calculation_type: calculation_type.to_string(),
                result_value: if values.is_empty() {
                    0
                } else {
                    values[values.len() / 2]
                },
                month_breakdown: entries
                    .into_iter()
                    .map(|(y, m, activity, _)| MonthBreakdownEntry {
                        year: y,
                        month: m,
                        value: activity.abs(),
                    })
                    .collect(),
            }
        }
        "highest_spent" => {
            let entries = previous_month_entries(conn, ledger_id, category_id, year, month, 3)?;
            HistoricalCalculationDto {
                calculation_type: calculation_type.to_string(),
                result_value: entries
                    .iter()
                    .map(|(_, _, activity, _)| activity.abs())
                    .max()
                    .unwrap_or(0),
                month_breakdown: entries
                    .into_iter()
                    .map(|(y, m, activity, _)| MonthBreakdownEntry {
                        year: y,
                        month: m,
                        value: activity.abs(),
                    })
                    .collect(),
            }
        }
        "lowest_spent" => {
            let entries = previous_month_entries(conn, ledger_id, category_id, year, month, 3)?;
            HistoricalCalculationDto {
                calculation_type: calculation_type.to_string(),
                result_value: entries
                    .iter()
                    .map(|(_, _, activity, _)| activity.abs())
                    .min()
                    .unwrap_or(0),
                month_breakdown: entries
                    .into_iter()
                    .map(|(y, m, activity, _)| MonthBreakdownEntry {
                        year: y,
                        month: m,
                        value: activity.abs(),
                    })
                    .collect(),
            }
        }
        _ => unreachable!("calculation_type already validated"),
    };

    Ok(result)
}

/// Bulk calculate historical budgets for all non-system categories.
pub fn bulk_calculate_historical(
    conn: &mut Connection,
    ledger_id: &str,
    calculation_type: &str,
    year: i32,
    month: i32,
) -> Result<BulkBudgetResultDto, AppError> {
    validate_budget_period(year, month)?;

    let cats = categories::list(conn, ledger_id)?;
    let mut results = Vec::new();
    let mut updated_count = 0i64;
    let mut failed_count = 0i64;

    for cat in &cats {
        let group = category_groups::get(conn, &cat.group_id)?;
        if cat.is_system_category
            || cat.is_hidden
            || group.is_system_category_group
            || group.is_hidden
        {
            continue;
        }

        match calculate_historical(conn, ledger_id, &cat.id, calculation_type, year, month) {
            Ok(hist) => {
                match set_budget_amount(conn, ledger_id, &cat.id, year, month, hist.result_value) {
                    Ok(_) => {
                        updated_count += 1;
                        results.push(BulkBudgetResultEntry {
                            category_id: cat.id.clone(),
                            category_name: cat.name.clone(),
                            budgeted_minor: hist.result_value,
                            success: true,
                            error: None,
                        });
                    }
                    Err(e) => {
                        failed_count += 1;
                        results.push(BulkBudgetResultEntry {
                            category_id: cat.id.clone(),
                            category_name: cat.name.clone(),
                            budgeted_minor: 0,
                            success: false,
                            error: Some(e.to_string()),
                        });
                    }
                }
            }
            Err(e) => {
                failed_count += 1;
                results.push(BulkBudgetResultEntry {
                    category_id: cat.id.clone(),
                    category_name: cat.name.clone(),
                    budgeted_minor: 0,
                    success: false,
                    error: Some(e.to_string()),
                });
            }
        }
    }

    Ok(BulkBudgetResultDto {
        updated_count,
        failed_count,
        results,
    })
}

fn validate_budget_period(year: i32, month: i32) -> Result<(), AppError> {
    if !(1..=12).contains(&month) {
        return Err(AppError::validation(format!("Invalid month: {}", month)));
    }
    if year < 2000 {
        return Err(AppError::validation(format!("Invalid year: {}", year)));
    }
    Ok(())
}

fn previous_month(year: i32, month: i32) -> (i32, i32) {
    if month == 1 {
        (year - 1, 12)
    } else {
        (year, month - 1)
    }
}

fn previous_month_entries(
    conn: &Connection,
    ledger_id: &str,
    category_id: &str,
    year: i32,
    month: i32,
    months_back: usize,
) -> Result<Vec<(i32, i32, i64, i64)>, AppError> {
    let mut entries = Vec::with_capacity(months_back);
    let mut current = (year, month);
    for _ in 0..months_back {
        current = previous_month(current.0, current.1);
        let activity =
            txn_repo::activity_for_month(conn, ledger_id, category_id, current.0, current.1)?;
        let budget =
            budget_repo::get_or_default(conn, ledger_id, category_id, current.0, current.1)?;
        entries.push((current.0, current.1, activity, budget.budgeted_minor));
    }
    entries.reverse();
    Ok(entries)
}

fn average_budgeted(
    conn: &Connection,
    ledger_id: &str,
    category_id: &str,
    year: i32,
    month: i32,
    months_back: usize,
) -> Result<HistoricalCalculationDto, AppError> {
    let entries = previous_month_entries(conn, ledger_id, category_id, year, month, months_back)?;
    let total: i64 = entries.iter().map(|(_, _, _, budgeted)| *budgeted).sum();
    let average = (total as f64 / months_back as f64).round() as i64;
    Ok(HistoricalCalculationDto {
        calculation_type: format!("avg_budgeted_{}m", months_back),
        result_value: average,
        month_breakdown: entries
            .into_iter()
            .map(|(y, m, _, budgeted)| MonthBreakdownEntry {
                year: y,
                month: m,
                value: budgeted,
            })
            .collect(),
    })
}

fn average_spent(
    conn: &Connection,
    ledger_id: &str,
    category_id: &str,
    year: i32,
    month: i32,
    months_back: usize,
) -> Result<HistoricalCalculationDto, AppError> {
    let entries = previous_month_entries(conn, ledger_id, category_id, year, month, months_back)?;
    let total: i64 = entries
        .iter()
        .map(|(_, _, activity, _)| activity.abs())
        .sum();
    let average = (total as f64 / months_back as f64).round() as i64;
    Ok(HistoricalCalculationDto {
        calculation_type: format!("avg_spent_{}m", months_back),
        result_value: average,
        month_breakdown: entries
            .into_iter()
            .map(|(y, m, activity, _)| MonthBreakdownEntry {
                year: y,
                month: m,
                value: activity.abs(),
            })
            .collect(),
    })
}

/// One category's new assigned amount for one month (`set_budget_amounts`).
#[derive(Debug, Clone)]
pub struct AssignRow {
    pub year: i32,
    pub month: i32,
    pub category_id: String,
    pub assigned_minor: i64,
}

#[derive(Debug, Clone, serde::Serialize, PartialEq, Eq)]
pub struct CategoryMonthState {
    pub assigned_minor: i64,
    pub activity_minor: i64,
    pub available_minor: i64,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct AssignChange {
    pub category_id: String,
    pub category_name: String,
    pub before: CategoryMonthState,
    pub after: CategoryMonthState,
}

/// One month of a batch's result. Every month from the earliest to the latest
/// month in the batch is reported, including months with no changed rows,
/// because rollover carries the earlier months' changes into them.
#[derive(Debug, Clone, serde::Serialize)]
pub struct AssignMonthResult {
    pub month: String,
    pub changes: Vec<AssignChange>,
    pub available_to_budget_before_minor: i64,
    pub available_to_budget_after_minor: i64,
    /// Categories left overspent (negative available) this month after the change.
    pub overspent_category_ids: Vec<String>,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct AssignResult {
    pub dry_run: bool,
    /// Rows whose assigned amount changed, across all months.
    pub updated: usize,
    pub months: Vec<AssignMonthResult>,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct AssignProblem {
    pub index: usize,
    pub category_id: String,
    pub problem: String,
}

#[derive(Debug)]
pub enum AssignError {
    InvalidRows(Vec<AssignProblem>),
    App(AppError),
}

impl From<AppError> for AssignError {
    fn from(e: AppError) -> Self {
        Self::App(e)
    }
}
impl From<rusqlite::Error> for AssignError {
    fn from(e: rusqlite::Error) -> Self {
        Self::App(AppError::from(e))
    }
}

pub const MAX_ASSIGN_ROWS: usize = 500;
/// Widest span (earliest to latest month) one batch may cover.
pub const MAX_ASSIGN_MONTHS: i32 = 36;

type MonthStates = (i64, std::collections::HashMap<String, (String, CategoryMonthState)>);

fn category_states(conn: &Connection, ledger_id: &str, year: i32, month: i32) -> Result<MonthStates, AppError> {
    let summary = crate::domain::monthly_summary::get_month_summary(conn, ledger_id, year, month)?;
    let mut map = std::collections::HashMap::new();
    for g in &summary.groups {
        for c in &g.categories {
            map.insert(
                c.category_id.clone(),
                (
                    c.category_name.clone(),
                    CategoryMonthState {
                        assigned_minor: c.budgeted_minor,
                        activity_minor: c.activity_minor,
                        available_minor: c.available_minor,
                    },
                ),
            );
        }
    }
    Ok((summary.available_to_budget_minor, map))
}

pub fn month_index(year: i32, month: i32) -> i32 {
    year * 12 + (month - 1)
}

pub fn month_from_index(i: i32) -> (i32, i32) {
    (i.div_euclid(12), i.rem_euclid(12) + 1)
}

/// Problem with one row's category, or `None` when it may be assigned.
/// Cached per category so a long multi-month batch checks each only once.
fn category_problem(
    conn: &Connection,
    ledger_id: &str,
    category_id: &str,
    cache: &mut std::collections::HashMap<String, Option<String>>,
) -> Result<Option<String>, AppError> {
    if let Some(p) = cache.get(category_id) {
        return Ok(p.clone());
    }
    let problem = match categories::get(conn, category_id) {
        Ok(cat) if cat.ledger_id == ledger_id => {
            let group = category_groups::get(conn, &cat.group_id)?;
            if cat.is_system_category || group.is_system_category_group {
                Some("built-in categories cannot be assigned money".into())
            } else if cat.is_hidden || group.is_hidden {
                Some("category is hidden; unhide it in FireBudget first".into())
            } else {
                None
            }
        }
        _ => Some("category_id not found; call get_budget_month".into()),
    };
    cache.insert(category_id.to_string(), problem.clone());
    Ok(problem)
}

/// Sets assigned amounts for categories in one or more months, all-or-nothing,
/// using the same upsert and cascade as a manual edit. Each changed category is
/// recalculated once, from its earliest changed month. A dry run applies the
/// whole batch inside a transaction, reads the resulting month summaries, then
/// rolls back, so the preview is the combined result of every row. Rows already
/// at the requested amount are omitted from `changes`.
pub fn assign_budgets(
    conn: &mut Connection,
    ledger_id: &str,
    rows: &[AssignRow],
    dry_run: bool,
) -> Result<AssignResult, AssignError> {
    if rows.is_empty() || rows.len() > MAX_ASSIGN_ROWS {
        return Err(AppError::validation(format!("rows must contain 1 to {MAX_ASSIGN_ROWS} entries")).into());
    }
    if rows.iter().any(|r| !(1..=12).contains(&r.month) || r.year < 2000) {
        return Err(AppError::validation("month must be YYYY-MM from 2000-01").into());
    }
    let indexes = rows.iter().map(|r| month_index(r.year, r.month));
    let first = indexes.clone().min().unwrap_or_default();
    let last = indexes.max().unwrap_or_default();
    if last - first + 1 > MAX_ASSIGN_MONTHS {
        return Err(AppError::validation(format!(
            "a batch may span at most {MAX_ASSIGN_MONTHS} months from its earliest to its latest month"
        ))
        .into());
    }

    let mut problems = Vec::new();
    let mut seen = std::collections::HashSet::new();
    let mut cache = std::collections::HashMap::new();
    for (index, row) in rows.iter().enumerate() {
        let problem = if !seen.insert((row.year, row.month, row.category_id.as_str())) {
            Some("this month and category_id appear twice in this batch".into())
        } else {
            category_problem(conn, ledger_id, &row.category_id, &mut cache)?
        };
        if let Some(problem) = problem {
            problems.push(AssignProblem { index, category_id: row.category_id.clone(), problem });
        }
    }
    if !problems.is_empty() {
        return Err(AssignError::InvalidRows(problems));
    }

    let span: Vec<(i32, i32)> = (first..=last).map(month_from_index).collect();
    let before = span
        .iter()
        .map(|&(y, m)| category_states(conn, ledger_id, y, m))
        .collect::<Result<Vec<_>, _>>()?;

    let tx = conn.transaction()?;
    let now = now_iso();
    let mut changed: Vec<&AssignRow> = Vec::new();
    // Earliest changed month per category, in first-seen order.
    let mut cascade: Vec<(&str, i32)> = Vec::new();
    for row in rows {
        let mut budget = budget_repo::get_or_default(&tx, ledger_id, &row.category_id, row.year, row.month)?;
        if budget.budgeted_minor == row.assigned_minor {
            continue;
        }
        budget.budgeted_minor = row.assigned_minor;
        budget.updated_at = now.clone();
        budget_repo::upsert(&tx, &budget)?;
        let idx = month_index(row.year, row.month);
        match cascade.iter_mut().find(|(id, _)| *id == row.category_id) {
            Some((_, earliest)) => *earliest = (*earliest).min(idx),
            None => cascade.push((&row.category_id, idx)),
        }
        changed.push(row);
    }
    for (category_id, idx) in &cascade {
        let (y, m) = month_from_index(*idx);
        recalculate_from(&tx, ledger_id, category_id, y, m)?;
    }
    let after = span
        .iter()
        .map(|&(y, m)| category_states(&tx, ledger_id, y, m))
        .collect::<Result<Vec<_>, _>>()?;
    if dry_run || changed.is_empty() {
        tx.rollback()?;
    } else {
        tx.commit()?;
    }

    let mut updated = 0;
    let months = span
        .iter()
        .zip(before.iter().zip(&after))
        .map(|(&(y, m), ((atb_before, b), (atb_after, a)))| {
            let changes: Vec<AssignChange> = changed
                .iter()
                .filter(|r| (r.year, r.month) == (y, m))
                .filter_map(|r| {
                    let (name, before) = b.get(&r.category_id)?;
                    let (_, after) = a.get(&r.category_id)?;
                    Some(AssignChange {
                        category_id: r.category_id.clone(),
                        category_name: name.clone(),
                        before: before.clone(),
                        after: after.clone(),
                    })
                })
                .collect();
            updated += changes.len();
            let mut overspent: Vec<String> = a
                .iter()
                .filter(|(_, (_, s))| s.available_minor < 0)
                .map(|(id, _)| id.clone())
                .collect();
            overspent.sort();
            AssignMonthResult {
                month: format!("{y:04}-{m:02}"),
                changes,
                available_to_budget_before_minor: *atb_before,
                available_to_budget_after_minor: *atb_after,
                overspent_category_ids: overspent,
            }
        })
        .collect();
    Ok(AssignResult { dry_run, updated, months })
}

/// Copy budgets from the previous month.
pub fn copy_from_previous_month(
    conn: &mut Connection,
    ledger_id: &str,
    year: i32,
    month: i32,
) -> Result<Vec<BudgetDto>, AppError> {
    let (prev_year, prev_month) = if month == 1 {
        (year - 1, 12)
    } else {
        (year, month - 1)
    };

    let prev_budgets = budget_repo::list_for_month(conn, ledger_id, prev_year, prev_month)?;
    let mut results = Vec::new();

    for prev in prev_budgets {
        if prev.budgeted_minor != 0 {
            let budget = set_budget_amount(
                conn,
                ledger_id,
                &prev.category_id,
                year,
                month,
                prev.budgeted_minor,
            )?;
            results.push(budget);
        }
    }

    Ok(results)
}

#[cfg(test)]
#[allow(clippy::inconsistent_digit_grouping)]
mod tests {
    use super::*;
    use crate::db::connection::open_test_connection;
    use crate::domain::accounts::create_account;
    use crate::domain::categories::{create_category, create_category_group};
    use crate::domain::ledgers::create_ledger;
    use crate::domain::transactions::create_transaction;
    use crate::types::dto::{CreateAccountInput, CreateLedgerInput, CreateTransactionInput};

    fn setup() -> (Connection, String, String, String) {
        let mut conn = open_test_connection();
        let ledger = create_ledger(
            &mut conn,
            CreateLedgerInput {
                name: "Test".into(),
                description: None,
                currency: None,
                date_format: None,
                number_format: None,
            },
        )
        .unwrap();
        let group = create_category_group(&conn, &ledger.id, "Monthly").unwrap();
        let cat = create_category(&conn, &ledger.id, &group.id, "Groceries").unwrap();
        let account = create_account(
            &mut conn,
            &ledger.id,
            CreateAccountInput {
                name: "Checking".into(),
                account_type: "cash".into(),
                transfer_category_id: None,
                opening_balance_minor: None,
            },
        )
        .unwrap();
        (conn, ledger.id, cat.id, account.id)
    }

    #[test]
    fn test_set_budget_amount() {
        let (mut conn, lid, cid, _) = setup();
        let b = set_budget_amount(&mut conn, &lid, &cid, 2024, 6, 500_00).unwrap();
        assert_eq!(b.budgeted_minor, 500_00);
        assert_eq!(b.activity_minor, 0);
        assert_eq!(b.available_minor, 500_00);
    }

    #[test]
    fn test_set_budget_amount_rejects_cross_ledger_category() {
        let (mut conn, lid, _, _) = setup();
        let other_ledger = create_ledger(
            &mut conn,
            CreateLedgerInput {
                name: "Other".into(),
                description: None,
                currency: None,
                date_format: None,
                number_format: None,
            },
        )
        .unwrap();
        let other_group = create_category_group(&conn, &other_ledger.id, "Other Group").unwrap();
        let other_cat =
            create_category(&conn, &other_ledger.id, &other_group.id, "Other Cat").unwrap();

        let err = set_budget_amount(&mut conn, &lid, &other_cat.id, 2024, 6, 500_00).unwrap_err();
        assert!(err
            .to_string()
            .contains("Category does not belong to this ledger"));
    }

    #[test]
    fn test_activity_updates_available() {
        let (mut conn, lid, cid, aid) = setup();

        // Set budget
        set_budget_amount(&mut conn, &lid, &cid, 2024, 6, 500_00).unwrap();

        // Create expense transaction
        create_transaction(
            &mut conn,
            &lid,
            CreateTransactionInput {
                account_id: aid,
                category_id: Some(cid.clone()),
                payee: "Store".into(),
                memo: None,
                amount_minor: -200_00,
                date: "2024-06-15".into(),
            },
        )
        .unwrap();

        let b = budget_repo::get_or_default(&conn, &lid, &cid, 2024, 6).unwrap();
        assert_eq!(b.budgeted_minor, 500_00);
        assert_eq!(b.activity_minor, -200_00);
        assert_eq!(b.available_minor, 300_00); // 500 - 200
    }

    #[test]
    fn test_cascade_to_future_months() {
        let (mut conn, lid, cid, aid) = setup();

        // June: budget 500, spend 200 -> available 300
        set_budget_amount(&mut conn, &lid, &cid, 2024, 6, 500_00).unwrap();
        create_transaction(
            &mut conn,
            &lid,
            CreateTransactionInput {
                account_id: aid.clone(),
                category_id: Some(cid.clone()),
                payee: "June".into(),
                memo: None,
                amount_minor: -200_00,
                date: "2024-06-15".into(),
            },
        )
        .unwrap();

        // July: budget 400, no spending -> available = 300 (carryover) + 400 = 700
        set_budget_amount(&mut conn, &lid, &cid, 2024, 7, 400_00).unwrap();

        let july = budget_repo::get_or_default(&conn, &lid, &cid, 2024, 7).unwrap();
        assert_eq!(july.available_minor, 700_00);
    }

    #[test]
    fn test_overspending_carries_forward() {
        let (mut conn, lid, cid, aid) = setup();

        // June: budget 200, spend 500 -> available -300
        set_budget_amount(&mut conn, &lid, &cid, 2024, 6, 200_00).unwrap();
        create_transaction(
            &mut conn,
            &lid,
            CreateTransactionInput {
                account_id: aid.clone(),
                category_id: Some(cid.clone()),
                payee: "Overspend".into(),
                memo: None,
                amount_minor: -500_00,
                date: "2024-06-15".into(),
            },
        )
        .unwrap();

        // July: budget 300 -> available = -300 + 300 = 0
        set_budget_amount(&mut conn, &lid, &cid, 2024, 7, 300_00).unwrap();

        let july = budget_repo::get_or_default(&conn, &lid, &cid, 2024, 7).unwrap();
        assert_eq!(july.available_minor, 0);
    }

    #[test]
    fn test_year_boundary_cascade() {
        let (mut conn, lid, cid, _) = setup();

        set_budget_amount(&mut conn, &lid, &cid, 2024, 12, 1000_00).unwrap();
        set_budget_amount(&mut conn, &lid, &cid, 2025, 1, 500_00).unwrap();

        let jan = budget_repo::get_or_default(&conn, &lid, &cid, 2025, 1).unwrap();
        assert_eq!(jan.available_minor, 1500_00); // 1000 carryover + 500
    }

    #[test]
    fn test_copy_from_previous_month() {
        let (mut conn, lid, cid, _) = setup();

        set_budget_amount(&mut conn, &lid, &cid, 2024, 6, 500_00).unwrap();
        let copied = copy_from_previous_month(&mut conn, &lid, 2024, 7).unwrap();

        assert_eq!(copied.len(), 1);
        assert_eq!(copied[0].budgeted_minor, 500_00);
    }

    #[test]
    fn test_calculate_historical_budgeted_last_month_matches_backend_contract() {
        let (mut conn, lid, cid, _) = setup();

        set_budget_amount(&mut conn, &lid, &cid, 2025, 1, 100_00).unwrap();
        set_budget_amount(&mut conn, &lid, &cid, 2025, 2, 150_00).unwrap();
        set_budget_amount(&mut conn, &lid, &cid, 2025, 3, 200_00).unwrap();

        let result =
            calculate_historical(&conn, &lid, &cid, "budgeted_last_month", 2025, 4).unwrap();
        assert_eq!(result.result_value, 200_00);
        assert_eq!(result.month_breakdown.len(), 1);
        assert_eq!(result.month_breakdown[0].year, 2025);
        assert_eq!(result.month_breakdown[0].month, 3);
        assert_eq!(result.month_breakdown[0].value, 200_00);
    }

    #[test]
    fn test_calculate_historical_avg_budgeted_3m_includes_zero_months() {
        let (mut conn, lid, _, _) = setup();
        let sparse_group = create_category_group(&conn, &lid, "Sparse").unwrap();
        let sparse_cat = create_category(&conn, &lid, &sparse_group.id, "Sparse Category").unwrap();

        set_budget_amount(&mut conn, &lid, &sparse_cat.id, 2025, 3, 90_00).unwrap();

        let result =
            calculate_historical(&conn, &lid, &sparse_cat.id, "avg_budgeted_3m", 2025, 4).unwrap();
        assert_eq!(result.result_value, 30_00);
        assert_eq!(
            result
                .month_breakdown
                .iter()
                .map(|entry| entry.value)
                .collect::<Vec<_>>(),
            vec![0, 0, 90_00]
        );
    }

    #[test]
    fn test_calculate_historical_avg_spent_3m_uses_positive_spending_amounts() {
        let (mut conn, lid, cid, aid) = setup();

        create_transaction(
            &mut conn,
            &lid,
            CreateTransactionInput {
                account_id: aid.clone(),
                category_id: Some(cid.clone()),
                payee: "Jan".into(),
                memo: None,
                amount_minor: -80_00,
                date: "2025-01-15".into(),
            },
        )
        .unwrap();
        create_transaction(
            &mut conn,
            &lid,
            CreateTransactionInput {
                account_id: aid.clone(),
                category_id: Some(cid.clone()),
                payee: "Feb".into(),
                memo: None,
                amount_minor: -120_00,
                date: "2025-02-15".into(),
            },
        )
        .unwrap();
        create_transaction(
            &mut conn,
            &lid,
            CreateTransactionInput {
                account_id: aid,
                category_id: Some(cid.clone()),
                payee: "Mar".into(),
                memo: None,
                amount_minor: -50_00,
                date: "2025-03-15".into(),
            },
        )
        .unwrap();

        let result = calculate_historical(&conn, &lid, &cid, "avg_spent_3m", 2025, 4).unwrap();
        assert_eq!(result.result_value, 83_33);
        assert_eq!(
            result
                .month_breakdown
                .iter()
                .map(|entry| entry.value)
                .collect::<Vec<_>>(),
            vec![80_00, 120_00, 50_00]
        );
    }

    fn add_txn(conn: &mut Connection, lid: &str, aid: &str, cid: &str, amount_minor: i64, date: &str) {
        create_transaction(
            conn,
            lid,
            CreateTransactionInput {
                account_id: aid.to_string(),
                category_id: Some(cid.to_string()),
                payee: "Test Payee".into(),
                memo: None,
                amount_minor,
                date: date.into(),
            },
        )
        .unwrap();
    }

    #[test]
    fn test_calculate_historical_match_spending_equals_month_outflows() {
        let (mut conn, lid, cid, aid) = setup();
        // February leaves 20 in the category; match spending ignores it.
        set_budget_amount(&mut conn, &lid, &cid, 2025, 2, 20_00).unwrap();
        add_txn(&mut conn, &lid, &aid, &cid, -100_00, "2025-03-15");

        let result = calculate_historical(&conn, &lid, &cid, "match_spending", 2025, 3).unwrap();
        assert_eq!(result.result_value, 100_00);
        assert_eq!(result.month_breakdown.len(), 1);
        assert_eq!(result.month_breakdown[0].value, -100_00);
    }

    #[test]
    fn test_calculate_historical_match_spending_floors_net_inflow_at_zero() {
        let (mut conn, lid, cid, aid) = setup();
        add_txn(&mut conn, &lid, &aid, &cid, -10_00, "2025-03-05");
        add_txn(&mut conn, &lid, &aid, &cid, 30_00, "2025-03-20"); // refund

        let result = calculate_historical(&conn, &lid, &cid, "match_spending", 2025, 3).unwrap();
        assert_eq!(result.result_value, 0);
    }

    #[test]
    fn test_calculate_historical_zero_out_balance_uses_rollover_first() {
        let (mut conn, lid, cid, aid) = setup();
        set_budget_amount(&mut conn, &lid, &cid, 2025, 2, 20_00).unwrap();
        add_txn(&mut conn, &lid, &aid, &cid, -100_00, "2025-03-15");

        let result = calculate_historical(&conn, &lid, &cid, "zero_out_balance", 2025, 3).unwrap();
        assert_eq!(result.result_value, 80_00);

        set_budget_amount(&mut conn, &lid, &cid, 2025, 3, result.result_value).unwrap();
        assert_eq!(get_budget(&conn, &lid, &cid, 2025, 3).unwrap().available_minor, 0);
    }

    #[test]
    fn test_calculate_historical_zero_out_balance_goes_negative_to_return_surplus() {
        let (mut conn, lid, cid, aid) = setup();
        set_budget_amount(&mut conn, &lid, &cid, 2025, 2, 20_00).unwrap();
        add_txn(&mut conn, &lid, &aid, &cid, -15_00, "2025-03-15");

        let result = calculate_historical(&conn, &lid, &cid, "zero_out_balance", 2025, 3).unwrap();
        assert_eq!(result.result_value, -5_00);

        set_budget_amount(&mut conn, &lid, &cid, 2025, 3, result.result_value).unwrap();
        assert_eq!(get_budget(&conn, &lid, &cid, 2025, 3).unwrap().available_minor, 0);
    }

    #[test]
    fn test_calculate_historical_zero_out_balance_covers_carried_overspending() {
        let (mut conn, lid, cid, aid) = setup();
        // February overspent by 30, carried into March.
        add_txn(&mut conn, &lid, &aid, &cid, -30_00, "2025-02-10");

        let result = calculate_historical(&conn, &lid, &cid, "zero_out_balance", 2025, 3).unwrap();
        assert_eq!(result.result_value, 30_00);
    }

    #[test]
    fn test_calculate_historical_rejects_removed_cover_spending() {
        let (conn, lid, cid, _) = setup();
        assert!(calculate_historical(&conn, &lid, &cid, "cover_spending", 2025, 3).is_err());
    }

    #[test]
    fn test_bulk_calculate_historical_skips_hidden_and_system_categories_and_updates_zeroes() {
        let (mut conn, lid, visible_cat_id, _) = setup();

        let hidden_group = create_category_group(&conn, &lid, "Hidden").unwrap();
        conn.execute(
            "UPDATE category_groups SET is_hidden = 1 WHERE id = ?1",
            rusqlite::params![hidden_group.id],
        )
        .unwrap();
        let hidden_group_cat =
            create_category(&conn, &lid, &hidden_group.id, "Hidden Group Cat").unwrap();

        let visible_group = create_category_group(&conn, &lid, "Visible Extra").unwrap();
        let hidden_cat = create_category(&conn, &lid, &visible_group.id, "Hidden Cat").unwrap();
        conn.execute(
            "UPDATE categories SET is_hidden = 1 WHERE id = ?1",
            rusqlite::params![hidden_cat.id],
        )
        .unwrap();

        let system_cat = categories::find_system_category(
            &conn,
            &lid,
            crate::types::system_category::SystemCategory::Inflow,
        )
        .unwrap();

        set_budget_amount(&mut conn, &lid, &visible_cat_id, 2025, 4, 125_00).unwrap();
        set_budget_amount(&mut conn, &lid, &hidden_group_cat.id, 2025, 4, 225_00).unwrap();
        set_budget_amount(&mut conn, &lid, &hidden_cat.id, 2025, 4, 325_00).unwrap();
        set_budget_amount(&mut conn, &lid, &system_cat.id, 2025, 4, 425_00).unwrap();

        let expected_updated_count = categories::list(&conn, &lid)
            .unwrap()
            .into_iter()
            .filter(|category| {
                let group = category_groups::get(&conn, &category.group_id).unwrap();
                !category.is_system_category
                    && !category.is_hidden
                    && !group.is_system_category_group
                    && !group.is_hidden
            })
            .count();

        let result = bulk_calculate_historical(&mut conn, &lid, "reset_to_zero", 2025, 4).unwrap();
        assert_eq!(result.updated_count, expected_updated_count as i64);
        assert_eq!(result.failed_count, 0);
        assert_eq!(result.results.len(), expected_updated_count);
        assert!(result
            .results
            .iter()
            .any(|entry| entry.category_id == visible_cat_id && entry.budgeted_minor == 0));
        assert!(!result
            .results
            .iter()
            .any(|entry| entry.category_id == hidden_group_cat.id));
        assert!(!result
            .results
            .iter()
            .any(|entry| entry.category_id == hidden_cat.id));
        assert!(!result
            .results
            .iter()
            .any(|entry| entry.category_id == system_cat.id));

        assert_eq!(
            budget_repo::get_or_default(&conn, &lid, &visible_cat_id, 2025, 4)
                .unwrap()
                .budgeted_minor,
            0
        );
        assert_eq!(
            budget_repo::get_or_default(&conn, &lid, &hidden_group_cat.id, 2025, 4)
                .unwrap()
                .budgeted_minor,
            225_00
        );
        assert_eq!(
            budget_repo::get_or_default(&conn, &lid, &hidden_cat.id, 2025, 4)
                .unwrap()
                .budgeted_minor,
            325_00
        );
        assert_eq!(
            budget_repo::get_or_default(&conn, &lid, &system_cat.id, 2025, 4)
                .unwrap()
                .budgeted_minor,
            425_00
        );
    }
}
