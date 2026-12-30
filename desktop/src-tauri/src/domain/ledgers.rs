use rusqlite::Connection;

use crate::db::repositories::{categories, category_groups, ledgers as ledger_repo};
use crate::domain::money::{
    currency_catalog, currency_catalog_entry, validate_currency_code, VALID_DATE_FORMATS,
    VALID_NUMBER_FORMATS,
};
use crate::domain::sample_data;
use crate::domain::timestamps::now_iso;
use crate::errors::AppError;
use crate::types::dto::{
    CategoryDto, CategoryGroupDto, CreateLedgerInput, CurrencyDto, LedgerDto, LedgerSetupMethod,
    UpdateLedgerPreferencesInput,
};
use crate::types::ids::new_id;
use crate::types::system_category::SystemCategory;

const SYSTEM_GROUP_NAME: &str = "Account Activity";
const STARTER_BUDGET_TEMPLATE: &[(&str, &[&str])] = &[
    (
        "Everyday Spending",
        &["Groceries", "Dining Out", "Transportation"],
    ),
    (
        "Bills",
        &["Rent / Mortgage", "Utilities", "Phone / Internet"],
    ),
    ("Savings", &["Emergency Fund", "Vacation"]),
    ("Debt Payments", &["Loan Payment"]),
    ("Investments", &["Investment Contributions"]),
];

pub fn create_ledger(
    conn: &mut Connection,
    input: CreateLedgerInput,
) -> Result<LedgerDto, AppError> {
    create_ledger_with_options(conn, input, true, "ready")
}

pub fn create_ledger_for_setup(
    conn: &mut Connection,
    input: CreateLedgerInput,
    setup_method: LedgerSetupMethod,
) -> Result<LedgerDto, AppError> {
    match setup_method {
        LedgerSetupMethod::Template => create_ledger_with_options(conn, input, true, "ready"),
        LedgerSetupMethod::Ynab => {
            create_ledger_with_options(conn, input, false, "ynab_import_pending")
        }
    }
}

fn create_ledger_with_options(
    conn: &mut Connection,
    input: CreateLedgerInput,
    include_starter_template: bool,
    setup_status: &str,
) -> Result<LedgerDto, AppError> {
    let name = input.name.trim().to_string();
    if name.is_empty() || name.len() > 255 {
        return Err(AppError::validation(
            "Ledger name is required and must be 255 characters or fewer",
        ));
    }

    let currency = validate_currency_code(&input.currency.unwrap_or_else(|| "USD".to_string()))?;
    let currency_metadata = currency_catalog_entry(&currency)?;

    let date_format = input.date_format.unwrap_or_else(|| "MDY".to_string());
    if !VALID_DATE_FORMATS.contains(&date_format.as_str()) {
        return Err(AppError::validation(format!(
            "Invalid date format: {date_format}"
        )));
    }

    let number_format = input
        .number_format
        .unwrap_or_else(|| "comma_dot".to_string());
    if !VALID_NUMBER_FORMATS.contains(&number_format.as_str()) {
        return Err(AppError::validation(format!(
            "Invalid number format: {number_format}"
        )));
    }

    let now = now_iso();
    let ledger = LedgerDto {
        id: new_id(),
        name,
        description: input.description,
        currency,
        currency_name: currency_metadata.name,
        currency_symbol: currency_metadata.symbol,
        currency_minor_unit: currency_metadata.minor_unit,
        demo: false,
        date_format,
        number_format,
        setup_status: setup_status.to_string(),
        created_at: now.clone(),
        updated_at: now,
    };

    let tx = conn
        .transaction()
        .map_err(|e| AppError::StorageError(e.to_string()))?;
    ledger_repo::insert(&tx, &ledger)?;
    create_system_categories(&tx, &ledger.id)?;
    if include_starter_template {
        create_starter_budget_template(&tx, &ledger.id)?;
    }
    tx.commit()
        .map_err(|e| AppError::StorageError(e.to_string()))?;

    Ok(ledger)
}

pub fn update_preferences(
    conn: &Connection,
    id: &str,
    input: UpdateLedgerPreferencesInput,
) -> Result<LedgerDto, AppError> {
    let mut ledger = ledger_repo::get(conn, id)?;

    if let Some(ref name) = input.name {
        let name = name.trim().to_string();
        if name.is_empty() || name.len() > 255 {
            return Err(AppError::validation(
                "Ledger name is required and must be 255 characters or fewer",
            ));
        }
        ledger.name = name;
    }
    if let Some(desc) = input.description {
        ledger.description = Some(desc);
    }
    if let Some(ref currency) = input.currency {
        let currency = validate_currency_code(currency)?;
        let currency_metadata = currency_catalog_entry(&currency)?;
        ledger.currency = currency;
        ledger.currency_name = currency_metadata.name;
        ledger.currency_symbol = currency_metadata.symbol;
        ledger.currency_minor_unit = currency_metadata.minor_unit;
    }
    if let Some(ref df) = input.date_format {
        if !VALID_DATE_FORMATS.contains(&df.as_str()) {
            return Err(AppError::validation(format!("Invalid date format: {df}")));
        }
        ledger.date_format = df.clone();
    }
    if let Some(ref nf) = input.number_format {
        if !VALID_NUMBER_FORMATS.contains(&nf.as_str()) {
            return Err(AppError::validation(format!("Invalid number format: {nf}")));
        }
        ledger.number_format = nf.clone();
    }

    ledger.updated_at = now_iso();
    ledger_repo::update(conn, &ledger)?;
    Ok(ledger)
}

pub fn list_currencies() -> Vec<CurrencyDto> {
    currency_catalog()
        .into_iter()
        .map(|currency| CurrencyDto {
            code: currency.code,
            name: currency.name,
            symbol: currency.symbol,
            minor_unit: currency.minor_unit,
        })
        .collect()
}

pub fn create_sample_ledger(
    conn: &mut Connection,
    input: CreateLedgerInput,
) -> Result<LedgerDto, AppError> {
    let mut ledger = create_ledger_with_options(conn, input, false, "ready")?;
    ledger.demo = true;
    ledger.updated_at = now_iso();

    if let Err(error) = sample_data::seed_ledger(conn, &ledger.id) {
        let _ = ledger_repo::delete(conn, &ledger.id);
        return Err(error);
    }

    ledger_repo::update(conn, &ledger)?;
    ledger_repo::get(conn, &ledger.id)
}

fn create_system_categories(conn: &Connection, ledger_id: &str) -> Result<(), AppError> {
    let now = now_iso();
    let group = CategoryGroupDto {
        id: new_id(),
        ledger_id: ledger_id.to_string(),
        name: SYSTEM_GROUP_NAME.to_string(),
        sort_order: 0,
        is_hidden: false,
        is_system_category_group: true,
        categories: None,
        created_at: now.clone(),
        updated_at: now.clone(),
    };
    category_groups::insert(conn, &group)?;

    for (i, system_category) in SystemCategory::ALL.into_iter().enumerate() {
        let cat = CategoryDto {
            id: new_id(),
            ledger_id: ledger_id.to_string(),
            group_id: group.id.clone(),
            name: system_category.name().to_string(),
            sort_order: (i + 1) as i32,
            is_hidden: false,
            is_system_category: true,
            system_key: Some(system_category.key().to_string()),
            created_at: now.clone(),
            updated_at: now.clone(),
        };
        categories::insert(conn, &cat)?;
    }

    Ok(())
}

fn create_starter_budget_template(conn: &Connection, ledger_id: &str) -> Result<(), AppError> {
    let now = now_iso();

    for (group_index, (group_name, category_names)) in STARTER_BUDGET_TEMPLATE.iter().enumerate() {
        let group = CategoryGroupDto {
            id: new_id(),
            ledger_id: ledger_id.to_string(),
            name: group_name.to_string(),
            sort_order: (group_index + 1) as i32,
            is_hidden: false,
            is_system_category_group: false,
            categories: None,
            created_at: now.clone(),
            updated_at: now.clone(),
        };
        category_groups::insert(conn, &group)?;

        for (category_index, category_name) in category_names.iter().enumerate() {
            let category = CategoryDto {
                id: new_id(),
                ledger_id: ledger_id.to_string(),
                group_id: group.id.clone(),
                name: category_name.to_string(),
                sort_order: (category_index + 1) as i32,
                is_hidden: false,
                is_system_category: false,
                system_key: None,
                created_at: now.clone(),
                updated_at: now.clone(),
            };
            categories::insert(conn, &category)?;
        }
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::connection::open_test_connection;

    #[test]
    fn test_create_ledger_bootstraps_system_categories() {
        let mut conn = open_test_connection();
        let ledger = create_ledger(
            &mut conn,
            CreateLedgerInput {
                name: "Test Ledger".to_string(),
                description: None,
                currency: None,
                date_format: None,
                number_format: None,
            },
        )
        .unwrap();

        let groups = category_groups::list(&conn, &ledger.id).unwrap();
        assert_eq!(groups.len(), 6);
        assert_eq!(groups[0].name, "Account Activity");
        assert!(groups[0].is_system_category_group);

        let cats = categories::list(&conn, &ledger.id).unwrap();
        assert_eq!(cats.len(), 14);
        for system_category in SystemCategory::ALL {
            let cat = categories::find_system_category(&conn, &ledger.id, system_category).unwrap();
            assert_eq!(cat.name, system_category.name());
            assert!(cat.is_system_category);
            assert_eq!(cat.system_key.as_deref(), Some(system_category.key()));
        }
        let names: Vec<&str> = cats.iter().map(|c| c.name.as_str()).collect();
        assert!(names.contains(&"Available to Budget"));
        assert_eq!(
            cats.iter().filter(|cat| cat.system_key.is_some()).count(),
            4
        );
    }

    #[test]
    fn test_create_ledger_bootstraps_starter_budget_template() {
        let mut conn = open_test_connection();
        let ledger = create_ledger(
            &mut conn,
            CreateLedgerInput {
                name: "Test Ledger".to_string(),
                description: None,
                currency: None,
                date_format: None,
                number_format: None,
            },
        )
        .unwrap();

        let groups = category_groups::list_with_categories(&conn, &ledger.id).unwrap();
        let starter_groups: Vec<&CategoryGroupDto> = groups
            .iter()
            .filter(|group| !group.is_system_category_group)
            .collect();

        assert_eq!(starter_groups.len(), 5);
        assert_eq!(starter_groups[0].name, "Everyday Spending");
        assert_eq!(starter_groups[1].name, "Bills");
        assert_eq!(starter_groups[2].name, "Savings");
        assert_eq!(starter_groups[3].name, "Debt Payments");
        assert_eq!(starter_groups[4].name, "Investments");

        for group in starter_groups {
            assert!(!group.is_hidden);
            let categories = group.categories.as_ref().unwrap();
            assert!(categories
                .iter()
                .all(|category| !category.is_system_category));
        }

        let categories = categories::list(&conn, &ledger.id).unwrap();
        let names: Vec<&str> = categories
            .iter()
            .map(|category| category.name.as_str())
            .collect();
        assert!(names.contains(&"Loan Payment"));
        assert!(names.contains(&"Investment Contributions"));
        assert!(names.contains(&"Rent / Mortgage"));
    }

    #[test]
    fn test_create_ynab_ledger_has_only_system_categories_and_is_pending() {
        let mut conn = open_test_connection();
        let ledger = create_ledger_for_setup(
            &mut conn,
            CreateLedgerInput {
                name: "YNAB Migration".to_string(),
                description: None,
                currency: None,
                date_format: None,
                number_format: None,
            },
            LedgerSetupMethod::Ynab,
        )
        .unwrap();

        assert_eq!(ledger.setup_status, "ynab_import_pending");
        let groups = category_groups::list(&conn, &ledger.id).unwrap();
        assert_eq!(groups.len(), 1);
        assert!(groups[0].is_system_category_group);
        let categories = categories::list(&conn, &ledger.id).unwrap();
        assert_eq!(categories.len(), 4);
        assert!(categories
            .iter()
            .all(|category| category.is_system_category));
    }

    #[test]
    fn test_create_ledger_validates_name() {
        let mut conn = open_test_connection();
        let result = create_ledger(
            &mut conn,
            CreateLedgerInput {
                name: "".to_string(),
                description: None,
                currency: None,
                date_format: None,
                number_format: None,
            },
        );
        assert!(result.is_err());
    }

    #[test]
    fn test_create_ledger_validates_currency() {
        let mut conn = open_test_connection();
        let result = create_ledger(
            &mut conn,
            CreateLedgerInput {
                name: "Test".to_string(),
                description: None,
                currency: Some("INVALID".to_string()),
                date_format: None,
                number_format: None,
            },
        );
        assert!(result.is_err());
    }

    #[test]
    fn test_create_ledger_defaults() {
        let mut conn = open_test_connection();
        let ledger = create_ledger(
            &mut conn,
            CreateLedgerInput {
                name: "My Budget".to_string(),
                description: Some("A test".to_string()),
                currency: None,
                date_format: None,
                number_format: None,
            },
        )
        .unwrap();

        assert_eq!(ledger.currency, "USD");
        assert_eq!(ledger.date_format, "MDY");
        assert_eq!(ledger.number_format, "comma_dot");
        assert!(!ledger.demo);
    }

    #[test]
    fn test_create_sample_ledger_populates_realistic_data() {
        let mut conn = open_test_connection();
        let ledger = create_sample_ledger(
            &mut conn,
            CreateLedgerInput {
                name: "Sample Ledger".to_string(),
                description: None,
                currency: Some("USD".to_string()),
                date_format: None,
                number_format: None,
            },
        )
        .unwrap();

        assert!(ledger.demo);
        let accounts = crate::db::repositories::accounts::list(&conn, &ledger.id).unwrap();
        let categories = crate::db::repositories::categories::list(&conn, &ledger.id).unwrap();
        let groups = crate::db::repositories::category_groups::list(&conn, &ledger.id).unwrap();
        let transaction_count: i64 = conn
            .prepare("SELECT COUNT(*) FROM transactions WHERE ledger_id = ?1")
            .unwrap()
            .query_row([&ledger.id], |row| row.get(0))
            .unwrap();

        assert_eq!(accounts.len(), 8);
        assert!(categories
            .iter()
            .any(|category| category.name == "Groceries"));
        assert!(categories
            .iter()
            .any(|category| category.name == "Investment Contributions"));
        assert!(!groups.iter().any(|group| group.name == "Debt Payments"));
        assert!(!groups.iter().any(|group| group.name == "Bills"));
        assert!(transaction_count >= 70);
    }

    #[test]
    fn test_delete_ledger_cascades_dependents() {
        let mut conn = open_test_connection();
        let ledger = create_sample_ledger(
            &mut conn,
            CreateLedgerInput {
                name: "Sample Ledger".to_string(),
                description: None,
                currency: Some("USD".to_string()),
                date_format: None,
                number_format: None,
            },
        )
        .unwrap();

        ledger_repo::delete(&conn, &ledger.id).unwrap();

        for table in [
            "accounts",
            "categories",
            "category_groups",
            "transactions",
            "budgets",
        ] {
            let count: i64 = conn
                .prepare(&format!(
                    "SELECT COUNT(*) FROM {table} WHERE ledger_id = ?1"
                ))
                .unwrap()
                .query_row([&ledger.id], |row| row.get(0))
                .unwrap();
            assert_eq!(count, 0, "{table} should be empty for deleted ledger");
        }
    }

    #[test]
    fn test_stats_list_counts_ledger_records() {
        let mut conn = open_test_connection();
        let ledger = create_sample_ledger(
            &mut conn,
            CreateLedgerInput {
                name: "Sample Ledger".to_string(),
                description: None,
                currency: Some("USD".to_string()),
                date_format: None,
                number_format: None,
            },
        )
        .unwrap();

        let stats = ledger_repo::stats_list(&conn).unwrap();
        let sample_stats = stats
            .iter()
            .find(|item| item.ledger_id == ledger.id)
            .expect("sample ledger stats should be present");

        assert_eq!(sample_stats.account_count, 8);
        assert!(sample_stats.transaction_count >= 70);
        assert!(sample_stats.category_count >= 10);
        assert!(sample_stats.last_transaction_date.is_some());
    }
}
