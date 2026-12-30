use rusqlite::{params, Connection};

use crate::errors::AppError;
use crate::types::dto::{CategoryDto, CategoryGroupDto};

pub fn list(conn: &Connection, ledger_id: &str) -> Result<Vec<CategoryGroupDto>, AppError> {
    let mut stmt = conn.prepare(
        "SELECT id, ledger_id, name, sort_order, is_hidden, is_system_category_group, created_at, updated_at
         FROM category_groups WHERE ledger_id = ?1 ORDER BY sort_order ASC, name ASC",
    )?;
    let rows = stmt
        .query_map(params![ledger_id], |row| {
            Ok(CategoryGroupDto {
                id: row.get(0)?,
                ledger_id: row.get(1)?,
                name: row.get(2)?,
                sort_order: row.get(3)?,
                is_hidden: row.get::<_, i32>(4)? != 0,
                is_system_category_group: row.get::<_, i32>(5)? != 0,
                categories: None,
                created_at: row.get(6)?,
                updated_at: row.get(7)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

pub fn get(conn: &Connection, id: &str) -> Result<CategoryGroupDto, AppError> {
    conn.prepare(
        "SELECT id, ledger_id, name, sort_order, is_hidden, is_system_category_group, created_at, updated_at
         FROM category_groups WHERE id = ?1",
    )?
    .query_row(params![id], |row| {
        Ok(CategoryGroupDto {
            id: row.get(0)?,
            ledger_id: row.get(1)?,
            name: row.get(2)?,
            sort_order: row.get(3)?,
            is_hidden: row.get::<_, i32>(4)? != 0,
            is_system_category_group: row.get::<_, i32>(5)? != 0,
            categories: None,
            created_at: row.get(6)?,
            updated_at: row.get(7)?,
        })
    })
    .map_err(|e| match e {
        rusqlite::Error::QueryReturnedNoRows => {
            AppError::not_found(format!("Category group not found: {id}"))
        }
        other => AppError::from(other),
    })
}

pub fn insert(conn: &Connection, group: &CategoryGroupDto) -> Result<(), AppError> {
    conn.execute(
        "INSERT INTO category_groups (id, ledger_id, name, sort_order, is_hidden, is_system_category_group, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![
            group.id,
            group.ledger_id,
            group.name,
            group.sort_order,
            group.is_hidden as i32,
            group.is_system_category_group as i32,
            group.created_at,
            group.updated_at,
        ],
    )?;
    Ok(())
}

pub fn list_with_categories(
    conn: &Connection,
    ledger_id: &str,
) -> Result<Vec<CategoryGroupDto>, AppError> {
    let mut stmt = conn.prepare(
        "SELECT
            cg.id,
            cg.ledger_id,
            cg.name,
            cg.sort_order,
            cg.is_hidden,
            cg.is_system_category_group,
            cg.created_at,
            cg.updated_at,
            c.id,
            c.ledger_id,
            c.group_id,
            c.name,
            c.sort_order,
            c.is_hidden,
            c.is_system_category,
            c.created_at,
            c.updated_at,
            c.system_key
         FROM category_groups cg
         LEFT JOIN categories c ON c.group_id = cg.id
         WHERE cg.ledger_id = ?1
         ORDER BY cg.sort_order ASC, cg.name ASC, c.sort_order ASC, c.name ASC",
    )?;

    let mut rows = stmt.query(params![ledger_id])?;
    let mut groups: Vec<CategoryGroupDto> = Vec::new();

    while let Some(row) = rows.next()? {
        let group_id: String = row.get(0)?;

        let needs_new_group =
            groups.last().map(|group| group.id.as_str()) != Some(group_id.as_str());
        if needs_new_group {
            groups.push(CategoryGroupDto {
                id: group_id,
                ledger_id: row.get(1)?,
                name: row.get(2)?,
                sort_order: row.get(3)?,
                is_hidden: row.get::<_, i32>(4)? != 0,
                is_system_category_group: row.get::<_, i32>(5)? != 0,
                categories: Some(Vec::new()),
                created_at: row.get(6)?,
                updated_at: row.get(7)?,
            });
        }

        let category_id: Option<String> = row.get(8)?;
        if let Some(category_id) = category_id {
            let category = CategoryDto {
                id: category_id,
                ledger_id: row.get(9)?,
                group_id: row.get(10)?,
                name: row.get(11)?,
                sort_order: row.get(12)?,
                is_hidden: row.get::<_, i32>(13)? != 0,
                is_system_category: row.get::<_, i32>(14)? != 0,
                system_key: row.get(17)?,
                created_at: row.get(15)?,
                updated_at: row.get(16)?,
            };

            if let Some(group) = groups.last_mut() {
                group.categories.get_or_insert_with(Vec::new).push(category);
            }
        }
    }

    Ok(groups)
}

pub fn update(conn: &Connection, group: &CategoryGroupDto) -> Result<(), AppError> {
    let rows = conn.execute(
        "UPDATE category_groups SET name = ?2, sort_order = ?3, is_hidden = ?4, updated_at = ?5 WHERE id = ?1",
        params![group.id, group.name, group.sort_order, group.is_hidden as i32, group.updated_at],
    )?;
    if rows == 0 {
        return Err(AppError::not_found(format!(
            "Category group not found: {}",
            group.id
        )));
    }
    Ok(())
}

pub fn delete(conn: &Connection, id: &str) -> Result<(), AppError> {
    let rows = conn.execute("DELETE FROM category_groups WHERE id = ?1", params![id])?;
    if rows == 0 {
        return Err(AppError::not_found(format!(
            "Category group not found: {id}"
        )));
    }
    Ok(())
}
