use rusqlite::Connection;
use serde::Serialize;

use crate::errors::AppError;

#[derive(Debug, Clone, Serialize)]
pub struct MonthSummary {
    pub year: i32,
    pub month: i32,
    pub income_minor: i64,
    pub budgeted_minor: i64,
    pub activity_minor: i64,
    pub available_to_budget_minor: i64,
    pub overspent_minor: i64,
    pub not_budgeted_last_month_minor: i64,
    pub overspent_last_month_minor: i64,
    /// Sum of all budget-impacting outflow activity in non-system categories for the month.
    /// Stored as a negative amount for parity with the legacy budget UI.
    pub total_outflows_minor: i64,
    /// Sum of available_minor across all categories (visible and hidden).
    /// Mirrors Rails total_balance.
    pub total_balance_minor: i64,
    pub groups: Vec<GroupSummary>,
    pub hidden_categories_summary: HiddenCategoriesSummary,
}

#[derive(Debug, Clone, Serialize)]
pub struct GroupSummary {
    pub group_id: String,
    pub group_name: String,
    pub is_system: bool,
    pub is_hidden: bool,
    pub budgeted_minor: i64,
    pub activity_minor: i64,
    pub available_minor: i64,
    pub categories: Vec<CategoryBudgetSummary>,
}

#[derive(Debug, Clone, Serialize)]
pub struct CategoryBudgetSummary {
    pub category_id: String,
    pub category_name: String,
    pub is_system: bool,
    pub is_hidden: bool,
    pub budgeted_minor: i64,
    pub activity_minor: i64,
    pub available_minor: i64,
}

#[derive(Debug, Clone, Serialize, Default)]
pub struct HiddenCategoriesSummary {
    pub count: i64,
    pub budgeted_minor: i64,
    pub activity_minor: i64,
    pub available_minor: i64,
}

/// Build the full month summary payload that the budget UI needs.
/// Mirrors Rails Budget.comprehensive_budget_data + controller build_month_data.
pub fn get_month_summary(
    conn: &Connection,
    ledger_id: &str,
    year: i32,
    month: i32,
) -> Result<MonthSummary, AppError> {
    let month_start = format!("{year:04}-{month:02}-01");
    let (end_year, end_month) = if month == 12 {
        (year + 1, 1)
    } else {
        (year, month + 1)
    };
    let month_end = format!("{end_year:04}-{end_month:02}-01");

    // Income: sum of budget-affecting transactions in Inflow category this month
    let income_minor: i64 = conn
        .prepare(
            "SELECT COALESCE(SUM(t.amount_minor), 0)
             FROM transactions t
             JOIN categories c ON t.category_id = c.id
             WHERE t.ledger_id = ?1 AND t.budget_impact = 1
             AND c.system_key = ?4
             AND t.date >= ?2 AND t.date < ?3",
        )?
        .query_row(
            rusqlite::params![
                ledger_id,
                month_start,
                month_end,
                crate::types::system_category::SystemCategory::Inflow.key()
            ],
            |row| row.get(0),
        )?;

    // Rails formula:
    // available_to_budget = income_this_month + carryover - overspent_last_month - total_budgeted
    // where carryover is the previous month's available_to_budget.
    let carryover = calculate_carryover(conn, ledger_id, year, month)?;
    let overspent_last_month = calculate_overspent_last_month(conn, ledger_id, year, month)?;
    let mut stmt = conn.prepare(
        "WITH category_hierarchy AS (
            SELECT
                c.id AS category_id,
                c.name AS category_name,
                c.sort_order AS category_sort,
                c.is_system_category AS category_system,
                c.is_hidden AS category_hidden,
                cg.id AS group_id,
                cg.name AS group_name,
                cg.sort_order AS group_sort,
                cg.is_system_category_group AS group_system,
                cg.is_hidden AS group_hidden
            FROM categories c
            JOIN category_groups cg ON c.group_id = cg.id
            WHERE c.ledger_id = ?1
              AND c.is_system_category = 0
              AND cg.is_system_category_group = 0
        ),
        monthly_activity AS (
            SELECT
                category_id,
                COALESCE(SUM(amount_minor), 0) AS activity_minor
            FROM transactions
            WHERE ledger_id = ?1
              AND budget_impact = 1
              AND date >= ?2
              AND date < ?3
            GROUP BY category_id
        ),
        transaction_totals AS (
            SELECT
                category_id,
                COALESCE(SUM(amount_minor), 0) AS activity_to_date_minor
            FROM transactions
            WHERE ledger_id = ?1
              AND budget_impact = 1
              AND date < ?3
            GROUP BY category_id
        ),
        budget_totals AS (
            SELECT
                category_id,
                COALESCE(SUM(budgeted_minor), 0) AS budgeted_to_date_minor
            FROM budgets
            WHERE ledger_id = ?1
              AND (year < ?4 OR (year = ?4 AND month <= ?5))
            GROUP BY category_id
        ),
        current_month_budgets AS (
            SELECT
                id AS budget_id,
                category_id,
                budgeted_minor,
                activity_minor,
                available_minor,
                created_at,
                updated_at
            FROM budgets
            WHERE ledger_id = ?1
              AND year = ?4
              AND month = ?5
        )
        SELECT
            ch.group_id,
            ch.group_name,
            ch.group_sort,
            ch.group_system,
            ch.group_hidden,
            ch.category_id,
            ch.category_name,
            ch.category_sort,
            ch.category_system,
            ch.category_hidden,
            cmb.budget_id,
            COALESCE(cmb.budgeted_minor, 0) AS budgeted_minor,
            COALESCE(ma.activity_minor, 0) AS activity_minor,
            COALESCE(tt.activity_to_date_minor, 0) + COALESCE(bt.budgeted_to_date_minor, 0) AS available_minor,
            cmb.created_at,
            cmb.updated_at
        FROM category_hierarchy ch
        LEFT JOIN current_month_budgets cmb ON cmb.category_id = ch.category_id
        LEFT JOIN monthly_activity ma ON ma.category_id = ch.category_id
        LEFT JOIN transaction_totals tt ON tt.category_id = ch.category_id
        LEFT JOIN budget_totals bt ON bt.category_id = ch.category_id
        ORDER BY ch.group_sort, ch.category_sort",
    )?;
    let mut rows = stmt.query(rusqlite::params![
        ledger_id,
        month_start,
        month_end,
        year,
        month
    ])?;

    let mut groups = Vec::new();
    let mut total_balance = 0i64;
    let mut total_outflows = 0i64;
    let mut total_budgeted = 0i64;
    let mut total_activity = 0i64;
    let mut overspent = 0i64;
    let mut hidden = HiddenCategoriesSummary::default();
    let mut current_group_id: Option<String> = None;
    let mut current_group: Option<GroupSummary> = None;

    while let Some(row) = rows.next()? {
        let group_id: String = row.get("group_id")?;
        let group_name: String = row.get("group_name")?;
        let group_system: bool = row.get("group_system")?;
        let group_hidden: bool = row.get("group_hidden")?;
        let category_id: String = row.get("category_id")?;
        let category_name: String = row.get("category_name")?;
        let category_system: bool = row.get("category_system")?;
        let category_hidden: bool = row.get("category_hidden")?;
        let budgeted_minor: i64 = row.get("budgeted_minor")?;
        let activity_minor: i64 = row.get("activity_minor")?;
        let available_minor: i64 = row.get("available_minor")?;

        total_budgeted += budgeted_minor;
        total_activity += activity_minor;
        total_balance += available_minor;

        if !category_system && activity_minor < 0 {
            total_outflows += activity_minor;
        }

        if !category_system && available_minor < 0 {
            overspent += available_minor;
        }

        if category_hidden || group_hidden {
            hidden.count += 1;
            hidden.budgeted_minor += budgeted_minor;
            hidden.activity_minor += activity_minor;
            hidden.available_minor += available_minor;
        }

        if current_group_id.as_deref() != Some(group_id.as_str()) {
            if let Some(group) = current_group.take() {
                groups.push(group);
            }

            current_group_id = Some(group_id.clone());
            current_group = Some(GroupSummary {
                group_id,
                group_name,
                is_system: group_system,
                is_hidden: group_hidden,
                budgeted_minor: 0,
                activity_minor: 0,
                available_minor: 0,
                categories: Vec::new(),
            });
        }

        if let Some(group) = current_group.as_mut() {
            group.budgeted_minor += budgeted_minor;
            group.activity_minor += activity_minor;
            group.available_minor += available_minor;
            group.categories.push(CategoryBudgetSummary {
                category_id,
                category_name,
                is_system: category_system,
                is_hidden: category_hidden,
                budgeted_minor,
                activity_minor,
                available_minor,
            });
        }
    }

    if let Some(group) = current_group.take() {
        groups.push(group);
    }

    let available_to_budget = carryover + income_minor - total_budgeted - overspent_last_month;

    Ok(MonthSummary {
        year,
        month,
        income_minor,
        budgeted_minor: total_budgeted,
        activity_minor: total_activity,
        available_to_budget_minor: available_to_budget,
        overspent_minor: overspent,
        not_budgeted_last_month_minor: carryover,
        overspent_last_month_minor: overspent_last_month,
        total_outflows_minor: total_outflows,
        total_balance_minor: total_balance,
        groups,
        hidden_categories_summary: hidden,
    })
}

fn calculate_carryover(
    conn: &Connection,
    ledger_id: &str,
    year: i32,
    month: i32,
) -> Result<i64, AppError> {
    let month_start = format!("{year:04}-{month:02}-01");
    let (previous_year, previous_month) = if month == 1 {
        (year - 1, 12)
    } else {
        (year, month - 1)
    };

    // All income before this month
    let prev_income: i64 = conn
        .prepare(
            "SELECT COALESCE(SUM(t.amount_minor), 0)
             FROM transactions t
             JOIN categories c ON t.category_id = c.id
             WHERE t.ledger_id = ?1 AND t.budget_impact = 1
             AND c.system_key = ?3
             AND t.date < ?2",
        )?
        .query_row(
            rusqlite::params![
                ledger_id,
                month_start,
                crate::types::system_category::SystemCategory::Inflow.key()
            ],
            |row| row.get(0),
        )?;

    // All budgeted before this month
    let prev_budgeted: i64 = conn
        .prepare(
            "SELECT COALESCE(SUM(budgeted_minor), 0) FROM budgets
             WHERE ledger_id = ?1 AND ((year < ?2) OR (year = ?2 AND month < ?3))",
        )?
        .query_row(rusqlite::params![ledger_id, year, month], |row| row.get(0))?;

    // Carryover for month N must match month N-1's Available to Budget:
    // total income through N-1 - total budgeted through N-1 - cumulative overspent through N-2.
    let cumulative_overspent = if previous_year < 2000 {
        0
    } else {
        calculate_cumulative_overspent(conn, ledger_id, previous_year, previous_month)?
    };

    Ok(prev_income - prev_budgeted - cumulative_overspent)
}

/// Calculate cumulative overspending across all non-system categories
/// up to (but not including) the given month. Mirrors Rails calculate_cumulative_overspent.
/// For each category: available = sum(budgets) + sum(transactions with budget_impact).
/// If available < 0, that category is overspent by |available|. Sum all overspent amounts.
fn calculate_cumulative_overspent(
    conn: &Connection,
    ledger_id: &str,
    year: i32,
    month: i32,
) -> Result<i64, AppError> {
    let month_start = format!("{year:04}-{month:02}-01");

    // For each non-system category, compute available = budgets_to_date + activity_to_date
    // Then sum ABS(available) where available < 0
    let result: i64 = conn
        .prepare(
            "SELECT COALESCE(SUM(CASE WHEN available < 0 THEN ABS(available) ELSE 0 END), 0)
             FROM (
                 SELECT c.id,
                     COALESCE((SELECT SUM(b.budgeted_minor) FROM budgets b
                               WHERE b.category_id = c.id AND b.ledger_id = ?1
                               AND ((b.year < ?2) OR (b.year = ?2 AND b.month < ?3))), 0)
                     + COALESCE((SELECT SUM(t.amount_minor) FROM transactions t
                                 WHERE t.category_id = c.id AND t.ledger_id = ?1
                                 AND t.budget_impact = 1 AND t.date < ?4), 0)
                     AS available
                 FROM categories c
                 WHERE c.ledger_id = ?1 AND c.is_system_category = 0
             ) category_available",
        )?
        .query_row(
            rusqlite::params![ledger_id, year, month, month_start],
            |row| row.get(0),
        )?;

    Ok(result)
}

fn calculate_overspent_last_month(
    conn: &Connection,
    ledger_id: &str,
    year: i32,
    month: i32,
) -> Result<i64, AppError> {
    let (previous_year, previous_month) = if month == 1 {
        (year - 1, 12)
    } else {
        (year, month - 1)
    };

    if previous_year < 2000 {
        return Ok(0);
    }

    let overspent_through_previous = calculate_cumulative_overspent(conn, ledger_id, year, month)?;

    let overspent_through_two_months_ago =
        calculate_cumulative_overspent(conn, ledger_id, previous_year, previous_month)?;

    Ok(overspent_through_previous - overspent_through_two_months_ago)
}

#[cfg(test)]
#[allow(clippy::inconsistent_digit_grouping)]
mod tests {
    use super::*;
    use crate::db::connection::open_test_connection;
    use crate::db::repositories::categories as cat_repo;
    use crate::domain::accounts::create_account;
    use crate::domain::budgets::set_budget_amount;
    use crate::domain::categories::{create_category, create_category_group};
    use crate::domain::ledgers::create_ledger;
    use crate::domain::transactions::{create_transaction, update_transaction};
    use crate::domain::transfers::create_transfer;
    use crate::types::dto::{
        CreateAccountInput, CreateLedgerInput, CreateTransactionInput, UpdateTransactionInput,
    };

    fn setup() -> (Connection, String, String, String) {
        let mut conn = open_test_connection();
        let ledger = create_ledger(
            &mut conn,
            CreateLedgerInput {
                name: "Test".into(),
                description: None,
                currency: None,
                date_format: None,
                number_format: None,
            },
        )
        .unwrap();
        let group = create_category_group(&conn, &ledger.id, "Monthly").unwrap();
        let cat = create_category(&conn, &ledger.id, &group.id, "Groceries").unwrap();
        let account = create_account(
            &mut conn,
            &ledger.id,
            CreateAccountInput {
                name: "Checking".into(),
                account_type: "cash".into(),
                transfer_category_id: None,
                opening_balance_minor: None,
            },
        )
        .unwrap();
        (conn, ledger.id, cat.id, account.id)
    }

    fn find_category<'a>(
        summary: &'a MonthSummary,
        category_name: &str,
    ) -> &'a CategoryBudgetSummary {
        summary
            .groups
            .iter()
            .flat_map(|group| group.categories.iter())
            .find(|category| category.category_name == category_name)
            .expect("category should exist in summary")
    }

    fn find_category_by_id<'a>(
        summary: &'a MonthSummary,
        category_id: &str,
    ) -> &'a CategoryBudgetSummary {
        summary
            .groups
            .iter()
            .flat_map(|group| group.categories.iter())
            .find(|category| category.category_id == category_id)
            .expect("category should exist in summary")
    }

    #[test]
    fn test_month_summary_basic() {
        let (mut conn, lid, cid, aid) = setup();
        let inflow_id = cat_repo::find_system_category(
            &conn,
            &lid,
            crate::types::system_category::SystemCategory::Inflow,
        )
        .unwrap()
        .id;

        // Add income
        create_transaction(
            &mut conn,
            &lid,
            CreateTransactionInput {
                account_id: aid.clone(),
                category_id: Some(inflow_id),
                payee: "Salary".into(),
                memo: None,
                amount_minor: 5000_00,
                date: "2024-06-01".into(),
            },
        )
        .unwrap();

        // Budget groceries
        set_budget_amount(&mut conn, &lid, &cid, 2024, 6, 500_00).unwrap();

        // Spend on groceries
        create_transaction(
            &mut conn,
            &lid,
            CreateTransactionInput {
                account_id: aid,
                category_id: Some(cid.clone()),
                payee: "Store".into(),
                memo: None,
                amount_minor: -200_00,
                date: "2024-06-15".into(),
            },
        )
        .unwrap();

        let summary = get_month_summary(&conn, &lid, 2024, 6).unwrap();

        assert_eq!(summary.income_minor, 5000_00);
        assert_eq!(summary.budgeted_minor, 500_00);
        assert!(summary.available_to_budget_minor > 0);

        let user_group = summary
            .groups
            .iter()
            .find(|group| group.group_name == "Monthly")
            .unwrap();
        assert_eq!(user_group.categories.len(), 1);
        let groceries = find_category_by_id(&summary, &cid);
        assert_eq!(groceries.budgeted_minor, 500_00);
        assert_eq!(groceries.activity_minor, -200_00);
        assert_eq!(groceries.available_minor, 300_00);
    }

    #[test]
    fn test_month_summary_income_only_counts_inflow_and_outflows_include_unbudgeted_categories() {
        let (mut conn, lid, groceries_id, checking_id) = setup();
        let inflow_id = cat_repo::find_system_category(
            &conn,
            &lid,
            crate::types::system_category::SystemCategory::Inflow,
        )
        .unwrap()
        .id;
        let extra_group = create_category_group(&conn, &lid, "Extra").unwrap();
        let bonus_id = create_category(&conn, &lid, &extra_group.id, "Bonus")
            .unwrap()
            .id;
        let unbudgeted_id = create_category(&conn, &lid, &extra_group.id, "Dining Out")
            .unwrap()
            .id;
        let savings_id = create_account(
            &mut conn,
            &lid,
            CreateAccountInput {
                name: "Savings".into(),
                account_type: "cash".into(),
                transfer_category_id: None,
                opening_balance_minor: None,
            },
        )
        .unwrap()
        .id;

        create_transaction(
            &mut conn,
            &lid,
            CreateTransactionInput {
                account_id: checking_id.clone(),
                category_id: Some(inflow_id),
                payee: "Salary".into(),
                memo: None,
                amount_minor: 5000_00,
                date: "2024-06-01".into(),
            },
        )
        .unwrap();

        create_transaction(
            &mut conn,
            &lid,
            CreateTransactionInput {
                account_id: checking_id.clone(),
                category_id: Some(bonus_id),
                payee: "Bonus".into(),
                memo: None,
                amount_minor: 1000_00,
                date: "2024-06-02".into(),
            },
        )
        .unwrap();

        set_budget_amount(&mut conn, &lid, &groceries_id, 2024, 6, 500_00).unwrap();

        create_transaction(
            &mut conn,
            &lid,
            CreateTransactionInput {
                account_id: checking_id.clone(),
                category_id: Some(groceries_id.clone()),
                payee: "Groceries".into(),
                memo: None,
                amount_minor: -120_00,
                date: "2024-06-10".into(),
            },
        )
        .unwrap();

        create_transaction(
            &mut conn,
            &lid,
            CreateTransactionInput {
                account_id: checking_id.clone(),
                category_id: Some(unbudgeted_id.clone()),
                payee: "Dinner".into(),
                memo: None,
                amount_minor: -85_00,
                date: "2024-06-11".into(),
            },
        )
        .unwrap();

        create_transaction(
            &mut conn,
            &lid,
            CreateTransactionInput {
                account_id: checking_id.clone(),
                category_id: Some(unbudgeted_id),
                payee: "Coffee".into(),
                memo: None,
                amount_minor: -42_50,
                date: "2024-06-12".into(),
            },
        )
        .unwrap();

        create_transfer(
            &mut conn,
            &lid,
            crate::types::dto::CreateTransferInput {
                from_account_id: checking_id,
                to_account_id: savings_id,
                amount_minor: 2000_00,
                date: "2024-06-20".into(),
                memo: None,
            },
        )
        .unwrap();

        let summary = get_month_summary(&conn, &lid, 2024, 6).unwrap();

        assert_eq!(summary.income_minor, 5000_00);
        assert_eq!(summary.budgeted_minor, 500_00);
        assert_eq!(summary.total_outflows_minor, -247_50);
    }

    #[test]
    fn test_month_summary_total_budgeted_keeps_negative_budget_adjustments_signed() {
        let (mut conn, lid, groceries_id, checking_id) = setup();
        let inflow_id = cat_repo::find_system_category(
            &conn,
            &lid,
            crate::types::system_category::SystemCategory::Inflow,
        )
        .unwrap()
        .id;
        let extra_group = create_category_group(&conn, &lid, "Adjustments").unwrap();
        let clawback_id = create_category(&conn, &lid, &extra_group.id, "Clawback")
            .unwrap()
            .id;

        create_transaction(
            &mut conn,
            &lid,
            CreateTransactionInput {
                account_id: checking_id,
                category_id: Some(inflow_id),
                payee: "Salary".into(),
                memo: None,
                amount_minor: 5000_00,
                date: "2024-06-01".into(),
            },
        )
        .unwrap();

        set_budget_amount(&mut conn, &lid, &groceries_id, 2024, 6, 500_00).unwrap();
        set_budget_amount(&mut conn, &lid, &clawback_id, 2024, 6, -200_00).unwrap();

        let summary = get_month_summary(&conn, &lid, 2024, 6).unwrap();
        let clawback = find_category(&summary, "Clawback");

        assert_eq!(summary.budgeted_minor, 300_00);
        assert_eq!(summary.available_to_budget_minor, 4700_00);
        assert_eq!(clawback.budgeted_minor, -200_00);
        assert_eq!(clawback.available_minor, -200_00);
    }

    #[test]
    fn test_month_summary_total_balance_matches_sum_of_category_availables() {
        let (mut conn, lid, groceries_id, checking_id) = setup();
        let inflow_id = cat_repo::find_system_category(
            &conn,
            &lid,
            crate::types::system_category::SystemCategory::Inflow,
        )
        .unwrap()
        .id;
        let extra_group = create_category_group(&conn, &lid, "Variable").unwrap();
        let dining_id = create_category(&conn, &lid, &extra_group.id, "Dining Out")
            .unwrap()
            .id;

        create_transaction(
            &mut conn,
            &lid,
            CreateTransactionInput {
                account_id: checking_id.clone(),
                category_id: Some(inflow_id),
                payee: "Salary".into(),
                memo: None,
                amount_minor: 5000_00,
                date: "2024-06-01".into(),
            },
        )
        .unwrap();

        set_budget_amount(&mut conn, &lid, &groceries_id, 2024, 6, 500_00).unwrap();
        set_budget_amount(&mut conn, &lid, &dining_id, 2024, 6, 100_00).unwrap();

        create_transaction(
            &mut conn,
            &lid,
            CreateTransactionInput {
                account_id: checking_id.clone(),
                category_id: Some(groceries_id.clone()),
                payee: "Groceries".into(),
                memo: None,
                amount_minor: -200_00,
                date: "2024-06-10".into(),
            },
        )
        .unwrap();

        create_transaction(
            &mut conn,
            &lid,
            CreateTransactionInput {
                account_id: checking_id,
                category_id: Some(dining_id.clone()),
                payee: "Dinner".into(),
                memo: None,
                amount_minor: -150_00,
                date: "2024-06-12".into(),
            },
        )
        .unwrap();

        let summary = get_month_summary(&conn, &lid, 2024, 6).unwrap();
        let groceries = find_category_by_id(&summary, &groceries_id);
        let dining = find_category_by_id(&summary, &dining_id);

        assert_eq!(groceries.available_minor, 300_00);
        assert_eq!(dining.available_minor, -50_00);
        assert_eq!(summary.total_balance_minor, 250_00);
        assert_eq!(
            summary.total_balance_minor,
            groceries.available_minor + dining.available_minor
        );
    }

    #[test]
    fn test_month_summary_budget_changes_cascade_into_current_and_future_aggregates() {
        let (mut conn, lid, groceries_id, checking_id) = setup();
        let inflow_id = cat_repo::find_system_category(
            &conn,
            &lid,
            crate::types::system_category::SystemCategory::Inflow,
        )
        .unwrap()
        .id;
        let extra_group = create_category_group(&conn, &lid, "Historical").unwrap();
        let april_only_id = create_category(&conn, &lid, &extra_group.id, "April Only")
            .unwrap()
            .id;

        create_transaction(
            &mut conn,
            &lid,
            CreateTransactionInput {
                account_id: checking_id.clone(),
                category_id: Some(inflow_id.clone()),
                payee: "April Salary".into(),
                memo: None,
                amount_minor: 1000_00,
                date: "2024-04-05".into(),
            },
        )
        .unwrap();
        create_transaction(
            &mut conn,
            &lid,
            CreateTransactionInput {
                account_id: checking_id.clone(),
                category_id: Some(inflow_id.clone()),
                payee: "May Salary".into(),
                memo: None,
                amount_minor: 3000_00,
                date: "2024-05-05".into(),
            },
        )
        .unwrap();
        create_transaction(
            &mut conn,
            &lid,
            CreateTransactionInput {
                account_id: checking_id.clone(),
                category_id: Some(inflow_id),
                payee: "June Salary".into(),
                memo: None,
                amount_minor: 4000_00,
                date: "2024-06-05".into(),
            },
        )
        .unwrap();
        create_transaction(
            &mut conn,
            &lid,
            CreateTransactionInput {
                account_id: checking_id.clone(),
                category_id: Some(groceries_id.clone()),
                payee: "Groceries".into(),
                memo: None,
                amount_minor: -200_00,
                date: "2024-05-10".into(),
            },
        )
        .unwrap();
        create_transaction(
            &mut conn,
            &lid,
            CreateTransactionInput {
                account_id: checking_id.clone(),
                category_id: Some(april_only_id.clone()),
                payee: "April Expense".into(),
                memo: None,
                amount_minor: -1000_00,
                date: "2024-04-10".into(),
            },
        )
        .unwrap();

        set_budget_amount(&mut conn, &lid, &april_only_id, 2024, 4, 1000_00).unwrap();
        set_budget_amount(&mut conn, &lid, &groceries_id, 2024, 5, 1000_00).unwrap();
        set_budget_amount(&mut conn, &lid, &groceries_id, 2024, 6, 500_00).unwrap();

        let april_before = get_month_summary(&conn, &lid, 2024, 4).unwrap();
        let may_before = get_month_summary(&conn, &lid, 2024, 5).unwrap();
        let june_before = get_month_summary(&conn, &lid, 2024, 6).unwrap();

        assert_eq!(april_before.budgeted_minor, 1000_00);
        assert_eq!(april_before.available_to_budget_minor, 0);
        assert_eq!(april_before.total_balance_minor, 0);
        assert_eq!(may_before.budgeted_minor, 1000_00);
        assert_eq!(may_before.available_to_budget_minor, 2000_00);
        assert_eq!(may_before.total_balance_minor, 800_00);
        assert_eq!(june_before.not_budgeted_last_month_minor, 2000_00);
        assert_eq!(june_before.available_to_budget_minor, 5500_00);
        assert_eq!(june_before.total_balance_minor, 1300_00);

        set_budget_amount(&mut conn, &lid, &groceries_id, 2024, 5, 1300_00).unwrap();

        let april_after = get_month_summary(&conn, &lid, 2024, 4).unwrap();
        let may_after = get_month_summary(&conn, &lid, 2024, 5).unwrap();
        let june_after = get_month_summary(&conn, &lid, 2024, 6).unwrap();

        assert_eq!(april_after.budgeted_minor, april_before.budgeted_minor);
        assert_eq!(
            april_after.available_to_budget_minor,
            april_before.available_to_budget_minor
        );
        assert_eq!(
            april_after.total_balance_minor,
            april_before.total_balance_minor
        );
        assert_eq!(may_after.budgeted_minor, 1300_00);
        assert_eq!(may_after.available_to_budget_minor, 1700_00);
        assert_eq!(may_after.total_balance_minor, 1100_00);
        assert_eq!(june_after.not_budgeted_last_month_minor, 1700_00);
        assert_eq!(june_after.available_to_budget_minor, 5200_00);
        assert_eq!(june_after.total_balance_minor, 1600_00);
        assert_eq!(june_after.total_outflows_minor, 0);
    }

    #[test]
    fn test_month_summary_transaction_amount_changes_cascade_into_month_and_future_aggregates() {
        let (mut conn, lid, groceries_id, checking_id) = setup();
        let inflow_id = cat_repo::find_system_category(
            &conn,
            &lid,
            crate::types::system_category::SystemCategory::Inflow,
        )
        .unwrap()
        .id;
        let extra_group = create_category_group(&conn, &lid, "Historical").unwrap();
        let april_only_id = create_category(&conn, &lid, &extra_group.id, "April Only")
            .unwrap()
            .id;

        create_transaction(
            &mut conn,
            &lid,
            CreateTransactionInput {
                account_id: checking_id.clone(),
                category_id: Some(inflow_id.clone()),
                payee: "April Salary".into(),
                memo: None,
                amount_minor: 1000_00,
                date: "2024-04-05".into(),
            },
        )
        .unwrap();
        create_transaction(
            &mut conn,
            &lid,
            CreateTransactionInput {
                account_id: checking_id.clone(),
                category_id: Some(inflow_id.clone()),
                payee: "May Salary".into(),
                memo: None,
                amount_minor: 3000_00,
                date: "2024-05-05".into(),
            },
        )
        .unwrap();
        create_transaction(
            &mut conn,
            &lid,
            CreateTransactionInput {
                account_id: checking_id.clone(),
                category_id: Some(inflow_id),
                payee: "June Salary".into(),
                memo: None,
                amount_minor: 4000_00,
                date: "2024-06-05".into(),
            },
        )
        .unwrap();
        create_transaction(
            &mut conn,
            &lid,
            CreateTransactionInput {
                account_id: checking_id.clone(),
                category_id: Some(april_only_id.clone()),
                payee: "April Expense".into(),
                memo: None,
                amount_minor: -1000_00,
                date: "2024-04-10".into(),
            },
        )
        .unwrap();

        set_budget_amount(&mut conn, &lid, &april_only_id, 2024, 4, 1000_00).unwrap();
        set_budget_amount(&mut conn, &lid, &groceries_id, 2024, 5, 1000_00).unwrap();
        set_budget_amount(&mut conn, &lid, &groceries_id, 2024, 6, 500_00).unwrap();

        let transaction = create_transaction(
            &mut conn,
            &lid,
            CreateTransactionInput {
                account_id: checking_id,
                category_id: Some(groceries_id.clone()),
                payee: "Groceries".into(),
                memo: None,
                amount_minor: -200_00,
                date: "2024-05-10".into(),
            },
        )
        .unwrap();

        let april_before = get_month_summary(&conn, &lid, 2024, 4).unwrap();
        let may_before = get_month_summary(&conn, &lid, 2024, 5).unwrap();
        let june_before = get_month_summary(&conn, &lid, 2024, 6).unwrap();

        assert_eq!(april_before.available_to_budget_minor, 0);
        assert_eq!(april_before.total_balance_minor, 0);
        assert_eq!(may_before.total_outflows_minor, -200_00);
        assert_eq!(may_before.total_balance_minor, 800_00);
        assert_eq!(june_before.not_budgeted_last_month_minor, 2000_00);
        assert_eq!(june_before.overspent_last_month_minor, 0);
        assert_eq!(june_before.available_to_budget_minor, 5500_00);
        assert_eq!(june_before.total_balance_minor, 1300_00);

        update_transaction(
            &mut conn,
            &lid,
            &transaction.id,
            UpdateTransactionInput {
                category_id: None,
                payee: None,
                memo: None,
                amount_minor: Some(-1500_00),
                date: None,
                account_id: None,
            },
        )
        .unwrap();

        let april_after = get_month_summary(&conn, &lid, 2024, 4).unwrap();
        let may_after = get_month_summary(&conn, &lid, 2024, 5).unwrap();
        let june_after = get_month_summary(&conn, &lid, 2024, 6).unwrap();

        assert_eq!(
            april_after.available_to_budget_minor,
            april_before.available_to_budget_minor
        );
        assert_eq!(
            april_after.total_balance_minor,
            april_before.total_balance_minor
        );
        assert_eq!(may_after.total_outflows_minor, -1500_00);
        assert_eq!(may_after.total_balance_minor, -500_00);
        assert_eq!(june_after.not_budgeted_last_month_minor, 2000_00);
        assert_eq!(june_after.overspent_last_month_minor, 500_00);
        assert_eq!(june_after.available_to_budget_minor, 5000_00);
        assert_eq!(june_after.total_balance_minor, 0);
    }

    #[test]
    fn test_month_summary_carryover_formula_accounts_for_previous_overspending() {
        let (mut conn, lid, groceries_id, checking_id) = setup();
        let inflow_id = cat_repo::find_system_category(
            &conn,
            &lid,
            crate::types::system_category::SystemCategory::Inflow,
        )
        .unwrap()
        .id;
        let extra_group = create_category_group(&conn, &lid, "True Expenses").unwrap();
        let overspent_id = create_category(&conn, &lid, &extra_group.id, "Overspent")
            .unwrap()
            .id;
        let current_budget_id = create_category(&conn, &lid, &extra_group.id, "Current Month")
            .unwrap()
            .id;

        create_transaction(
            &mut conn,
            &lid,
            CreateTransactionInput {
                account_id: checking_id.clone(),
                category_id: Some(inflow_id.clone()),
                payee: "May Salary".into(),
                memo: None,
                amount_minor: 3000_00,
                date: "2024-05-15".into(),
            },
        )
        .unwrap();

        set_budget_amount(&mut conn, &lid, &groceries_id, 2024, 5, 1000_00).unwrap();
        set_budget_amount(&mut conn, &lid, &overspent_id, 2024, 5, 1000_00).unwrap();

        create_transaction(
            &mut conn,
            &lid,
            CreateTransactionInput {
                account_id: checking_id.clone(),
                category_id: Some(groceries_id),
                payee: "May Groceries".into(),
                memo: None,
                amount_minor: -500_00,
                date: "2024-05-20".into(),
            },
        )
        .unwrap();

        create_transaction(
            &mut conn,
            &lid,
            CreateTransactionInput {
                account_id: checking_id.clone(),
                category_id: Some(overspent_id),
                payee: "Emergency".into(),
                memo: None,
                amount_minor: -1500_00,
                date: "2024-05-22".into(),
            },
        )
        .unwrap();

        create_transaction(
            &mut conn,
            &lid,
            CreateTransactionInput {
                account_id: checking_id,
                category_id: Some(inflow_id),
                payee: "June Salary".into(),
                memo: None,
                amount_minor: 4000_00,
                date: "2024-06-05".into(),
            },
        )
        .unwrap();

        set_budget_amount(&mut conn, &lid, &current_budget_id, 2024, 6, 2000_00).unwrap();

        let summary = get_month_summary(&conn, &lid, 2024, 6).unwrap();

        assert_eq!(summary.not_budgeted_last_month_minor, 1000_00);
        assert_eq!(summary.overspent_last_month_minor, 500_00);
        assert_eq!(summary.available_to_budget_minor, 2500_00);
    }

    #[test]
    fn test_month_summary_carryover_matches_previous_available_after_older_overspending() {
        let (mut conn, lid, groceries_id, checking_id) = setup();
        let inflow_id = cat_repo::find_system_category(
            &conn,
            &lid,
            crate::types::system_category::SystemCategory::Inflow,
        )
        .unwrap()
        .id;
        let extra_group = create_category_group(&conn, &lid, "Planning").unwrap();
        let february_budget_id = create_category(&conn, &lid, &extra_group.id, "February Buffer")
            .unwrap()
            .id;

        create_transaction(
            &mut conn,
            &lid,
            CreateTransactionInput {
                account_id: checking_id.clone(),
                category_id: Some(inflow_id),
                payee: "January Salary".into(),
                memo: None,
                amount_minor: 3000_00,
                date: "2024-01-05".into(),
            },
        )
        .unwrap();

        set_budget_amount(&mut conn, &lid, &groceries_id, 2024, 1, 1000_00).unwrap();

        create_transaction(
            &mut conn,
            &lid,
            CreateTransactionInput {
                account_id: checking_id,
                category_id: Some(groceries_id),
                payee: "January Emergency".into(),
                memo: None,
                amount_minor: -1500_00,
                date: "2024-01-20".into(),
            },
        )
        .unwrap();

        set_budget_amount(&mut conn, &lid, &february_budget_id, 2024, 2, 500_00).unwrap();

        let february_summary = get_month_summary(&conn, &lid, 2024, 2).unwrap();
        let march_summary = get_month_summary(&conn, &lid, 2024, 3).unwrap();

        assert_eq!(february_summary.available_to_budget_minor, 1000_00);
        assert_eq!(
            march_summary.not_budgeted_last_month_minor,
            february_summary.available_to_budget_minor
        );
        assert_eq!(march_summary.overspent_last_month_minor, 0);
        assert_eq!(march_summary.available_to_budget_minor, 1000_00);
    }

    #[test]
    fn test_month_summary_future_month_uses_virtual_budgets_with_carryover() {
        let (mut conn, lid, _groceries_id, checking_id) = setup();
        let income_group = create_category_group(&conn, &lid, "Income").unwrap();
        let expense_group = create_category_group(&conn, &lid, "Expenses").unwrap();
        let salary_id = create_category(&conn, &lid, &income_group.id, "Salary")
            .unwrap()
            .id;
        let groceries_id = create_category(&conn, &lid, &expense_group.id, "Test Groceries")
            .unwrap()
            .id;

        create_transaction(
            &mut conn,
            &lid,
            CreateTransactionInput {
                account_id: checking_id.clone(),
                category_id: Some(salary_id.clone()),
                payee: "July Salary".into(),
                memo: None,
                amount_minor: 5000_00,
                date: "2025-07-15".into(),
            },
        )
        .unwrap();
        set_budget_amount(&mut conn, &lid, &salary_id, 2025, 7, 4800_00).unwrap();

        create_transaction(
            &mut conn,
            &lid,
            CreateTransactionInput {
                account_id: checking_id.clone(),
                category_id: Some(groceries_id.clone()),
                payee: "Groceries".into(),
                memo: None,
                amount_minor: -600_00,
                date: "2025-07-10".into(),
            },
        )
        .unwrap();
        create_transaction(
            &mut conn,
            &lid,
            CreateTransactionInput {
                account_id: checking_id,
                category_id: Some(groceries_id.clone()),
                payee: "More Groceries".into(),
                memo: None,
                amount_minor: -300_00,
                date: "2025-07-20".into(),
            },
        )
        .unwrap();
        set_budget_amount(&mut conn, &lid, &groceries_id, 2025, 7, 450_00).unwrap();

        let summary = get_month_summary(&conn, &lid, 2025, 8).unwrap();
        let salary = find_category(&summary, "Salary");
        let groceries = find_category(&summary, "Test Groceries");

        assert_eq!(salary.budgeted_minor, 0);
        assert_eq!(salary.activity_minor, 0);
        assert_eq!(salary.available_minor, 9800_00);

        assert_eq!(groceries.budgeted_minor, 0);
        assert_eq!(groceries.activity_minor, 0);
        assert_eq!(groceries.available_minor, -450_00);
    }
}
