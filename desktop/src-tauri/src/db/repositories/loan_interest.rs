use rusqlite::{params, Connection};

use crate::errors::AppError;
use crate::types::dto::{LoanInterestPostingDto, LoanInterestRateDto, LoanInterestSettingsDto};

pub fn get_settings(
    conn: &Connection,
    account_id: &str,
) -> Result<LoanInterestSettingsDto, AppError> {
    conn.query_row(
        "SELECT account_id, ledger_id, method, accrual_start_date, payee, enabled,
                created_at, updated_at
         FROM loan_interest_settings
         WHERE account_id = ?1",
        params![account_id],
        map_settings,
    )
    .map_err(|error| match error {
        rusqlite::Error::QueryReturnedNoRows => {
            AppError::not_found(format!("Loan interest settings not found: {account_id}"))
        }
        other => AppError::from(other),
    })
}

pub fn list_settings(
    conn: &Connection,
    ledger_id: &str,
) -> Result<Vec<LoanInterestSettingsDto>, AppError> {
    let mut stmt = conn.prepare(
        "SELECT account_id, ledger_id, method, accrual_start_date, payee, enabled,
                created_at, updated_at
         FROM loan_interest_settings
         WHERE ledger_id = ?1
         ORDER BY account_id",
    )?;
    let rows = stmt
        .query_map(params![ledger_id], map_settings)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(AppError::from);
    rows
}

pub fn insert_settings(
    conn: &Connection,
    settings: &LoanInterestSettingsDto,
) -> Result<(), AppError> {
    conn.execute(
        "INSERT INTO loan_interest_settings
         (account_id, ledger_id, method, accrual_start_date, payee, enabled, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![
            settings.account_id,
            settings.ledger_id,
            settings.method,
            settings.accrual_start_date,
            settings.payee,
            settings.enabled as i64,
            settings.created_at,
            settings.updated_at,
        ],
    )?;
    Ok(())
}

pub fn update_settings(
    conn: &Connection,
    settings: &LoanInterestSettingsDto,
) -> Result<(), AppError> {
    let rows = conn.execute(
        "UPDATE loan_interest_settings
         SET ledger_id = ?2,
             method = ?3,
             accrual_start_date = ?4,
             payee = ?5,
             enabled = ?6,
             updated_at = ?7
         WHERE account_id = ?1",
        params![
            settings.account_id,
            settings.ledger_id,
            settings.method,
            settings.accrual_start_date,
            settings.payee,
            settings.enabled as i64,
            settings.updated_at,
        ],
    )?;
    if rows == 0 {
        return Err(AppError::not_found(format!(
            "Loan interest settings not found: {}",
            settings.account_id
        )));
    }
    Ok(())
}

pub fn delete_settings(conn: &Connection, account_id: &str) -> Result<(), AppError> {
    let rows = conn.execute(
        "DELETE FROM loan_interest_settings WHERE account_id = ?1",
        params![account_id],
    )?;
    if rows == 0 {
        return Err(AppError::not_found(format!(
            "Loan interest settings not found: {account_id}"
        )));
    }
    Ok(())
}

pub fn list_rates(
    conn: &Connection,
    account_id: &str,
) -> Result<Vec<LoanInterestRateDto>, AppError> {
    let mut stmt = conn.prepare(
        "SELECT account_id, effective_date, annual_rate_micropct, created_at, updated_at
         FROM loan_interest_rates
         WHERE account_id = ?1
         ORDER BY effective_date ASC",
    )?;
    let rows = stmt
        .query_map(params![account_id], map_rate)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(AppError::from);
    rows
}

pub fn insert_rate(conn: &Connection, rate: &LoanInterestRateDto) -> Result<(), AppError> {
    conn.execute(
        "INSERT INTO loan_interest_rates
         (account_id, effective_date, annual_rate_micropct, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5)",
        params![
            rate.account_id,
            rate.effective_date,
            rate.annual_rate_micropct,
            rate.created_at,
            rate.updated_at,
        ],
    )?;
    Ok(())
}

pub fn delete_rate(
    conn: &Connection,
    account_id: &str,
    effective_date: &str,
) -> Result<(), AppError> {
    let rows = conn.execute(
        "DELETE FROM loan_interest_rates
         WHERE account_id = ?1 AND effective_date = ?2",
        params![account_id, effective_date],
    )?;
    if rows == 0 {
        return Err(AppError::not_found(format!(
            "Loan interest rate not found: {account_id} {effective_date}"
        )));
    }
    Ok(())
}

pub fn get_posting(conn: &Connection, id: &str) -> Result<LoanInterestPostingDto, AppError> {
    conn.query_row(&posting_select("p.id = ?1"), params![id], map_posting)
        .map_err(|error| match error {
            rusqlite::Error::QueryReturnedNoRows => {
                AppError::not_found(format!("Loan interest posting not found: {id}"))
            }
            other => AppError::from(other),
        })
}

pub fn get_posting_for_period(
    conn: &Connection,
    account_id: &str,
    year: i32,
    month: i32,
) -> Result<Option<LoanInterestPostingDto>, AppError> {
    conn.query_row(
        &posting_select("p.account_id = ?1 AND p.year = ?2 AND p.month = ?3"),
        params![account_id, year, month],
        map_posting,
    )
    .map(Some)
    .or_else(|error| match error {
        rusqlite::Error::QueryReturnedNoRows => Ok(None),
        other => Err(AppError::from(other)),
    })
}

pub fn list_postings(
    conn: &Connection,
    account_id: &str,
) -> Result<Vec<LoanInterestPostingDto>, AppError> {
    let mut stmt = conn.prepare(&posting_select("p.account_id = ?1"))?;
    let rows = stmt
        .query_map(params![account_id], map_posting)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(AppError::from);
    rows
}

pub fn upsert_posting(conn: &Connection, posting: &LoanInterestPostingDto) -> Result<(), AppError> {
    conn.execute(
        "INSERT INTO loan_interest_postings
         (id, account_id, ledger_id, year, month, period_start, period_end,
          opening_balance_minor, interest_amount_minor, calculation_json,
          calculation_version, transaction_id, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)
         ON CONFLICT(account_id, year, month) DO UPDATE SET
           ledger_id = excluded.ledger_id,
           period_start = excluded.period_start,
           period_end = excluded.period_end,
           opening_balance_minor = excluded.opening_balance_minor,
           interest_amount_minor = excluded.interest_amount_minor,
           calculation_json = excluded.calculation_json,
           calculation_version = excluded.calculation_version,
           transaction_id = excluded.transaction_id,
           updated_at = excluded.updated_at",
        params![
            posting.id,
            posting.account_id,
            posting.ledger_id,
            posting.year,
            posting.month,
            posting.period_start,
            posting.period_end,
            posting.opening_balance_minor,
            posting.interest_amount_minor,
            posting.calculation_json,
            posting.calculation_version,
            posting.transaction_id,
            posting.created_at,
            posting.updated_at,
        ],
    )?;
    Ok(())
}

pub fn delete_posting(conn: &Connection, id: &str) -> Result<(), AppError> {
    let rows = conn.execute(
        "DELETE FROM loan_interest_postings WHERE id = ?1",
        params![id],
    )?;
    if rows == 0 {
        return Err(AppError::not_found(format!(
            "Loan interest posting not found: {id}"
        )));
    }
    Ok(())
}

fn posting_select(predicate: &str) -> String {
    format!(
        "SELECT p.id, p.account_id, p.ledger_id, p.year, p.month,
                p.period_start, p.period_end, p.opening_balance_minor,
                p.interest_amount_minor, p.calculation_json, p.calculation_version,
                p.transaction_id, p.created_at, p.updated_at
         FROM loan_interest_postings p
         WHERE {predicate}
         ORDER BY p.year ASC, p.month ASC, p.id ASC"
    )
}

fn map_settings(row: &rusqlite::Row) -> rusqlite::Result<LoanInterestSettingsDto> {
    Ok(LoanInterestSettingsDto {
        account_id: row.get(0)?,
        ledger_id: row.get(1)?,
        method: row.get(2)?,
        accrual_start_date: row.get(3)?,
        payee: row.get(4)?,
        enabled: row.get::<_, i64>(5)? != 0,
        created_at: row.get(6)?,
        updated_at: row.get(7)?,
    })
}

fn map_rate(row: &rusqlite::Row) -> rusqlite::Result<LoanInterestRateDto> {
    Ok(LoanInterestRateDto {
        account_id: row.get(0)?,
        effective_date: row.get(1)?,
        annual_rate_micropct: row.get(2)?,
        created_at: row.get(3)?,
        updated_at: row.get(4)?,
    })
}

fn map_posting(row: &rusqlite::Row) -> rusqlite::Result<LoanInterestPostingDto> {
    Ok(LoanInterestPostingDto {
        id: row.get(0)?,
        account_id: row.get(1)?,
        ledger_id: row.get(2)?,
        year: row.get(3)?,
        month: row.get(4)?,
        period_start: row.get(5)?,
        period_end: row.get(6)?,
        opening_balance_minor: row.get(7)?,
        interest_amount_minor: row.get(8)?,
        calculation_json: row.get(9)?,
        calculation_version: row.get(10)?,
        transaction_id: row.get(11)?,
        created_at: row.get(12)?,
        updated_at: row.get(13)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::connection::open_test_connection;

    fn seed_loan(conn: &Connection) {
        conn.execute(
            "INSERT INTO ledgers
             (id, name, currency, date_format, number_format, created_at, updated_at)
             VALUES ('ledger-1', 'Test', 'USD', 'MDY', 'comma_dot', 'now', 'now')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO accounts
             (id, ledger_id, name, account_type, created_at, updated_at)
             VALUES ('account-1', 'ledger-1', 'Loan', 'loan', 'now', 'now')",
            [],
        )
        .unwrap();
    }

    fn settings() -> LoanInterestSettingsDto {
        LoanInterestSettingsDto {
            account_id: "account-1".to_string(),
            ledger_id: "ledger-1".to_string(),
            method: "monthly_opening_actual_365".to_string(),
            accrual_start_date: "2026-01-01".to_string(),
            payee: "Loan interest".to_string(),
            enabled: true,
            created_at: "2026-01-01T00:00:00Z".to_string(),
            updated_at: "2026-01-01T00:00:00Z".to_string(),
        }
    }

    #[test]
    fn settings_rates_postings_round_trip() {
        let conn = open_test_connection();
        seed_loan(&conn);
        insert_settings(&conn, &settings()).unwrap();
        assert_eq!(get_settings(&conn, "account-1").unwrap(), settings());

        let rate = LoanInterestRateDto {
            account_id: "account-1".to_string(),
            effective_date: "2026-01-01".to_string(),
            annual_rate_micropct: 4_850_000,
            created_at: "now".to_string(),
            updated_at: "now".to_string(),
        };
        insert_rate(&conn, &rate).unwrap();
        assert_eq!(list_rates(&conn, "account-1").unwrap(), vec![rate]);

        let posting = LoanInterestPostingDto {
            id: "posting-1".to_string(),
            account_id: "account-1".to_string(),
            ledger_id: "ledger-1".to_string(),
            year: 2026,
            month: 1,
            period_start: "2026-01-01".to_string(),
            period_end: "2026-01-31".to_string(),
            opening_balance_minor: -100_000,
            interest_amount_minor: 1_000,
            calculation_json: "{}".to_string(),
            calculation_version: 1,
            transaction_id: None,
            created_at: "now".to_string(),
            updated_at: "now".to_string(),
        };
        upsert_posting(&conn, &posting).unwrap();
        assert_eq!(
            get_posting_for_period(&conn, "account-1", 2026, 1).unwrap(),
            Some(posting)
        );
    }
}
