use rusqlite::{params, Connection};

use crate::errors::AppError;
use crate::types::dto::CategoryDto;
use crate::types::system_category::SystemCategory;

const CATEGORY_COLUMNS: &str =
    "id, ledger_id, group_id, name, sort_order, is_hidden, is_system_category, system_key, created_at, updated_at";

fn map_category(row: &rusqlite::Row<'_>) -> rusqlite::Result<CategoryDto> {
    Ok(CategoryDto {
        id: row.get(0)?,
        ledger_id: row.get(1)?,
        group_id: row.get(2)?,
        name: row.get(3)?,
        sort_order: row.get(4)?,
        is_hidden: row.get::<_, i32>(5)? != 0,
        is_system_category: row.get::<_, i32>(6)? != 0,
        system_key: row.get(7)?,
        created_at: row.get(8)?,
        updated_at: row.get(9)?,
    })
}

pub fn list(conn: &Connection, ledger_id: &str) -> Result<Vec<CategoryDto>, AppError> {
    let mut stmt = conn.prepare(&format!(
        "SELECT {CATEGORY_COLUMNS} FROM categories WHERE ledger_id = ?1 ORDER BY sort_order ASC, name ASC"
    ))?;
    let rows = stmt
        .query_map(params![ledger_id], map_category)?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

pub fn list_by_group(conn: &Connection, group_id: &str) -> Result<Vec<CategoryDto>, AppError> {
    let mut stmt = conn.prepare(&format!(
        "SELECT {CATEGORY_COLUMNS} FROM categories WHERE group_id = ?1 ORDER BY sort_order ASC, name ASC"
    ))?;
    let rows = stmt
        .query_map(params![group_id], map_category)?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

pub fn get(conn: &Connection, id: &str) -> Result<CategoryDto, AppError> {
    conn.prepare(&format!(
        "SELECT {CATEGORY_COLUMNS} FROM categories WHERE id = ?1"
    ))?
    .query_row(params![id], map_category)
    .map_err(|e| match e {
        rusqlite::Error::QueryReturnedNoRows => {
            AppError::not_found(format!("Category not found: {id}"))
        }
        other => AppError::from(other),
    })
}

pub fn find_system_category(
    conn: &Connection,
    ledger_id: &str,
    category: SystemCategory,
) -> Result<CategoryDto, AppError> {
    conn.prepare(&format!(
        "SELECT {CATEGORY_COLUMNS} FROM categories WHERE ledger_id = ?1 AND system_key = ?2"
    ))?
    .query_row(params![ledger_id, category.key()], map_category)
    .map_err(|e| match e {
        rusqlite::Error::QueryReturnedNoRows => AppError::not_found(format!(
            "System category '{}' not found for ledger {ledger_id}",
            category.key()
        )),
        other => AppError::from(other),
    })
}

pub fn insert(conn: &Connection, cat: &CategoryDto) -> Result<(), AppError> {
    conn.execute(
        "INSERT INTO categories (id, ledger_id, group_id, name, sort_order, is_hidden, is_system_category, system_key, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
        params![
            cat.id,
            cat.ledger_id,
            cat.group_id,
            cat.name,
            cat.sort_order,
            cat.is_hidden as i32,
            cat.is_system_category as i32,
            cat.system_key,
            cat.created_at,
            cat.updated_at,
        ],
    )?;
    Ok(())
}

pub fn update(conn: &Connection, cat: &CategoryDto) -> Result<(), AppError> {
    let rows = conn.execute(
        "UPDATE categories SET name = ?2, group_id = ?3, sort_order = ?4, is_hidden = ?5, updated_at = ?6 WHERE id = ?1",
        params![cat.id, cat.name, cat.group_id, cat.sort_order, cat.is_hidden as i32, cat.updated_at],
    )?;
    if rows == 0 {
        return Err(AppError::not_found(format!(
            "Category not found: {}",
            cat.id
        )));
    }
    Ok(())
}

pub fn delete(conn: &Connection, id: &str) -> Result<(), AppError> {
    let rows = conn.execute("DELETE FROM categories WHERE id = ?1", params![id])?;
    if rows == 0 {
        return Err(AppError::not_found(format!("Category not found: {id}")));
    }
    Ok(())
}

pub fn is_used_as_transfer_category(
    conn: &Connection,
    category_id: &str,
) -> Result<bool, AppError> {
    let count: i64 = conn
        .prepare("SELECT COUNT(*) FROM accounts WHERE transfer_category_id = ?1")?
        .query_row(params![category_id], |row| row.get(0))?;
    Ok(count > 0)
}

pub fn count_transactions(conn: &Connection, category_id: &str) -> Result<i64, AppError> {
    let count: i64 = conn
        .prepare("SELECT COUNT(*) FROM transactions WHERE category_id = ?1")?
        .query_row(params![category_id], |row| row.get(0))?;
    Ok(count)
}

pub fn reassign_transactions(
    conn: &Connection,
    from_category_id: &str,
    to_category_id: &str,
) -> Result<(), AppError> {
    conn.execute(
        "UPDATE transactions SET category_id = ?2, updated_at = ?3 WHERE category_id = ?1",
        params![
            from_category_id,
            to_category_id,
            crate::domain::timestamps::now_iso()
        ],
    )?;
    Ok(())
}
