use rusqlite::{params, Connection};

use crate::errors::AppError;
use crate::types::dto::RecurringOccurrenceDto;

pub fn insert_if_absent(
    conn: &Connection,
    occurrence: &RecurringOccurrenceDto,
) -> Result<bool, AppError> {
    let rows = conn.execute(
        "INSERT INTO recurring_occurrences (
            id, ledger_id, recurring_transaction_id, scheduled_date, created_at
         ) VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(recurring_transaction_id, scheduled_date) DO NOTHING",
        params![
            occurrence.id,
            occurrence.ledger_id,
            occurrence.recurring_transaction_id,
            occurrence.scheduled_date,
            occurrence.created_at,
        ],
    )?;
    Ok(rows > 0)
}

pub fn get(conn: &Connection, id: &str) -> Result<RecurringOccurrenceDto, AppError> {
    conn.prepare(
        "SELECT id, ledger_id, recurring_transaction_id, scheduled_date, created_at
         FROM recurring_occurrences WHERE id = ?1",
    )?
    .query_row(params![id], map_row)
    .map_err(|error| match error {
        rusqlite::Error::QueryReturnedNoRows => {
            AppError::not_found(format!("Recurring occurrence not found: {id}"))
        }
        other => AppError::from(other),
    })
}

pub fn get_by_rule_and_date(
    conn: &Connection,
    recurring_transaction_id: &str,
    scheduled_date: &str,
) -> Result<Option<RecurringOccurrenceDto>, AppError> {
    let mut stmt = conn.prepare(
        "SELECT id, ledger_id, recurring_transaction_id, scheduled_date, created_at
         FROM recurring_occurrences
         WHERE recurring_transaction_id = ?1 AND scheduled_date = ?2",
    )?;
    let mut rows = stmt.query(params![recurring_transaction_id, scheduled_date])?;
    match rows.next()? {
        Some(row) => Ok(Some(map_row(row)?)),
        None => Ok(None),
    }
}

pub fn latest_scheduled_date(
    conn: &Connection,
    recurring_transaction_id: &str,
) -> Result<Option<String>, AppError> {
    conn.prepare(
        "SELECT MAX(scheduled_date)
         FROM recurring_occurrences
         WHERE recurring_transaction_id = ?1",
    )?
    .query_row(params![recurring_transaction_id], |row| row.get(0))
    .map_err(AppError::from)
}

pub fn linked_transaction_ids(
    conn: &Connection,
    occurrence_id: &str,
) -> Result<Vec<String>, AppError> {
    let mut stmt = conn.prepare(
        "SELECT id FROM transactions
         WHERE recurring_occurrence_id = ?1
         ORDER BY id ASC",
    )?;
    let ids = stmt
        .query_map(params![occurrence_id], |row| row.get(0))?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(ids)
}

fn map_row(row: &rusqlite::Row) -> rusqlite::Result<RecurringOccurrenceDto> {
    Ok(RecurringOccurrenceDto {
        id: row.get(0)?,
        ledger_id: row.get(1)?,
        recurring_transaction_id: row.get(2)?,
        scheduled_date: row.get(3)?,
        created_at: row.get(4)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::connection::open_test_connection;

    #[test]
    fn insert_is_idempotent_for_rule_and_scheduled_date() {
        let conn = open_test_connection();
        conn.execute(
            "INSERT INTO ledgers (
                id, name, currency, date_format, number_format, created_at, updated_at
             ) VALUES ('ledger-1', 'Test', 'USD', 'MDY', 'comma_dot', 'now', 'now')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO accounts (
                id, ledger_id, name, account_type, created_at, updated_at
             ) VALUES ('account-1', 'ledger-1', 'Checking', 'cash', 'now', 'now')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO recurring_transactions (
                id, ledger_id, rule_kind, source_account_id, payee, amount_minor,
                start_date, next_date, interval_count, interval_unit, anchor_day,
                anchor_is_month_end, created_at, updated_at
             ) VALUES (
                'rule-1', 'ledger-1', 'regular', 'account-1', 'Rent', -10000,
                '2026-06-10', '2026-06-10', 1, 'month', 10, 0, 'now', 'now'
             )",
            [],
        )
        .unwrap();
        let occurrence = RecurringOccurrenceDto {
            id: "occurrence-1".to_string(),
            ledger_id: "ledger-1".to_string(),
            recurring_transaction_id: "rule-1".to_string(),
            scheduled_date: "2026-06-10".to_string(),
            created_at: "now".to_string(),
        };

        assert!(insert_if_absent(&conn, &occurrence).unwrap());
        let duplicate = RecurringOccurrenceDto {
            id: "occurrence-2".to_string(),
            ..occurrence.clone()
        };
        assert!(!insert_if_absent(&conn, &duplicate).unwrap());
        assert_eq!(
            get_by_rule_and_date(&conn, "rule-1", "2026-06-10")
                .unwrap()
                .unwrap()
                .id,
            "occurrence-1"
        );
    }
}
