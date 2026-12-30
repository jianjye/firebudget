//! Activity per month for agents (`get_spending_summary`). Uses the same
//! rows as the budget screen's Activity column: budget-impacting
//! transactions in non-built-in categories, so transfers between budget
//! accounts are excluded and loan/tracking transfers count, exactly as in the
//! app. Income (Available to Budget inflows) and uncategorized
//! budget-impacting rows are reported separately.

use std::collections::BTreeMap;

use rusqlite::{params, Connection};
use serde::Serialize;

use crate::errors::AppError;
use crate::types::system_category::SystemCategory;

pub const MAX_MONTHS: i32 = 36;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GroupBy {
    Category,
    Group,
    Payee,
}

#[derive(Debug, Clone, Serialize)]
pub struct SpendingRow {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub category_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub category_name: Option<String>,
    pub group_id: Option<String>,
    pub group_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub payee: Option<String>,
    /// Month (YYYY-MM) to activity in minor units; months with no activity are omitted.
    pub by_month: BTreeMap<String, i64>,
    pub total_minor: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct SpendingSummary {
    pub from: String,
    pub to: String,
    pub months: Vec<String>,
    pub rows: Vec<SpendingRow>,
    /// Sum of `rows` per month.
    pub activity_by_month: BTreeMap<String, i64>,
    pub income_by_month: BTreeMap<String, i64>,
    pub uncategorized_by_month: BTreeMap<String, i64>,
}

fn month_index(ym: (i32, i32)) -> i32 {
    ym.0 * 12 + (ym.1 - 1)
}

pub fn spending_summary(
    conn: &Connection,
    ledger_id: &str,
    from: (i32, i32),
    to: (i32, i32),
    group_by: GroupBy,
    category_ids: &[String],
) -> Result<SpendingSummary, AppError> {
    let (start, end) = (month_index(from), month_index(to));
    if end < start {
        return Err(AppError::validation("to must be the same month as from or later"));
    }
    if end - start + 1 > MAX_MONTHS {
        return Err(AppError::validation(format!("at most {MAX_MONTHS} months per request")));
    }
    let fmt = |i: i32| format!("{:04}-{:02}", i.div_euclid(12), i.rem_euclid(12) + 1);
    let months: Vec<String> = (start..=end).map(fmt).collect();
    let start_date = format!("{}-01", fmt(start));
    let end_date = format!("{}-01", fmt(end + 1));

    let key_sql = match group_by {
        GroupBy::Category => "c.id, c.name, cg.id, cg.name, NULL",
        GroupBy::Group => "NULL, NULL, cg.id, cg.name, NULL",
        GroupBy::Payee => "NULL, NULL, NULL, NULL, t.payee",
    };
    let group_sql = match group_by {
        GroupBy::Category => "c.id",
        GroupBy::Group => "cg.id",
        GroupBy::Payee => "t.payee",
    };
    let filter_json = serde_json::to_string(category_ids).map_err(|e| AppError::Internal(e.to_string()))?;
    let sql = format!(
        "SELECT {key_sql}, substr(t.date, 1, 7) AS ym, SUM(t.amount_minor)
           FROM transactions t
           JOIN categories c ON c.id = t.category_id
           JOIN category_groups cg ON cg.id = c.group_id
          WHERE t.ledger_id = ?1 AND t.budget_impact = 1
            AND t.date >= ?2 AND t.date < ?3
            AND c.is_system_category = 0 AND cg.is_system_category_group = 0
            AND (?4 = '[]' OR c.id IN (SELECT value FROM json_each(?4)))
          GROUP BY {group_sql}, ym"
    );
    let mut stmt = conn.prepare(&sql)?;
    let raw = stmt
        .query_map(params![ledger_id, start_date, end_date, filter_json], |r| {
            Ok((
                r.get::<_, Option<String>>(0)?,
                r.get::<_, Option<String>>(1)?,
                r.get::<_, Option<String>>(2)?,
                r.get::<_, Option<String>>(3)?,
                r.get::<_, Option<String>>(4)?,
                r.get::<_, String>(5)?,
                r.get::<_, i64>(6)?,
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?;

    let mut rows: BTreeMap<(Option<String>, Option<String>, Option<String>), SpendingRow> = BTreeMap::new();
    let mut activity_by_month = BTreeMap::new();
    for (cat_id, cat_name, group_id, group_name, payee, ym, sum) in raw {
        let key = (group_id.clone(), cat_id.clone(), payee.clone());
        let row = rows.entry(key).or_insert_with(|| SpendingRow {
            category_id: cat_id,
            category_name: cat_name,
            group_id,
            group_name,
            payee,
            by_month: BTreeMap::new(),
            total_minor: 0,
        });
        row.by_month.insert(ym.clone(), sum);
        row.total_minor = row.total_minor.saturating_add(sum);
        *activity_by_month.entry(ym).or_insert(0i64) += sum;
    }
    let mut rows: Vec<SpendingRow> = rows.into_values().collect();
    // Biggest spending first.
    rows.sort_by(|a, b| a.total_minor.cmp(&b.total_minor));

    let per_month = |sql: &str, bind: &[&dyn rusqlite::ToSql]| -> Result<BTreeMap<String, i64>, AppError> {
        let mut stmt = conn.prepare(sql)?;
        let pairs = stmt
            .query_map(bind, |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(pairs.into_iter().collect())
    };
    let income_by_month = per_month(
        "SELECT substr(t.date, 1, 7), SUM(t.amount_minor) FROM transactions t
           JOIN categories c ON c.id = t.category_id
          WHERE t.ledger_id = ?1 AND t.budget_impact = 1 AND t.date >= ?2 AND t.date < ?3
            AND c.system_key = ?4
          GROUP BY 1",
        params![ledger_id, start_date, end_date, SystemCategory::Inflow.key()],
    )?;
    let uncategorized_by_month = per_month(
        "SELECT substr(t.date, 1, 7), SUM(t.amount_minor) FROM transactions t
          WHERE t.ledger_id = ?1 AND t.budget_impact = 1 AND t.date >= ?2 AND t.date < ?3
            AND t.category_id IS NULL
          GROUP BY 1",
        params![ledger_id, start_date, end_date],
    )?;
    Ok(SpendingSummary {
        from: fmt(start),
        to: fmt(end),
        months,
        rows,
        activity_by_month,
        income_by_month,
        uncategorized_by_month,
    })
}
