use rusqlite::{params, Connection};

use crate::domain::money;
use crate::errors::AppError;
use crate::types::dto::{LedgerDto, LedgerStatsDto};

fn hydrate_currency_metadata(mut ledger: LedgerDto) -> Result<LedgerDto, AppError> {
    let currency = money::currency_catalog_entry(&ledger.currency)?;
    ledger.currency = currency.code;
    ledger.currency_name = currency.name;
    ledger.currency_symbol = currency.symbol;
    ledger.currency_minor_unit = currency.minor_unit;
    Ok(ledger)
}

pub fn list(conn: &Connection) -> Result<Vec<LedgerDto>, AppError> {
    let mut stmt = conn.prepare(
        "SELECT id, name, description, currency, demo, date_format, number_format, setup_status, created_at, updated_at
         FROM ledgers ORDER BY created_at ASC",
    )?;
    let rows = stmt
        .query_map([], |row| {
            Ok(LedgerDto {
                id: row.get(0)?,
                name: row.get(1)?,
                description: row.get(2)?,
                currency: row.get(3)?,
                currency_name: String::new(),
                currency_symbol: String::new(),
                currency_minor_unit: 2,
                demo: row.get::<_, i64>(4)? != 0,
                date_format: row.get(5)?,
                number_format: row.get(6)?,
                setup_status: row.get(7)?,
                created_at: row.get(8)?,
                updated_at: row.get(9)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?
        .into_iter()
        .map(hydrate_currency_metadata)
        .collect::<Result<Vec<_>, _>>()?;

    Ok(rows)
}

pub fn get(conn: &Connection, id: &str) -> Result<LedgerDto, AppError> {
    let ledger = conn.prepare(
        "SELECT id, name, description, currency, demo, date_format, number_format, setup_status, created_at, updated_at
         FROM ledgers WHERE id = ?1",
    )?
    .query_row(params![id], |row| {
        Ok(LedgerDto {
            id: row.get(0)?,
            name: row.get(1)?,
            description: row.get(2)?,
            currency: row.get(3)?,
            currency_name: String::new(),
            currency_symbol: String::new(),
            currency_minor_unit: 2,
            demo: row.get::<_, i64>(4)? != 0,
            date_format: row.get(5)?,
            number_format: row.get(6)?,
            setup_status: row.get(7)?,
            created_at: row.get(8)?,
            updated_at: row.get(9)?,
        })
    })
    .map_err(|e| match e {
        rusqlite::Error::QueryReturnedNoRows => {
            AppError::not_found(format!("Ledger not found: {id}"))
        }
        other => AppError::from(other),
    })?;

    hydrate_currency_metadata(ledger)
}

pub fn insert(conn: &Connection, ledger: &LedgerDto) -> Result<(), AppError> {
    conn.execute(
        "INSERT INTO ledgers (id, name, description, currency, demo, date_format, number_format, setup_status, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
        params![
            ledger.id,
            ledger.name,
            ledger.description,
            ledger.currency,
            ledger.demo as i64,
            ledger.date_format,
            ledger.number_format,
            ledger.setup_status,
            ledger.created_at,
            ledger.updated_at,
        ],
    )?;
    Ok(())
}

pub fn update(conn: &Connection, ledger: &LedgerDto) -> Result<(), AppError> {
    let rows = conn.execute(
        "UPDATE ledgers SET name = ?2, description = ?3, currency = ?4, demo = ?5,
         date_format = ?6, number_format = ?7, updated_at = ?8 WHERE id = ?1",
        params![
            ledger.id,
            ledger.name,
            ledger.description,
            ledger.currency,
            ledger.demo as i64,
            ledger.date_format,
            ledger.number_format,
            ledger.updated_at,
        ],
    )?;
    if rows == 0 {
        return Err(AppError::not_found(format!(
            "Ledger not found: {}",
            ledger.id
        )));
    }
    Ok(())
}

pub fn delete(conn: &Connection, id: &str) -> Result<(), AppError> {
    let rows = conn.execute("DELETE FROM ledgers WHERE id = ?1", params![id])?;
    if rows == 0 {
        return Err(AppError::not_found(format!("Ledger not found: {id}")));
    }
    Ok(())
}

pub fn stats_list(conn: &Connection) -> Result<Vec<LedgerStatsDto>, AppError> {
    let mut stmt = conn.prepare(
        "SELECT
            l.id,
            COALESCE(a.account_count, 0),
            COALESCE(t.transaction_count, 0),
            COALESCE(c.category_count, 0),
            t.last_transaction_date
         FROM ledgers l
         LEFT JOIN (
            SELECT ledger_id, COUNT(*) AS account_count
            FROM accounts
            GROUP BY ledger_id
         ) a ON a.ledger_id = l.id
         LEFT JOIN (
            SELECT ledger_id, COUNT(*) AS transaction_count, MAX(date) AS last_transaction_date
            FROM transactions
            GROUP BY ledger_id
         ) t ON t.ledger_id = l.id
         LEFT JOIN (
            SELECT ledger_id, COUNT(*) AS category_count
            FROM categories
            WHERE is_system_category = 0
            GROUP BY ledger_id
         ) c ON c.ledger_id = l.id
         ORDER BY l.created_at ASC",
    )?;

    let rows = stmt
        .query_map([], |row| {
            Ok(LedgerStatsDto {
                ledger_id: row.get(0)?,
                account_count: row.get(1)?,
                transaction_count: row.get(2)?,
                category_count: row.get(3)?,
                last_transaction_date: row.get(4)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;

    Ok(rows)
}
