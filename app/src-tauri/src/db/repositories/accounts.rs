use rusqlite::{params, Connection};

use crate::errors::AppError;
use crate::types::dto::AccountDto;

pub fn list(conn: &Connection, ledger_id: &str) -> Result<Vec<AccountDto>, AppError> {
    let mut stmt = conn.prepare(
        "SELECT
            a.id,
            a.ledger_id,
            a.name,
            a.account_type,
            a.closed_at,
            a.transfer_category_id,
            COALESCE(SUM(t.amount_minor), 0) AS current_balance_minor,
            a.created_at,
            a.updated_at
         FROM accounts a
         LEFT JOIN transactions t ON t.account_id = a.id
         WHERE a.ledger_id = ?1
         GROUP BY a.id
         ORDER BY a.created_at ASC",
    )?;
    let rows = stmt
        .query_map(params![ledger_id], |row| {
            Ok(AccountDto {
                id: row.get(0)?,
                ledger_id: row.get(1)?,
                name: row.get(2)?,
                account_type: row.get(3)?,
                closed_at: row.get(4)?,
                transfer_category_id: row.get(5)?,
                current_balance_minor: row.get(6)?,
                created_at: row.get(7)?,
                updated_at: row.get(8)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

pub fn get(conn: &Connection, id: &str) -> Result<AccountDto, AppError> {
    conn.prepare(
        "SELECT
            a.id,
            a.ledger_id,
            a.name,
            a.account_type,
            a.closed_at,
            a.transfer_category_id,
            COALESCE(SUM(t.amount_minor), 0) AS current_balance_minor,
            a.created_at,
            a.updated_at
         FROM accounts a
         LEFT JOIN transactions t ON t.account_id = a.id
         WHERE a.id = ?1
         GROUP BY a.id",
    )?
    .query_row(params![id], |row| {
        Ok(AccountDto {
            id: row.get(0)?,
            ledger_id: row.get(1)?,
            name: row.get(2)?,
            account_type: row.get(3)?,
            closed_at: row.get(4)?,
            transfer_category_id: row.get(5)?,
            current_balance_minor: row.get(6)?,
            created_at: row.get(7)?,
            updated_at: row.get(8)?,
        })
    })
    .map_err(|e| match e {
        rusqlite::Error::QueryReturnedNoRows => {
            AppError::not_found(format!("Account not found: {id}"))
        }
        other => AppError::from(other),
    })
}

pub fn insert(conn: &Connection, account: &AccountDto) -> Result<(), AppError> {
    conn.execute(
        "INSERT INTO accounts (id, ledger_id, name, account_type, closed_at, transfer_category_id, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![
            account.id,
            account.ledger_id,
            account.name,
            account.account_type,
            account.closed_at,
            account.transfer_category_id,
            account.created_at,
            account.updated_at,
        ],
    )?;
    Ok(())
}

pub fn update(conn: &Connection, account: &AccountDto) -> Result<(), AppError> {
    let rows = conn.execute(
        "UPDATE accounts SET name = ?2, closed_at = ?3, updated_at = ?4 WHERE id = ?1",
        params![
            account.id,
            account.name,
            account.closed_at,
            account.updated_at
        ],
    )?;
    if rows == 0 {
        return Err(AppError::not_found(format!(
            "Account not found: {}",
            account.id
        )));
    }
    Ok(())
}

pub(crate) fn delete(conn: &Connection, id: &str) -> Result<(), AppError> {
    let rows = conn.execute("DELETE FROM accounts WHERE id = ?1", params![id])?;
    if rows == 0 {
        return Err(AppError::not_found(format!("Account not found: {id}")));
    }
    Ok(())
}
