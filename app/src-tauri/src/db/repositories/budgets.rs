use rusqlite::{params, Connection};

use crate::errors::AppError;
use crate::types::dto::BudgetDto;

pub fn get_or_default(
    conn: &Connection,
    ledger_id: &str,
    category_id: &str,
    year: i32,
    month: i32,
) -> Result<BudgetDto, AppError> {
    let result = conn
        .prepare(
            "SELECT id, ledger_id, category_id, year, month, budgeted_minor, activity_minor, available_minor, created_at, updated_at
             FROM budgets WHERE ledger_id = ?1 AND category_id = ?2 AND year = ?3 AND month = ?4",
        )?
        .query_row(params![ledger_id, category_id, year, month], |row| {
            Ok(BudgetDto {
                id: row.get(0)?,
                ledger_id: row.get(1)?,
                category_id: row.get(2)?,
                year: row.get(3)?,
                month: row.get(4)?,
                budgeted_minor: row.get(5)?,
                activity_minor: row.get(6)?,
                available_minor: row.get(7)?,
                created_at: row.get(8)?,
                updated_at: row.get(9)?,
            })
        });

    match result {
        Ok(budget) => Ok(budget),
        Err(rusqlite::Error::QueryReturnedNoRows) => {
            let now = crate::domain::timestamps::now_iso();
            Ok(BudgetDto {
                id: crate::types::ids::new_id(),
                ledger_id: ledger_id.to_string(),
                category_id: category_id.to_string(),
                year,
                month,
                budgeted_minor: 0,
                activity_minor: 0,
                available_minor: 0,
                created_at: now.clone(),
                updated_at: now,
            })
        }
        Err(e) => Err(AppError::from(e)),
    }
}

pub fn upsert(conn: &Connection, budget: &BudgetDto) -> Result<(), AppError> {
    conn.execute(
        "INSERT INTO budgets (id, ledger_id, category_id, year, month, budgeted_minor, activity_minor, available_minor, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
         ON CONFLICT(ledger_id, category_id, year, month)
         DO UPDATE SET budgeted_minor = ?6, activity_minor = ?7, available_minor = ?8, updated_at = ?10",
        params![
            budget.id,
            budget.ledger_id,
            budget.category_id,
            budget.year,
            budget.month,
            budget.budgeted_minor,
            budget.activity_minor,
            budget.available_minor,
            budget.created_at,
            budget.updated_at,
        ],
    )?;
    Ok(())
}

pub fn list_for_month(
    conn: &Connection,
    ledger_id: &str,
    year: i32,
    month: i32,
) -> Result<Vec<BudgetDto>, AppError> {
    let mut stmt = conn.prepare(
        "SELECT id, ledger_id, category_id, year, month, budgeted_minor, activity_minor, available_minor, created_at, updated_at
         FROM budgets WHERE ledger_id = ?1 AND year = ?2 AND month = ?3",
    )?;
    let rows = stmt
        .query_map(params![ledger_id, year, month], |row| {
            Ok(BudgetDto {
                id: row.get(0)?,
                ledger_id: row.get(1)?,
                category_id: row.get(2)?,
                year: row.get(3)?,
                month: row.get(4)?,
                budgeted_minor: row.get(5)?,
                activity_minor: row.get(6)?,
                available_minor: row.get(7)?,
                created_at: row.get(8)?,
                updated_at: row.get(9)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

pub fn list_for_category_from_month(
    conn: &Connection,
    ledger_id: &str,
    category_id: &str,
    from_year: i32,
    from_month: i32,
) -> Result<Vec<BudgetDto>, AppError> {
    let mut stmt = conn.prepare(
        "SELECT id, ledger_id, category_id, year, month, budgeted_minor, activity_minor, available_minor, created_at, updated_at
         FROM budgets
         WHERE ledger_id = ?1 AND category_id = ?2 AND (year > ?3 OR (year = ?3 AND month >= ?4))
         ORDER BY year ASC, month ASC",
    )?;
    let rows = stmt
        .query_map(
            params![ledger_id, category_id, from_year, from_month],
            |row| {
                Ok(BudgetDto {
                    id: row.get(0)?,
                    ledger_id: row.get(1)?,
                    category_id: row.get(2)?,
                    year: row.get(3)?,
                    month: row.get(4)?,
                    budgeted_minor: row.get(5)?,
                    activity_minor: row.get(6)?,
                    available_minor: row.get(7)?,
                    created_at: row.get(8)?,
                    updated_at: row.get(9)?,
                })
            },
        )?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

pub fn list_for_category(
    conn: &Connection,
    ledger_id: &str,
    category_id: &str,
) -> Result<Vec<BudgetDto>, AppError> {
    let mut stmt = conn.prepare(
        "SELECT id, ledger_id, category_id, year, month, budgeted_minor, activity_minor, available_minor, created_at, updated_at
         FROM budgets
         WHERE ledger_id = ?1 AND category_id = ?2
         ORDER BY year ASC, month ASC",
    )?;
    let rows = stmt
        .query_map(params![ledger_id, category_id], |row| {
            Ok(BudgetDto {
                id: row.get(0)?,
                ledger_id: row.get(1)?,
                category_id: row.get(2)?,
                year: row.get(3)?,
                month: row.get(4)?,
                budgeted_minor: row.get(5)?,
                activity_minor: row.get(6)?,
                available_minor: row.get(7)?,
                created_at: row.get(8)?,
                updated_at: row.get(9)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

pub fn count_budget_assignments(
    conn: &Connection,
    ledger_id: &str,
    category_id: &str,
) -> Result<i64, AppError> {
    let count: i64 = conn
        .prepare(
            "SELECT COUNT(*)
             FROM budgets
             WHERE ledger_id = ?1
               AND category_id = ?2
               AND budgeted_minor != 0",
        )?
        .query_row(params![ledger_id, category_id], |row| row.get(0))?;

    Ok(count)
}
