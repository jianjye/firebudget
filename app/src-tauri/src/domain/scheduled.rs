//! Scheduled rows for agents (`list_scheduled`): recurring transactions
//! (already entered and upcoming) and generated loan interest (posted and
//! projected), so statement rows can be matched to them on purpose.
//!
//! Amounts are from `account_id`'s perspective. Recurring transfers appear
//! once: on the outflow side, or on the requested account's side.

use chrono::{Datelike, NaiveDate};
use rusqlite::{params, Connection};
use serde::Serialize;

use crate::db::repositories::recurring_transactions;
use crate::domain::{loan_interest, recurring};
use crate::errors::AppError;
use crate::types::enums::RecurrenceIntervalUnit;

/// Upcoming dates listed per recurring rule at most.
const MAX_UPCOMING_PER_RULE: usize = 60;

#[derive(Debug, Clone, Serialize)]
pub struct ScheduledRow {
    /// `recurring` or `loan_interest`.
    pub kind: &'static str,
    /// `entered` / `upcoming` for recurring; `posted` / `projected` for loan interest.
    pub status: &'static str,
    pub date: String,
    pub account_id: String,
    pub payee: String,
    pub amount_minor: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub transfer_account_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub category_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub transaction_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rule_id: Option<String>,
    /// For recurring rows, e.g. "every 1 month from 2026-02-05".
    #[serde(skip_serializing_if = "Option::is_none")]
    pub schedule: Option<String>,
    /// For recurring rows whose rule has one: its last possible date (inclusive).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub end_date: Option<String>,
}

fn d(s: &str) -> Result<NaiveDate, AppError> {
    recurring::parse_date(s)
}

pub fn list_scheduled(
    conn: &Connection,
    ledger_id: &str,
    account_id: Option<&str>,
    from: &str,
    to: &str,
) -> Result<Vec<ScheduledRow>, AppError> {
    let (from_d, to_d) = (d(from)?, d(to)?);
    if to_d < from_d {
        return Err(AppError::validation("to must be on or after from"));
    }
    let mut out = Vec::new();
    let schedule = |count: i64, unit: &str, start: &str| format!("every {count} {unit} from {start}");

    // Recurring rows already entered as transactions.
    let mut stmt = conn.prepare(
        "SELECT t.id, t.date, t.account_id, t.payee, t.amount_minor, t.transfer_account_id,
                t.category_id, r.id, r.interval_count, r.interval_unit, r.start_date, r.end_date
           FROM transactions t
           JOIN recurring_occurrences o ON o.id = t.recurring_occurrence_id
           JOIN recurring_transactions r ON r.id = o.recurring_transaction_id
          WHERE t.ledger_id = ?1 AND t.date BETWEEN ?2 AND ?3
            AND (?4 IS NULL OR t.account_id = ?4)
            AND (?4 IS NOT NULL OR t.transfer_pair_id IS NULL OR t.amount_minor < 0)
          ORDER BY t.date, t.id",
    )?;
    let entered = stmt
        .query_map(params![ledger_id, from, to, account_id], |r| {
            Ok((
                ScheduledRow {
                    kind: "recurring",
                    status: "entered",
                    transaction_id: Some(r.get(0)?),
                    date: r.get(1)?,
                    account_id: r.get(2)?,
                    payee: r.get(3)?,
                    amount_minor: r.get(4)?,
                    transfer_account_id: r.get(5)?,
                    category_id: r.get(6)?,
                    rule_id: Some(r.get(7)?),
                    schedule: None,
                    end_date: r.get(11)?,
                },
                r.get::<_, i64>(8)?,
                r.get::<_, String>(9)?,
                r.get::<_, String>(10)?,
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    for (mut row, count, unit, start) in entered {
        row.schedule = Some(schedule(count, &unit, &start));
        out.push(row);
    }

    // Upcoming recurring dates not yet entered.
    for rule in recurring_transactions::list_active(conn, ledger_id)? {
        let on_account = account_id.is_none_or(|a| {
            rule.source_account_id == a || rule.destination_account_id.as_deref() == Some(a)
        });
        // A rule touching a closed account is not materialized.
        let blocked = rule.source_account_is_closed == Some(true)
            || rule.destination_account_is_closed == Some(true);
        if !on_account || blocked {
            continue;
        }
        let unit = RecurrenceIntervalUnit::parse(&rule.interval_unit)?;
        let mut date = d(&rule.next_date)?;
        // The end date is inclusive; nothing upcoming lies past it.
        let last = match rule.end_date.as_deref() {
            Some(end) => to_d.min(d(end)?),
            None => to_d,
        };
        let mut listed = 0;
        while date <= last && listed < MAX_UPCOMING_PER_RULE {
            if date >= from_d {
                // A transfer is shown from the requested account's side when it is the destination.
                let (acct, other, amount) = match (&rule.destination_account_id, account_id) {
                    (Some(dest), Some(a)) if dest == a => {
                        (dest.clone(), Some(rule.source_account_id.clone()), rule.amount_minor)
                    }
                    (Some(dest), _) => (rule.source_account_id.clone(), Some(dest.clone()), -rule.amount_minor),
                    (None, _) => (rule.source_account_id.clone(), None, rule.amount_minor),
                };
                out.push(ScheduledRow {
                    kind: "recurring",
                    status: "upcoming",
                    date: date.format("%Y-%m-%d").to_string(),
                    account_id: acct,
                    payee: rule.payee.clone(),
                    amount_minor: amount,
                    transfer_account_id: other,
                    category_id: rule.category_id.clone(),
                    transaction_id: None,
                    rule_id: Some(rule.id.clone()),
                    schedule: Some(schedule(rule.interval_count, &rule.interval_unit, &rule.start_date)),
                    end_date: rule.end_date.clone(),
                });
                listed += 1;
            }
            date = recurring::next_date(
                date,
                rule.interval_count,
                unit,
                rule.anchor_day,
                rule.anchor_is_month_end,
            )?;
        }
    }

    // Generated loan interest: posted rows, then projections for months not yet posted.
    for settings in loan_interest::list_settings(conn, ledger_id)? {
        if account_id.is_some_and(|a| a != settings.account_id) {
            continue;
        }
        let mut posted_months = std::collections::HashSet::new();
        let mut stmt = conn.prepare(
            "SELECT p.year, p.month, t.id, t.date, t.amount_minor, t.payee, t.category_id
               FROM loan_interest_postings p LEFT JOIN transactions t ON t.id = p.transaction_id
              WHERE p.account_id = ?1 ORDER BY p.year, p.month",
        )?;
        let posted = stmt
            .query_map([&settings.account_id], |r| {
                Ok((
                    r.get::<_, i32>(0)?,
                    r.get::<_, i32>(1)?,
                    r.get::<_, Option<String>>(2)?,
                    r.get::<_, Option<String>>(3)?,
                    r.get::<_, Option<i64>>(4)?,
                    r.get::<_, Option<String>>(5)?,
                    r.get::<_, Option<String>>(6)?,
                ))
            })?
            .collect::<Result<Vec<_>, _>>()?;
        for (year, month, id, date, amount, payee, category_id) in posted {
            posted_months.insert((year, month));
            // A zero-interest posting has no transaction but still counts as posted.
            let (Some(id), Some(date), Some(amount), Some(payee)) = (id, date, amount, payee) else {
                continue;
            };
            if date.as_str() >= from && date.as_str() <= to {
                out.push(ScheduledRow {
                    kind: "loan_interest",
                    status: "posted",
                    date,
                    account_id: settings.account_id.clone(),
                    payee,
                    amount_minor: amount,
                    transfer_account_id: None,
                    category_id,
                    transaction_id: Some(id),
                    rule_id: None,
                    schedule: None,
                    end_date: None,
                });
            }
        }
        if !settings.enabled {
            continue;
        }
        // Interest is dated the last day of its month; project each unposted month ending in range.
        let start = d(&settings.accrual_start_date)?.max(from_d.with_day(1).unwrap_or(from_d));
        let (mut y, mut m) = (start.year(), start.month());
        loop {
            let first = NaiveDate::from_ymd_opt(y, m, 1)
                .ok_or_else(|| AppError::validation("Date out of range"))?;
            if first > to_d {
                break;
            }
            let (ny, nm) = if m == 12 { (y + 1, 1) } else { (y, m + 1) };
            let last = NaiveDate::from_ymd_opt(ny, nm, 1)
                .and_then(|n| n.pred_opt())
                .ok_or_else(|| AppError::validation("Date out of range"))?;
            if last >= from_d && last <= to_d && !posted_months.contains(&(y, m as i32)) {
                let p = loan_interest::project(conn, &settings.account_id, y, m as i32)?;
                // A zero-interest month generates no transaction.
                if p.interest_amount_minor == 0 {
                    (y, m) = (ny, nm);
                    continue;
                }
                out.push(ScheduledRow {
                    kind: "loan_interest",
                    status: "projected",
                    date: last.format("%Y-%m-%d").to_string(),
                    account_id: settings.account_id.clone(),
                    payee: settings.payee.clone(),
                    // Interest increases what is owed on the loan.
                    amount_minor: -p.interest_amount_minor,
                    transfer_account_id: None,
                    category_id: None,
                    transaction_id: None,
                    rule_id: None,
                    schedule: None,
                    end_date: None,
                });
            }
            (y, m) = (ny, nm);
        }
    }

    out.sort_by(|a, b| a.date.cmp(&b.date).then_with(|| a.account_id.cmp(&b.account_id)));
    Ok(out)
}
