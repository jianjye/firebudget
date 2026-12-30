use chrono::Datelike;
use rusqlite::Connection;

use crate::db::repositories::{
    budgets as budget_rows_repo, categories as cat_repo, category_groups as group_repo,
    recurring_transactions as recurring_rule_repo,
};
use crate::domain::timestamps::now_iso;
use crate::errors::AppError;
use crate::types::dto::{
    CategoryDeletionInfoDto, CategoryDto, CategoryGroupDeletionInfoDto, CategoryGroupDto,
    UpdateCategoryGroupInput, UpdateCategoryInput, VisibilityChange,
};
use crate::types::ids::new_id;

pub fn create_category_group(
    conn: &Connection,
    ledger_id: &str,
    name: &str,
) -> Result<CategoryGroupDto, AppError> {
    let name = name.trim().to_string();
    if name.is_empty() {
        return Err(AppError::validation("Category group name is required"));
    }

    let existing = group_repo::list(conn, ledger_id)?;
    let max_sort = existing.iter().map(|g| g.sort_order).max().unwrap_or(-1);

    let now = now_iso();
    let group = CategoryGroupDto {
        id: new_id(),
        ledger_id: ledger_id.to_string(),
        name,
        sort_order: max_sort + 1,
        is_hidden: false,
        is_system_category_group: false,
        categories: None,
        created_at: now.clone(),
        updated_at: now,
    };
    group_repo::insert(conn, &group)?;
    Ok(group)
}

pub fn create_category(
    conn: &Connection,
    ledger_id: &str,
    group_id: &str,
    name: &str,
) -> Result<CategoryDto, AppError> {
    let name = name.trim().to_string();
    if name.is_empty() {
        return Err(AppError::validation("Category name is required"));
    }

    let group = group_repo::get(conn, group_id)?;
    if group.ledger_id != ledger_id {
        return Err(AppError::validation(
            "Category group must belong to the same ledger",
        ));
    }

    let existing = cat_repo::list_by_group(conn, group_id)?;
    let max_sort = existing.iter().map(|c| c.sort_order).max().unwrap_or(-1);

    let now = now_iso();
    let cat = CategoryDto {
        id: new_id(),
        ledger_id: ledger_id.to_string(),
        group_id: group_id.to_string(),
        name,
        sort_order: max_sort + 1,
        is_hidden: false,
        is_system_category: false,
        system_key: None,
        created_at: now.clone(),
        updated_at: now,
    };
    cat_repo::insert(conn, &cat)?;
    Ok(cat)
}

pub fn update_category_group(
    conn: &Connection,
    id: &str,
    input: UpdateCategoryGroupInput,
) -> Result<CategoryGroupDto, AppError> {
    let mut group = group_repo::get(conn, id)?;
    if group.is_system_category_group {
        return Err(AppError::validation("Cannot update system category groups"));
    }

    if let Some(ref name) = input.name {
        let name = name.trim().to_string();
        if name.is_empty() {
            return Err(AppError::validation("Category group name is required"));
        }
        group.name = name;
    }
    if let Some(sort_order) = input.sort_order {
        group.sort_order = sort_order;
    }
    if let Some(is_hidden) = input.is_hidden {
        group.is_hidden = is_hidden;
    }

    group.updated_at = now_iso();
    group_repo::update(conn, &group)?;
    Ok(group)
}

pub fn delete_category_group(
    conn: &Connection,
    id: &str,
    reassign_to_group_id: &str,
) -> Result<(), AppError> {
    delete_category_group_with_optional_reassign(conn, id, Some(reassign_to_group_id))
}

pub fn delete_category_group_with_optional_reassign(
    conn: &Connection,
    id: &str,
    reassign_to_group_id: Option<&str>,
) -> Result<(), AppError> {
    let tx = conn.unchecked_transaction()?;
    let group = group_repo::get(&tx, id)?;
    if group.is_system_category_group {
        return Err(AppError::validation("Cannot delete system category groups"));
    }

    let cats = cat_repo::list_by_group(&tx, id)?;
    let Some(reassign_to_group_id) = reassign_to_group_id else {
        if !cats.is_empty() {
            return Err(AppError::validation(
                "Select a group to move this group's categories before deleting it",
            ));
        }

        group_repo::delete(&tx, id)?;
        tx.commit()?;
        return Ok(());
    };

    if id == reassign_to_group_id {
        return Err(AppError::validation(
            "Cannot reassign categories to the group being deleted",
        ));
    }

    let target = group_repo::get(&tx, reassign_to_group_id)?;
    if target.ledger_id != group.ledger_id {
        return Err(AppError::validation(
            "Target group must belong to the same ledger",
        ));
    }
    if target.is_system_category_group {
        return Err(AppError::validation(
            "Cannot reassign to a system category group",
        ));
    }

    // Move all categories to the target group and append them after any
    // existing categories, preserving the source order.
    let existing_target = cat_repo::list_by_group(&tx, reassign_to_group_id)?;
    let mut next_sort = existing_target
        .iter()
        .map(|cat| cat.sort_order)
        .max()
        .unwrap_or(-1)
        + 1;
    let now = now_iso();
    for mut cat in cats {
        cat.group_id = reassign_to_group_id.to_string();
        cat.sort_order = next_sort;
        cat.updated_at = now.clone();
        cat_repo::update(&tx, &cat)?;
        next_sort += 1;
    }

    group_repo::delete(&tx, id)?;
    tx.commit()?;
    Ok(())
}

pub fn update_category(
    conn: &Connection,
    id: &str,
    input: UpdateCategoryInput,
) -> Result<CategoryDto, AppError> {
    let mut cat = cat_repo::get(conn, id)?;
    if cat.is_system_category {
        return Err(AppError::validation("Cannot update system categories"));
    }

    if let Some(ref name) = input.name {
        let name = name.trim().to_string();
        if name.is_empty() {
            return Err(AppError::validation("Category name is required"));
        }
        cat.name = name;
    }
    if let Some(ref group_id) = input.group_id {
        let target_group = group_repo::get(conn, group_id)?;
        if target_group.ledger_id != cat.ledger_id {
            return Err(AppError::validation(
                "Target group must belong to the same ledger",
            ));
        }
        cat.group_id = group_id.clone();
    }
    if let Some(sort_order) = input.sort_order {
        cat.sort_order = sort_order;
    }
    if let Some(is_hidden) = input.is_hidden {
        cat.is_hidden = is_hidden;
    }

    cat.updated_at = now_iso();
    cat_repo::update(conn, &cat)?;
    Ok(cat)
}

pub fn delete_category(
    conn: &Connection,
    id: &str,
    reassign_to_category_id: &str,
) -> Result<(), AppError> {
    delete_category_with_optional_reassign(conn, id, Some(reassign_to_category_id))
}

pub fn delete_category_with_optional_reassign(
    conn: &Connection,
    id: &str,
    reassign_to_category_id: Option<&str>,
) -> Result<(), AppError> {
    let tx = conn.unchecked_transaction()?;
    let cat = cat_repo::get(&tx, id)?;
    if cat.is_system_category {
        return Err(AppError::validation("Cannot delete system categories"));
    }
    if cat_repo::is_used_as_transfer_category(&tx, id)? {
        return Err(AppError::conflict(
            "Cannot delete category used as a transfer category by an account",
        ));
    }

    let today = crate::domain::timestamps::today_local();
    let year = today.year();
    let month = today.month() as i32;

    let transaction_count = cat_repo::count_transactions(&tx, id)?;
    let source_budgets = budget_rows_repo::list_for_category(&tx, &cat.ledger_id, id)?;
    let budget_assignment_count = source_budgets
        .iter()
        .filter(|budget| budget.budgeted_minor != 0)
        .count();
    let recurring_rule_count = recurring_rule_repo::count_for_category(&tx, id)?;
    let has_data_to_move =
        transaction_count > 0 || budget_assignment_count > 0 || recurring_rule_count > 0;

    let Some(reassign_to_category_id) = reassign_to_category_id else {
        if has_data_to_move {
            return Err(AppError::validation(
                "Select a category to move this category's data before deleting it",
            ));
        }

        tx.execute(
            "DELETE FROM budgets WHERE category_id = ?1",
            rusqlite::params![id],
        )?;
        cat_repo::delete(&tx, id)?;
        tx.commit()?;
        return Ok(());
    };

    if id == reassign_to_category_id {
        return Err(AppError::validation("Cannot reassign to the same category"));
    }

    let target = cat_repo::get(&tx, reassign_to_category_id)?;
    if target.ledger_id != cat.ledger_id {
        return Err(AppError::validation(
            "Target category must belong to the same ledger",
        ));
    }
    if target.is_system_category {
        return Err(AppError::validation("Cannot reassign to a system category"));
    }

    // Find earliest affected transaction month for recalculation scope
    let earliest_date: Option<String> = tx
        .prepare(
            "SELECT MIN(date) FROM transactions WHERE ledger_id = ?1 AND category_id = ?2 AND budget_impact = 1",
        )?
        .query_row(rusqlite::params![cat.ledger_id, id], |row| row.get(0))?;

    let mut earliest_affected_month: Option<(i32, i32)> = earliest_date
        .as_ref()
        .map(|date| crate::domain::transactions::parse_year_month(date));

    for source_budget in source_budgets
        .iter()
        .filter(|budget| budget.budgeted_minor != 0)
    {
        let candidate = (source_budget.year, source_budget.month);
        if earliest_affected_month.map_or(true, |current| candidate < current) {
            earliest_affected_month = Some(candidate);
        }

        let mut target_budget = budget_rows_repo::get_or_default(
            &tx,
            &cat.ledger_id,
            reassign_to_category_id,
            source_budget.year,
            source_budget.month,
        )?;
        target_budget.budgeted_minor += source_budget.budgeted_minor;
        target_budget.updated_at = now_iso();
        budget_rows_repo::upsert(&tx, &target_budget)?;
    }

    // Reassign transactions
    cat_repo::reassign_transactions(&tx, id, reassign_to_category_id)?;

    // Recurring rules are future transaction dependencies. Move both active and
    // stopped rules before deleting the category so history stays intact.
    recurring_rule_repo::reassign_category(&tx, id, reassign_to_category_id, &now_iso())?;

    // Delete all budget rows for the source category (before deleting the category itself)
    tx.execute(
        "DELETE FROM budgets WHERE category_id = ?1",
        rusqlite::params![id],
    )?;

    // Delete the category
    cat_repo::delete(&tx, id)?;

    // Ensure budget rows exist for the target in all months that have activity,
    // so that recalculate_from can process them. get_or_default creates rows as needed.
    {
        let mut stmt = tx.prepare(
            "SELECT DISTINCT substr(date, 1, 4), substr(date, 6, 2)
             FROM transactions
             WHERE ledger_id = ?1 AND category_id = ?2 AND budget_impact = 1
             ORDER BY date ASC",
        )?;
        let months: Vec<(i32, i32)> = stmt
            .query_map(
                rusqlite::params![cat.ledger_id, reassign_to_category_id],
                |row| {
                    let y: String = row.get(0)?;
                    let m: String = row.get(1)?;
                    Ok((
                        y.parse::<i32>().unwrap_or(2024),
                        m.parse::<i32>().unwrap_or(1),
                    ))
                },
            )?
            .collect::<Result<Vec<_>, _>>()?;

        for (y, m) in &months {
            let budget = crate::db::repositories::budgets::get_or_default(
                &tx,
                &cat.ledger_id,
                reassign_to_category_id,
                *y,
                *m,
            )?;
            crate::db::repositories::budgets::upsert(&tx, &budget)?;
        }
    }

    // Recalculate target category budgets from the earliest affected month
    let (recalc_year, recalc_month) = earliest_affected_month.unwrap_or((year, month));
    crate::domain::budgets::recalculate_from(
        &tx,
        &cat.ledger_id,
        reassign_to_category_id,
        recalc_year,
        recalc_month,
    )?;

    tx.commit()?;
    Ok(())
}

pub fn set_category_hidden(
    conn: &Connection,
    id: &str,
    is_hidden: bool,
) -> Result<CategoryDto, AppError> {
    let mut cat = cat_repo::get(conn, id)?;
    cat.is_hidden = is_hidden;
    cat.updated_at = now_iso();
    cat_repo::update(conn, &cat)?;
    Ok(cat)
}

pub fn visibility_bulk(conn: &Connection, changes: Vec<VisibilityChange>) -> Result<i64, AppError> {
    let now = now_iso();
    let mut count = 0i64;

    for change in changes {
        match change.item_type.as_str() {
            "category" | "cat" => {
                let mut cat = cat_repo::get(conn, &change.id)?;
                cat.is_hidden = change.is_hidden;
                cat.updated_at = now.clone();
                cat_repo::update(conn, &cat)?;
                count += 1;
            }
            "category_group" | "group" => {
                let mut group = group_repo::get(conn, &change.id)?;
                group.is_hidden = change.is_hidden;
                group.updated_at = now.clone();
                group_repo::update(conn, &group)?;
                count += 1;

                // Cascade visibility to children (both hiding and unhiding)
                let cats = cat_repo::list_by_group(conn, &change.id)?;
                for mut cat in cats {
                    cat.is_hidden = change.is_hidden;
                    cat.updated_at = now.clone();
                    cat_repo::update(conn, &cat)?;
                    count += 1;
                }
            }
            _ => {
                return Err(AppError::validation(format!(
                    "Invalid type: '{}'. Must be 'category' or 'group'",
                    change.item_type
                )));
            }
        }
    }

    Ok(count)
}

pub fn category_deletion_info(
    conn: &Connection,
    id: &str,
) -> Result<CategoryDeletionInfoDto, AppError> {
    let cat = cat_repo::get(conn, id)?;
    let transaction_count = cat_repo::count_transactions(conn, id)?;
    let is_transfer_cat = cat_repo::is_used_as_transfer_category(conn, id)?;
    let budget_assignment_count =
        budget_rows_repo::count_budget_assignments(conn, &cat.ledger_id, id)?;
    let recurring_rule_count = recurring_rule_repo::count_for_category(conn, id)?;
    let can_delete = !cat.is_system_category && !is_transfer_cat;

    Ok(CategoryDeletionInfoDto {
        transaction_count,
        budget_assignment_count,
        recurring_rule_count,
        has_data_to_move: transaction_count > 0
            || budget_assignment_count > 0
            || recurring_rule_count > 0,
        can_delete,
    })
}

pub fn category_group_deletion_info(
    conn: &Connection,
    id: &str,
) -> Result<CategoryGroupDeletionInfoDto, AppError> {
    let group = group_repo::get(conn, id)?;
    let cats = cat_repo::list_by_group(conn, id)?;
    let category_count = cats.len() as i64;
    let hidden_category_count = cats.iter().filter(|cat| cat.is_hidden).count() as i64;
    let visible_category_count = category_count - hidden_category_count;

    let mut total_txn_count = 0i64;
    for cat in &cats {
        total_txn_count += cat_repo::count_transactions(conn, &cat.id)?;
    }

    let can_delete = !group.is_system_category_group;

    Ok(CategoryGroupDeletionInfoDto {
        category_count,
        visible_category_count,
        hidden_category_count,
        total_transaction_count: total_txn_count,
        can_delete,
    })
}

pub fn reorder_categories(
    conn: &Connection,
    group_id: &str,
    category_ids: Vec<String>,
) -> Result<(), AppError> {
    let now = now_iso();
    for (i, cat_id) in category_ids.iter().enumerate() {
        let mut cat = cat_repo::get(conn, cat_id)?;
        if cat.group_id != group_id {
            return Err(AppError::validation(format!(
                "Category {} does not belong to group {}",
                cat_id, group_id
            )));
        }
        if cat.is_system_category {
            continue;
        }
        cat.sort_order = (i + 1) as i32;
        cat.updated_at = now.clone();
        cat_repo::update(conn, &cat)?;
    }
    Ok(())
}

pub fn batch_update_sort_orders(
    conn: &Connection,
    updates: Vec<(String, i32)>,
) -> Result<i64, AppError> {
    let now = now_iso();
    let mut count = 0i64;
    for (id, sort_order) in updates {
        let mut group = group_repo::get(conn, &id)?;
        group.sort_order = sort_order;
        group.updated_at = now.clone();
        group_repo::update(conn, &group)?;
        count += 1;
    }
    Ok(count)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::connection::open_test_connection;
    use crate::db::repositories::budgets as budget_repo;
    use crate::domain::accounts::create_account;
    use crate::domain::ledgers::create_ledger;
    use crate::domain::transactions::create_transaction;
    use crate::types::dto::{
        CreateAccountInput, CreateLedgerInput, CreateTransactionInput, RecurringRuleDto,
    };

    fn setup() -> (rusqlite::Connection, String) {
        let mut conn = open_test_connection();
        let ledger = create_ledger(
            &mut conn,
            CreateLedgerInput {
                name: "Test".to_string(),
                description: None,
                currency: None,
                date_format: None,
                number_format: None,
            },
        )
        .unwrap();
        (conn, ledger.id)
    }

    fn make_cash_account(conn: &mut Connection, ledger_id: &str, name: &str) -> String {
        create_account(
            conn,
            ledger_id,
            CreateAccountInput {
                name: name.to_string(),
                account_type: "cash".to_string(),
                transfer_category_id: None,
                opening_balance_minor: None,
            },
        )
        .unwrap()
        .id
    }

    fn insert_recurring_rule(
        conn: &Connection,
        ledger_id: &str,
        account_id: &str,
        category_id: &str,
        id: &str,
        stopped_at: Option<&str>,
    ) {
        recurring_rule_repo::insert(
            conn,
            &RecurringRuleDto {
                id: id.to_string(),
                ledger_id: ledger_id.to_string(),
                rule_kind: "regular".to_string(),
                source_account_id: account_id.to_string(),
                destination_account_id: None,
                category_id: Some(category_id.to_string()),
                payee: "Rent".to_string(),
                memo: None,
                amount_minor: -100_00,
                start_date: "2026-01-10".to_string(),
                next_date: "2026-02-10".to_string(),
                interval_count: 1,
                interval_unit: "month".to_string(),
                anchor_day: 10,
                anchor_is_month_end: false,
                end_date: None,
                stopped_at: stopped_at.map(str::to_string),
                revision: 1,
                source_account_name: None,
                destination_account_name: None,
                category_display: None,
                source_account_is_closed: None,
                destination_account_is_closed: None,
                created_at: "now".to_string(),
                updated_at: "now".to_string(),
            },
        )
        .unwrap();
    }

    #[test]
    fn test_create_category_group() {
        let (conn, ledger_id) = setup();
        let group = create_category_group(&conn, &ledger_id, "Fixed Expenses").unwrap();
        assert_eq!(group.name, "Fixed Expenses");
        assert!(!group.is_system_category_group);
    }

    #[test]
    fn test_create_category() {
        let (conn, ledger_id) = setup();
        let group = create_category_group(&conn, &ledger_id, "Variable").unwrap();
        let cat = create_category(&conn, &ledger_id, &group.id, "Groceries").unwrap();
        assert_eq!(cat.name, "Groceries");
        assert!(!cat.is_system_category);
    }

    #[test]
    fn test_create_category_rejects_cross_ledger_group() {
        let (mut conn, ledger_id) = setup();
        let other_ledger = create_ledger(
            &mut conn,
            CreateLedgerInput {
                name: "Other".to_string(),
                description: None,
                currency: None,
                date_format: None,
                number_format: None,
            },
        )
        .unwrap();
        let other_group = create_category_group(&conn, &other_ledger.id, "Other Group").unwrap();

        let err = create_category(&conn, &ledger_id, &other_group.id, "Cross Ledger").unwrap_err();
        assert!(err
            .to_string()
            .contains("Category group must belong to the same ledger"));
    }

    #[test]
    fn test_cannot_delete_system_category() {
        let (conn, ledger_id) = setup();
        let cats = cat_repo::list(&conn, &ledger_id).unwrap();
        let system_cat = cats.iter().find(|c| c.is_system_category).unwrap();
        // Use a dummy reassign target (won't matter since deletion should fail for system categories)
        let non_system = cats.iter().find(|c| !c.is_system_category);
        let reassign_id = non_system.map(|c| c.id.as_str()).unwrap_or("dummy");
        let result = delete_category(&conn, &system_cat.id, reassign_id);
        assert!(result.is_err());
    }

    #[test]
    fn test_group_visibility_cascades_on_hide() {
        let (conn, ledger_id) = setup();
        let group = create_category_group(&conn, &ledger_id, "Monthly").unwrap();
        let cat1 = create_category(&conn, &ledger_id, &group.id, "Rent").unwrap();
        let cat2 = create_category(&conn, &ledger_id, &group.id, "Utils").unwrap();

        // Hide the group
        visibility_bulk(
            &conn,
            vec![VisibilityChange {
                id: group.id.clone(),
                item_type: "category_group".to_string(),
                is_hidden: true,
            }],
        )
        .unwrap();

        // Both categories should be hidden
        let c1 = cat_repo::get(&conn, &cat1.id).unwrap();
        let c2 = cat_repo::get(&conn, &cat2.id).unwrap();
        assert!(c1.is_hidden);
        assert!(c2.is_hidden);
    }

    #[test]
    fn test_visibility_accepts_group_type_alias() {
        let (conn, ledger_id) = setup();
        let group = create_category_group(&conn, &ledger_id, "Monthly").unwrap();
        let cat = create_category(&conn, &ledger_id, &group.id, "Rent").unwrap();

        // Frontend sends type: 'group' not 'category_group'
        visibility_bulk(
            &conn,
            vec![VisibilityChange {
                id: group.id.clone(),
                item_type: "group".to_string(),
                is_hidden: true,
            }],
        )
        .unwrap();

        let c = cat_repo::get(&conn, &cat.id).unwrap();
        assert!(c.is_hidden);
        let g = group_repo::get(&conn, &group.id).unwrap();
        assert!(g.is_hidden);
    }

    #[test]
    fn test_update_category_rejects_cross_ledger_group_and_preserves_existing_values() {
        let (mut conn, ledger_id) = setup();
        let group = create_category_group(&conn, &ledger_id, "Monthly").unwrap();
        let cat = create_category(&conn, &ledger_id, &group.id, "Rent").unwrap();
        let original_name = cat.name.clone();

        let other_ledger = create_ledger(
            &mut conn,
            CreateLedgerInput {
                name: "Other".to_string(),
                description: None,
                currency: None,
                date_format: None,
                number_format: None,
            },
        )
        .unwrap();
        let other_group = create_category_group(&conn, &other_ledger.id, "Other Group").unwrap();

        let err = update_category(
            &conn,
            &cat.id,
            UpdateCategoryInput {
                name: Some("Updated Name".to_string()),
                group_id: Some(other_group.id.clone()),
                sort_order: None,
                is_hidden: None,
            },
        )
        .unwrap_err();
        assert!(err
            .to_string()
            .contains("Target group must belong to the same ledger"));

        let reloaded = cat_repo::get(&conn, &cat.id).unwrap();
        assert_eq!(reloaded.name, original_name);
        assert_eq!(reloaded.group_id, group.id);
    }

    #[test]
    fn test_delete_group_rejects_self_reassignment() {
        let (conn, ledger_id) = setup();
        let group = create_category_group(&conn, &ledger_id, "Doomed").unwrap();
        create_category(&conn, &ledger_id, &group.id, "Rent").unwrap();

        let result = delete_category_group(&conn, &group.id, &group.id);
        assert!(result.is_err());

        // Categories should still exist
        let cats = cat_repo::list_by_group(&conn, &group.id).unwrap();
        assert_eq!(cats.len(), 1);
    }

    #[test]
    fn test_delete_group_rejects_cross_ledger_target() {
        let (mut conn, ledger_id) = setup();
        let source = create_category_group(&conn, &ledger_id, "Source").unwrap();
        let other_ledger = create_ledger(
            &mut conn,
            CreateLedgerInput {
                name: "Other".to_string(),
                description: None,
                currency: None,
                date_format: None,
                number_format: None,
            },
        )
        .unwrap();
        let other_group = create_category_group(&conn, &other_ledger.id, "Other Target").unwrap();

        let err = delete_category_group(&conn, &source.id, &other_group.id).unwrap_err();
        assert!(err
            .to_string()
            .contains("Target group must belong to the same ledger"));
    }

    #[test]
    fn test_group_visibility_cascades_on_unhide() {
        let (conn, ledger_id) = setup();
        let group = create_category_group(&conn, &ledger_id, "Monthly").unwrap();
        let cat1 = create_category(&conn, &ledger_id, &group.id, "Rent").unwrap();
        let _cat2 = create_category(&conn, &ledger_id, &group.id, "Utils").unwrap();

        // Hide the group first
        visibility_bulk(
            &conn,
            vec![VisibilityChange {
                id: group.id.clone(),
                item_type: "category_group".to_string(),
                is_hidden: true,
            }],
        )
        .unwrap();

        // Unhide the group
        visibility_bulk(
            &conn,
            vec![VisibilityChange {
                id: group.id.clone(),
                item_type: "category_group".to_string(),
                is_hidden: false,
            }],
        )
        .unwrap();

        // Both categories should be visible again
        let c1 = cat_repo::get(&conn, &cat1.id).unwrap();
        assert!(!c1.is_hidden);
        let g = group_repo::get(&conn, &group.id).unwrap();
        assert!(!g.is_hidden);
    }

    #[test]
    fn test_delete_group_preserves_category_order_when_moving_to_target_group() {
        let (conn, ledger_id) = setup();
        let source = create_category_group(&conn, &ledger_id, "Source").unwrap();
        let target = create_category_group(&conn, &ledger_id, "Target").unwrap();

        let existing = create_category(&conn, &ledger_id, &target.id, "Existing").unwrap();
        let source_cat1 = create_category(&conn, &ledger_id, &source.id, "Source 1").unwrap();
        let source_cat2 = create_category(&conn, &ledger_id, &source.id, "Source 2").unwrap();

        delete_category_group(&conn, &source.id, &target.id).unwrap();

        let existing = cat_repo::get(&conn, &existing.id).unwrap();
        let source_cat1 = cat_repo::get(&conn, &source_cat1.id).unwrap();
        let source_cat2 = cat_repo::get(&conn, &source_cat2.id).unwrap();

        assert_eq!(existing.group_id, target.id);
        assert_eq!(existing.sort_order, 0);
        assert_eq!(source_cat1.group_id, target.id);
        assert_eq!(source_cat1.sort_order, 1);
        assert_eq!(source_cat2.group_id, target.id);
        assert_eq!(source_cat2.sort_order, 2);
    }

    #[test]
    fn test_delete_empty_group_without_reassignment_succeeds() {
        let (conn, ledger_id) = setup();
        let group = create_category_group(&conn, &ledger_id, "Empty").unwrap();

        delete_category_group_with_optional_reassign(&conn, &group.id, None).unwrap();

        assert!(group_repo::get(&conn, &group.id).is_err());
    }

    #[test]
    fn test_delete_group_without_reassignment_rejects_categories_to_move() {
        let (conn, ledger_id) = setup();
        let group = create_category_group(&conn, &ledger_id, "Source").unwrap();
        create_category(&conn, &ledger_id, &group.id, "Groceries").unwrap();

        let err = delete_category_group_with_optional_reassign(&conn, &group.id, None).unwrap_err();

        assert!(err
            .to_string()
            .contains("Select a group to move this group's categories"));
        assert!(group_repo::get(&conn, &group.id).is_ok());
    }

    #[test]
    fn test_group_deletion_info_counts_empty_group_as_zero_categories() {
        let (conn, ledger_id) = setup();
        let group = create_category_group(&conn, &ledger_id, "Empty").unwrap();

        let info = category_group_deletion_info(&conn, &group.id).unwrap();

        assert_eq!(info.category_count, 0);
        assert_eq!(info.visible_category_count, 0);
        assert_eq!(info.hidden_category_count, 0);
        assert_eq!(info.total_transaction_count, 0);
        assert!(info.can_delete);
    }

    #[test]
    fn test_group_deletion_info_reports_hidden_categories_separately() {
        let (conn, ledger_id) = setup();
        let group = create_category_group(&conn, &ledger_id, "Source").unwrap();
        let category = create_category(&conn, &ledger_id, &group.id, "Hidden").unwrap();
        set_category_hidden(&conn, &category.id, true).unwrap();

        let info = category_group_deletion_info(&conn, &group.id).unwrap();

        assert_eq!(info.category_count, 1);
        assert_eq!(info.visible_category_count, 0);
        assert_eq!(info.hidden_category_count, 1);
    }

    #[test]
    fn test_delete_category_with_budgets_succeeds() {
        let (mut conn, ledger_id) = setup();
        let group = create_category_group(&conn, &ledger_id, "Monthly").unwrap();
        let cat = create_category(&conn, &ledger_id, &group.id, "Groceries").unwrap();
        let target = create_category(&conn, &ledger_id, &group.id, "Food").unwrap();

        // Set a budget for the category being deleted
        crate::domain::budgets::set_budget_amount(&mut conn, &ledger_id, &cat.id, 2024, 6, 500_00)
            .unwrap();

        // Delete should succeed — source budget assignments are merged into the target
        delete_category(&conn, &cat.id, &target.id).unwrap();

        // Category should be gone
        assert!(cat_repo::get(&conn, &cat.id).is_err());

        // Budget rows for the deleted category should be gone
        let budgets =
            crate::db::repositories::budgets::list_for_month(&conn, &ledger_id, 2024, 6).unwrap();
        assert!(budgets.iter().all(|b| b.category_id != cat.id));

        let target_budget = crate::db::repositories::budgets::get_or_default(
            &conn, &ledger_id, &target.id, 2024, 6,
        )
        .unwrap();
        assert_eq!(target_budget.budgeted_minor, 500_00);
    }

    #[test]
    fn test_delete_category_merges_budget_assignments_and_recalculates_activity() {
        let (mut conn, ledger_id) = setup();
        let group = create_category_group(&conn, &ledger_id, "Monthly").unwrap();
        let cat = create_category(&conn, &ledger_id, &group.id, "Groceries").unwrap();
        let target = create_category(&conn, &ledger_id, &group.id, "Food").unwrap();

        // Create an account to make transactions
        let account = crate::domain::accounts::create_account(
            &mut conn,
            &ledger_id,
            crate::types::dto::CreateAccountInput {
                name: "Checking".into(),
                account_type: "cash".into(),
                transfer_category_id: None,
                opening_balance_minor: None,
            },
        )
        .unwrap();

        // June: budget 500, spend 200 → available = 300
        crate::domain::budgets::set_budget_amount(&mut conn, &ledger_id, &cat.id, 2024, 6, 500_00)
            .unwrap();
        crate::domain::transactions::create_transaction(
            &mut conn,
            &ledger_id,
            crate::types::dto::CreateTransactionInput {
                account_id: account.id.clone(),
                category_id: Some(cat.id.clone()),
                payee: "Store".into(),
                memo: None,
                amount_minor: -200_00,
                date: "2024-06-15".into(),
            },
        )
        .unwrap();

        // July: budget 400, spend 100 → available = 300 (carryover) + 400 - 100 = 600
        crate::domain::budgets::set_budget_amount(&mut conn, &ledger_id, &cat.id, 2024, 7, 400_00)
            .unwrap();
        crate::domain::transactions::create_transaction(
            &mut conn,
            &ledger_id,
            crate::types::dto::CreateTransactionInput {
                account_id: account.id.clone(),
                category_id: Some(cat.id.clone()),
                payee: "Store".into(),
                memo: None,
                amount_minor: -100_00,
                date: "2024-07-15".into(),
            },
        )
        .unwrap();

        // Delete the category
        delete_category(&conn, &cat.id, &target.id).unwrap();

        // Verify target's budgets are merged and recalculated from the earliest affected month.
        let target_june = crate::db::repositories::budgets::get_or_default(
            &conn, &ledger_id, &target.id, 2024, 6,
        )
        .unwrap();
        assert_eq!(target_june.budgeted_minor, 500_00);
        assert_eq!(target_june.activity_minor, -200_00);
        assert_eq!(target_june.available_minor, 300_00);

        let target_july = crate::db::repositories::budgets::get_or_default(
            &conn, &ledger_id, &target.id, 2024, 7,
        )
        .unwrap();
        assert_eq!(target_july.budgeted_minor, 400_00);
        assert_eq!(target_july.activity_minor, -100_00);
        assert_eq!(target_july.available_minor, 600_00);
    }

    #[test]
    fn test_delete_category_rejects_system_target() {
        let (conn, ledger_id) = setup();
        let group = create_category_group(&conn, &ledger_id, "Monthly").unwrap();
        let cat = create_category(&conn, &ledger_id, &group.id, "Groceries").unwrap();

        // Try to reassign to a system category
        let system_cats = cat_repo::list(&conn, &ledger_id).unwrap();
        let system_cat = system_cats.iter().find(|c| c.is_system_category).unwrap();

        let result = delete_category(&conn, &cat.id, &system_cat.id);
        assert!(result.is_err());
    }

    #[test]
    fn test_delete_category_rejects_cross_ledger_target() {
        let (mut conn, ledger_id) = setup();
        let group = create_category_group(&conn, &ledger_id, "Monthly").unwrap();
        let cat = create_category(&conn, &ledger_id, &group.id, "Groceries").unwrap();

        let other_ledger = create_ledger(
            &mut conn,
            CreateLedgerInput {
                name: "Other".to_string(),
                description: None,
                currency: None,
                date_format: None,
                number_format: None,
            },
        )
        .unwrap();
        let other_group = create_category_group(&conn, &other_ledger.id, "Other").unwrap();
        let other_cat =
            create_category(&conn, &other_ledger.id, &other_group.id, "Other Cat").unwrap();

        let err = delete_category(&conn, &cat.id, &other_cat.id).unwrap_err();
        assert!(err
            .to_string()
            .contains("Target category must belong to the same ledger"));
    }

    #[test]
    fn test_delete_group_rejects_system_target() {
        let (conn, ledger_id) = setup();
        let group = create_category_group(&conn, &ledger_id, "User Group").unwrap();

        // Find the system group
        let groups = group_repo::list(&conn, &ledger_id).unwrap();
        let system_group = groups.iter().find(|g| g.is_system_category_group).unwrap();

        let result = delete_category_group(&conn, &group.id, &system_group.id);
        assert!(result.is_err());
    }

    #[test]
    fn test_delete_category_rejects_transfer_category_in_use() {
        let (mut conn, ledger_id) = setup();
        let group = create_category_group(&conn, &ledger_id, "Debt").unwrap();
        let source = create_category(&conn, &ledger_id, &group.id, "Loan Payment").unwrap();
        let target = create_category(&conn, &ledger_id, &group.id, "Target").unwrap();

        create_account(
            &mut conn,
            &ledger_id,
            CreateAccountInput {
                name: "Car Loan".to_string(),
                account_type: "loan".to_string(),
                transfer_category_id: Some(source.id.clone()),
                opening_balance_minor: None,
            },
        )
        .unwrap();

        let err = delete_category(&conn, &source.id, &target.id).unwrap_err();
        assert!(err
            .to_string()
            .contains("used as a transfer category by an account"));
        assert!(cat_repo::get(&conn, &source.id).is_ok());
    }

    #[test]
    fn test_delete_category_recalculates_negative_available_balance() {
        let (mut conn, ledger_id) = setup();
        let group = create_category_group(&conn, &ledger_id, "Monthly").unwrap();
        let source = create_category(&conn, &ledger_id, &group.id, "Source").unwrap();
        let target = create_category(&conn, &ledger_id, &group.id, "Target").unwrap();
        let account_id = make_cash_account(&mut conn, &ledger_id, "Checking");
        // Same local month as delete_category_with_optional_reassign uses.
        let today = crate::domain::timestamps::today_local();
        let (year, month) = (today.year(), today.month() as i32);
        let current_date = format!("{year:04}-{month:02}-15");

        crate::domain::budgets::set_budget_amount(
            &mut conn, &ledger_id, &source.id, year, month, 500_00,
        )
        .unwrap();

        create_transaction(
            &mut conn,
            &ledger_id,
            CreateTransactionInput {
                account_id,
                category_id: Some(source.id.clone()),
                payee: "Overspent".into(),
                memo: None,
                amount_minor: -1000_00,
                date: current_date,
            },
        )
        .unwrap();

        delete_category(&conn, &source.id, &target.id).unwrap();

        let target_budget =
            budget_repo::get_or_default(&conn, &ledger_id, &target.id, year, month).unwrap();
        assert_eq!(target_budget.budgeted_minor, 500_00);
        assert_eq!(target_budget.activity_minor, -1000_00);
        assert_eq!(target_budget.available_minor, -500_00);
    }

    #[test]
    fn test_delete_category_merges_assignment_into_existing_target_budget() {
        let (mut conn, ledger_id) = setup();
        let group = create_category_group(&conn, &ledger_id, "Monthly").unwrap();
        let source = create_category(&conn, &ledger_id, &group.id, "Source").unwrap();
        let target = create_category(&conn, &ledger_id, &group.id, "Target").unwrap();
        let today = crate::domain::timestamps::today_local();
        let (year, month) = (today.year(), today.month() as i32);

        crate::domain::budgets::set_budget_amount(
            &mut conn, &ledger_id, &source.id, year, month, 500_00,
        )
        .unwrap();
        crate::domain::budgets::set_budget_amount(
            &mut conn, &ledger_id, &target.id, year, month, 300_00,
        )
        .unwrap();

        delete_category(&conn, &source.id, &target.id).unwrap();

        let target_budget =
            budget_repo::get_or_default(&conn, &ledger_id, &target.id, year, month).unwrap();
        assert_eq!(target_budget.budgeted_minor, 800_00);
    }

    #[test]
    fn test_delete_category_with_zero_available_does_not_create_target_budget() {
        let (conn, ledger_id) = setup();
        let group = create_category_group(&conn, &ledger_id, "Monthly").unwrap();
        let source = create_category(&conn, &ledger_id, &group.id, "Source").unwrap();
        let target = create_category(&conn, &ledger_id, &group.id, "Target").unwrap();
        let today = crate::domain::timestamps::today_local();
        let (year, month) = (today.year(), today.month() as i32);

        delete_category(&conn, &source.id, &target.id).unwrap();

        let budgets = budget_repo::list_for_month(&conn, &ledger_id, year, month).unwrap();
        assert!(budgets.iter().all(|budget| budget.category_id != target.id));
    }

    #[test]
    fn test_delete_empty_category_without_reassignment_succeeds() {
        let (conn, ledger_id) = setup();
        let group = create_category_group(&conn, &ledger_id, "Monthly").unwrap();
        let source = create_category(&conn, &ledger_id, &group.id, "Source").unwrap();

        delete_category_with_optional_reassign(&conn, &source.id, None).unwrap();

        assert!(cat_repo::get(&conn, &source.id).is_err());
    }

    #[test]
    fn test_delete_category_without_reassignment_rejects_data_to_move() {
        let (mut conn, ledger_id) = setup();
        let group = create_category_group(&conn, &ledger_id, "Monthly").unwrap();
        let source = create_category(&conn, &ledger_id, &group.id, "Source").unwrap();
        let today = crate::domain::timestamps::today_local();
        let (year, month) = (today.year(), today.month() as i32);

        crate::domain::budgets::set_budget_amount(
            &mut conn, &ledger_id, &source.id, year, month, 500_00,
        )
        .unwrap();

        let err = delete_category_with_optional_reassign(&conn, &source.id, None).unwrap_err();

        assert!(err
            .to_string()
            .contains("Select a category to move this category's data"));
        assert!(cat_repo::get(&conn, &source.id).is_ok());
    }

    #[test]
    fn category_deletion_info_counts_active_and_stopped_recurring_rules() {
        let (mut conn, ledger_id) = setup();
        let group = create_category_group(&conn, &ledger_id, "Monthly").unwrap();
        let source = create_category(&conn, &ledger_id, &group.id, "Source").unwrap();
        let account_id = make_cash_account(&mut conn, &ledger_id, "Checking");

        insert_recurring_rule(
            &conn,
            &ledger_id,
            &account_id,
            &source.id,
            "active-rule",
            None,
        );
        insert_recurring_rule(
            &conn,
            &ledger_id,
            &account_id,
            &source.id,
            "stopped-rule",
            Some("2026-01-15T00:00:00Z"),
        );

        let info = category_deletion_info(&conn, &source.id).unwrap();

        assert_eq!(info.recurring_rule_count, 2);
        assert!(info.has_data_to_move);
    }

    #[test]
    fn delete_category_moves_active_and_stopped_recurring_rules() {
        let (mut conn, ledger_id) = setup();
        let group = create_category_group(&conn, &ledger_id, "Monthly").unwrap();
        let source = create_category(&conn, &ledger_id, &group.id, "Source").unwrap();
        let target = create_category(&conn, &ledger_id, &group.id, "Target").unwrap();
        let account_id = make_cash_account(&mut conn, &ledger_id, "Checking");

        insert_recurring_rule(
            &conn,
            &ledger_id,
            &account_id,
            &source.id,
            "active-rule",
            None,
        );
        insert_recurring_rule(
            &conn,
            &ledger_id,
            &account_id,
            &source.id,
            "stopped-rule",
            Some("2026-01-15T00:00:00Z"),
        );

        delete_category(&conn, &source.id, &target.id).unwrap();

        assert!(cat_repo::get(&conn, &source.id).is_err());
        assert_eq!(
            recurring_rule_repo::count_for_category(&conn, &source.id).unwrap(),
            0
        );
        assert_eq!(
            recurring_rule_repo::count_for_category(&conn, &target.id).unwrap(),
            2
        );
        assert_eq!(
            recurring_rule_repo::get(&conn, "stopped-rule")
                .unwrap()
                .category_id
                .as_deref(),
            Some(target.id.as_str())
        );
    }

    #[test]
    fn delete_category_without_reassignment_rejects_recurring_rules() {
        let (mut conn, ledger_id) = setup();
        let group = create_category_group(&conn, &ledger_id, "Monthly").unwrap();
        let source = create_category(&conn, &ledger_id, &group.id, "Source").unwrap();
        let account_id = make_cash_account(&mut conn, &ledger_id, "Checking");
        insert_recurring_rule(
            &conn,
            &ledger_id,
            &account_id,
            &source.id,
            "active-rule",
            None,
        );

        let err = delete_category_with_optional_reassign(&conn, &source.id, None).unwrap_err();

        assert!(err
            .to_string()
            .contains("Select a category to move this category's data"));
        assert!(cat_repo::get(&conn, &source.id).is_ok());
    }
}
