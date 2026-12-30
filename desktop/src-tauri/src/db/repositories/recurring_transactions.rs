use rusqlite::{params, Connection};

use crate::errors::AppError;
use crate::types::dto::RecurringRuleDto;

const RECURRING_RULE_SELECT: &str = "SELECT
    r.id,
    r.ledger_id,
    r.rule_kind,
    r.source_account_id,
    r.destination_account_id,
    r.category_id,
    r.payee,
    r.memo,
    r.amount_minor,
    r.start_date,
    r.next_date,
    r.interval_count,
    r.interval_unit,
    r.anchor_day,
    r.anchor_is_month_end,
    r.stopped_at,
    r.revision,
    source.name AS source_account_name,
    destination.name AS destination_account_name,
    CASE
      WHEN category.name IS NOT NULL THEN category.name
      WHEN r.category_id IS NULL THEN NULL
      ELSE 'Unknown category'
    END AS category_display,
    CASE WHEN source.closed_at IS NULL THEN 0 ELSE 1 END AS source_account_is_closed,
    CASE
      WHEN destination.id IS NULL THEN NULL
      WHEN destination.closed_at IS NULL THEN 0
      ELSE 1
    END AS destination_account_is_closed,
    r.created_at,
    r.updated_at,
    r.end_date
  FROM recurring_transactions r
  JOIN accounts source ON source.id = r.source_account_id
  LEFT JOIN accounts destination ON destination.id = r.destination_account_id
  LEFT JOIN categories category ON category.id = r.category_id";

pub fn insert(conn: &Connection, rule: &RecurringRuleDto) -> Result<(), AppError> {
    conn.execute(
        "INSERT INTO recurring_transactions (
            id, ledger_id, rule_kind, source_account_id, destination_account_id,
            category_id, payee, memo, amount_minor, start_date, next_date,
            interval_count, interval_unit, anchor_day, anchor_is_month_end,
            stopped_at, revision, created_at, updated_at, end_date
         ) VALUES (
            ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13,
            ?14, ?15, ?16, ?17, ?18, ?19, ?20
         )",
        params![
            rule.id,
            rule.ledger_id,
            rule.rule_kind,
            rule.source_account_id,
            rule.destination_account_id,
            rule.category_id,
            rule.payee,
            rule.memo,
            rule.amount_minor,
            rule.start_date,
            rule.next_date,
            rule.interval_count,
            rule.interval_unit,
            rule.anchor_day,
            rule.anchor_is_month_end as i32,
            rule.stopped_at,
            rule.revision,
            rule.created_at,
            rule.updated_at,
            rule.end_date,
        ],
    )?;
    Ok(())
}

pub fn get(conn: &Connection, id: &str) -> Result<RecurringRuleDto, AppError> {
    conn.prepare(&format!("{RECURRING_RULE_SELECT} WHERE r.id = ?1"))?
        .query_row(params![id], map_row)
        .map_err(|error| match error {
            rusqlite::Error::QueryReturnedNoRows => {
                AppError::not_found(format!("Recurring transaction not found: {id}"))
            }
            other => AppError::from(other),
        })
}

pub fn list_active(conn: &Connection, ledger_id: &str) -> Result<Vec<RecurringRuleDto>, AppError> {
    let mut stmt = conn.prepare(&format!(
        "{RECURRING_RULE_SELECT}
         WHERE r.ledger_id = ?1 AND r.stopped_at IS NULL
         ORDER BY r.next_date ASC, r.id ASC"
    ))?;
    let rows = stmt
        .query_map(params![ledger_id], map_row)?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

pub fn list_due(
    conn: &Connection,
    ledger_id: &str,
    through_date: &str,
) -> Result<Vec<RecurringRuleDto>, AppError> {
    let mut stmt = conn.prepare(&format!(
        "{RECURRING_RULE_SELECT}
         WHERE r.ledger_id = ?1
           AND r.stopped_at IS NULL
           AND r.next_date <= ?2
           AND (r.end_date IS NULL OR r.next_date <= r.end_date)
         ORDER BY r.next_date ASC, r.id ASC"
    ))?;
    let rows = stmt
        .query_map(params![ledger_id, through_date], map_row)?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

pub fn update(
    conn: &Connection,
    rule: &RecurringRuleDto,
    expected_revision: i64,
) -> Result<RecurringRuleDto, AppError> {
    let rows = conn.execute(
        "UPDATE recurring_transactions
         SET source_account_id = ?2,
             destination_account_id = ?3,
             category_id = ?4,
             payee = ?5,
             memo = ?6,
             amount_minor = ?7,
             start_date = ?8,
             next_date = ?9,
             interval_count = ?10,
             interval_unit = ?11,
             anchor_day = ?12,
             anchor_is_month_end = ?13,
             revision = revision + 1,
             updated_at = ?14,
             end_date = ?16
         WHERE id = ?1 AND revision = ?15 AND stopped_at IS NULL",
        params![
            rule.id,
            rule.source_account_id,
            rule.destination_account_id,
            rule.category_id,
            rule.payee,
            rule.memo,
            rule.amount_minor,
            rule.start_date,
            rule.next_date,
            rule.interval_count,
            rule.interval_unit,
            rule.anchor_day,
            rule.anchor_is_month_end as i32,
            rule.updated_at,
            expected_revision,
            rule.end_date,
        ],
    )?;
    if rows == 0 {
        return Err(AppError::conflict(
            "Recurring transaction changed since it was opened",
        ));
    }
    get(conn, &rule.id)
}

pub fn advance_next_date(
    conn: &Connection,
    id: &str,
    expected_next_date: &str,
    next_date: &str,
    updated_at: &str,
) -> Result<(), AppError> {
    let rows = conn.execute(
        "UPDATE recurring_transactions
         SET next_date = ?3, revision = revision + 1, updated_at = ?4
         WHERE id = ?1 AND next_date = ?2 AND stopped_at IS NULL",
        params![id, expected_next_date, next_date, updated_at],
    )?;
    if rows == 0 {
        return Err(AppError::conflict(
            "Recurring transaction next date changed during materialization",
        ));
    }
    Ok(())
}

pub fn set_end_date(
    conn: &Connection,
    id: &str,
    expected_revision: i64,
    end_date: Option<&str>,
    updated_at: &str,
) -> Result<RecurringRuleDto, AppError> {
    let rows = conn.execute(
        "UPDATE recurring_transactions
         SET end_date = ?3, revision = revision + 1, updated_at = ?4
         WHERE id = ?1 AND revision = ?2 AND stopped_at IS NULL",
        params![id, expected_revision, end_date, updated_at],
    )?;
    if rows == 0 {
        return Err(AppError::conflict(
            "Recurring transaction changed since it was opened",
        ));
    }
    get(conn, id)
}

pub fn stop(
    conn: &Connection,
    id: &str,
    expected_revision: i64,
    stopped_at: &str,
) -> Result<RecurringRuleDto, AppError> {
    let rows = conn.execute(
        "UPDATE recurring_transactions
         SET stopped_at = ?3, revision = revision + 1, updated_at = ?3
         WHERE id = ?1 AND revision = ?2 AND stopped_at IS NULL",
        params![id, expected_revision, stopped_at],
    )?;
    if rows == 0 {
        return Err(AppError::conflict(
            "Recurring transaction changed since it was opened",
        ));
    }
    get(conn, id)
}

pub fn count_for_category(conn: &Connection, category_id: &str) -> Result<i64, AppError> {
    let count = conn
        .prepare("SELECT COUNT(*) FROM recurring_transactions WHERE category_id = ?1")?
        .query_row(params![category_id], |row| row.get(0))?;
    Ok(count)
}

pub(crate) fn count_for_account(conn: &Connection, account_id: &str) -> Result<i64, AppError> {
    let count = conn
        .prepare(
            "SELECT COUNT(*)
             FROM recurring_transactions
             WHERE source_account_id = ?1 OR destination_account_id = ?1",
        )?
        .query_row(params![account_id], |row| row.get(0))?;
    Ok(count)
}

pub(crate) fn delete_for_account(conn: &Connection, account_id: &str) -> Result<usize, AppError> {
    Ok(conn.execute(
        "DELETE FROM recurring_transactions
         WHERE source_account_id = ?1 OR destination_account_id = ?1",
        params![account_id],
    )?)
}

pub fn reassign_category(
    conn: &Connection,
    from_category_id: &str,
    to_category_id: &str,
    updated_at: &str,
) -> Result<usize, AppError> {
    Ok(conn.execute(
        "UPDATE recurring_transactions
         SET category_id = ?2, revision = revision + 1, updated_at = ?3
         WHERE category_id = ?1",
        params![from_category_id, to_category_id, updated_at],
    )?)
}

fn map_row(row: &rusqlite::Row) -> rusqlite::Result<RecurringRuleDto> {
    Ok(RecurringRuleDto {
        id: row.get(0)?,
        ledger_id: row.get(1)?,
        rule_kind: row.get(2)?,
        source_account_id: row.get(3)?,
        destination_account_id: row.get(4)?,
        category_id: row.get(5)?,
        payee: row.get(6)?,
        memo: row.get(7)?,
        amount_minor: row.get(8)?,
        start_date: row.get(9)?,
        next_date: row.get(10)?,
        interval_count: row.get(11)?,
        interval_unit: row.get(12)?,
        anchor_day: row.get(13)?,
        anchor_is_month_end: row.get::<_, i32>(14)? != 0,
        stopped_at: row.get(15)?,
        revision: row.get(16)?,
        source_account_name: row.get(17)?,
        destination_account_name: row.get(18)?,
        category_display: row.get(19)?,
        source_account_is_closed: Some(row.get::<_, i32>(20)? != 0),
        destination_account_is_closed: row.get::<_, Option<i32>>(21)?.map(|value| value != 0),
        created_at: row.get(22)?,
        updated_at: row.get(23)?,
        end_date: row.get(24)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::connection::open_test_connection;

    fn setup() -> (Connection, RecurringRuleDto) {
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
        let rule = RecurringRuleDto {
            id: "rule-1".to_string(),
            ledger_id: "ledger-1".to_string(),
            rule_kind: "regular".to_string(),
            source_account_id: "account-1".to_string(),
            destination_account_id: None,
            category_id: None,
            payee: "Rent".to_string(),
            memo: None,
            amount_minor: -100_00,
            start_date: "2026-06-10".to_string(),
            next_date: "2026-06-10".to_string(),
            interval_count: 1,
            interval_unit: "month".to_string(),
            anchor_day: 10,
            anchor_is_month_end: false,
            end_date: None,
            stopped_at: None,
            revision: 1,
            source_account_name: None,
            destination_account_name: None,
            category_display: None,
            source_account_is_closed: None,
            destination_account_is_closed: None,
            created_at: "now".to_string(),
            updated_at: "now".to_string(),
        };
        (conn, rule)
    }

    #[test]
    fn update_and_stop_use_optimistic_revision() {
        let (conn, mut rule) = setup();
        insert(&conn, &rule).unwrap();
        assert_eq!(list_active(&conn, "ledger-1").unwrap().len(), 1);

        rule.payee = "Updated Rent".to_string();
        let updated = update(&conn, &rule, 1).unwrap();
        assert_eq!(updated.revision, 2);
        assert_eq!(updated.payee, "Updated Rent");
        assert!(update(&conn, &rule, 1).is_err());

        let stopped = stop(&conn, &rule.id, 2, "later").unwrap();
        assert_eq!(stopped.stopped_at.as_deref(), Some("later"));
        assert!(list_active(&conn, "ledger-1").unwrap().is_empty());
    }

    #[test]
    fn due_rules_are_ordered_by_date_then_id() {
        let (conn, mut rule) = setup();
        rule.id = "rule-b".to_string();
        insert(&conn, &rule).unwrap();
        rule.id = "rule-a".to_string();
        insert(&conn, &rule).unwrap();

        let due = list_due(&conn, "ledger-1", "2026-06-10").unwrap();
        assert_eq!(
            due.iter().map(|item| item.id.as_str()).collect::<Vec<_>>(),
            vec!["rule-a", "rule-b"]
        );
    }
}
