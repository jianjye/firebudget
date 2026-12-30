pub mod connection;
pub mod migrations;
pub mod repositories;

#[cfg(test)]
mod tests {
    use super::connection::open_test_connection;

    #[test]
    fn migration_smoke_creates_all_tables() {
        let conn = open_test_connection();
        let tables: Vec<String> = conn
            .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();

        assert!(tables.contains(&"ledgers".to_string()));
        assert!(tables.contains(&"category_groups".to_string()));
        assert!(tables.contains(&"categories".to_string()));
        assert!(tables.contains(&"accounts".to_string()));
        assert!(tables.contains(&"transactions".to_string()));
        assert!(tables.contains(&"recurring_transactions".to_string()));
        assert!(tables.contains(&"recurring_occurrences".to_string()));
        assert!(tables.contains(&"budgets".to_string()));
        assert!(tables.contains(&"schema_migrations".to_string()));
    }

    #[test]
    fn indexes_exist_for_foundation_tables() {
        let conn = open_test_connection();
        let indexes: Vec<String> = conn
            .prepare("SELECT name FROM sqlite_master WHERE type='index' AND name NOT LIKE 'sqlite_%' ORDER BY name")
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();

        // category_groups indexes
        assert!(indexes.contains(&"idx_category_groups_ledger_sort".to_string()));
        assert!(indexes.contains(&"idx_category_groups_ledger_hidden_sort".to_string()));
        // categories indexes
        assert!(indexes.contains(&"idx_categories_group".to_string()));
        assert!(indexes.contains(&"idx_categories_ledger_group".to_string()));
        assert!(indexes.contains(&"idx_categories_ledger_system".to_string()));
        // accounts indexes
        assert!(indexes.contains(&"idx_accounts_ledger_closed".to_string()));
        assert!(indexes.contains(&"idx_accounts_ledger_transfer_cat".to_string()));
        // transactions indexes
        assert!(indexes.contains(&"idx_txn_ledger_account_date".to_string()));
        assert!(indexes.contains(&"idx_txn_transfer_pair".to_string()));
        assert!(indexes.contains(&"idx_transactions_recurring_occurrence".to_string()));
        assert!(indexes.contains(&"idx_recurring_transactions_due".to_string()));
        assert!(indexes.contains(&"idx_recurring_transactions_source_account".to_string()));
        assert!(indexes.contains(&"idx_recurring_occurrences_ledger_date".to_string()));
        // budgets indexes
        assert!(indexes.contains(&"idx_budgets_ledger_year_month".to_string()));
    }

    #[test]
    fn recurring_schema_enforces_rule_shape_and_occurrence_identity() {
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

        let invalid = conn.execute(
            "INSERT INTO recurring_transactions (
                id, ledger_id, rule_kind, source_account_id, destination_account_id,
                amount_minor, start_date, next_date, interval_count, interval_unit,
                anchor_day, anchor_is_month_end, created_at, updated_at
             ) VALUES (
                'invalid-rule', 'ledger-1', 'transfer', 'account-1', 'account-1',
                100, '2026-06-10', '2026-06-10', 1, 'month', 10, 0, 'now', 'now'
             )",
            [],
        );
        assert!(invalid.is_err());

        conn.execute(
            "INSERT INTO recurring_transactions (
                id, ledger_id, rule_kind, source_account_id, payee, amount_minor,
                start_date, next_date, interval_count, interval_unit, anchor_day,
                anchor_is_month_end, created_at, updated_at
             ) VALUES (
                'rule-1', 'ledger-1', 'regular', 'account-1', 'Rent', -10000,
                '2026-06-10', '2026-06-10', 1, 'month', 10, 0, 'now', 'now'
             )",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO recurring_occurrences (
                id, ledger_id, recurring_transaction_id, scheduled_date, created_at
             ) VALUES ('occurrence-1', 'ledger-1', 'rule-1', '2026-06-10', 'now')",
            [],
        )
        .unwrap();
        let duplicate = conn.execute(
            "INSERT INTO recurring_occurrences (
                id, ledger_id, recurring_transaction_id, scheduled_date, created_at
             ) VALUES ('occurrence-2', 'ledger-1', 'rule-1', '2026-06-10', 'now')",
            [],
        );
        assert!(duplicate.is_err());

        let transaction_columns: Vec<String> = conn
            .prepare("PRAGMA table_info(transactions)")
            .unwrap()
            .query_map([], |row| row.get(1))
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();
        assert!(transaction_columns.contains(&"recurring_occurrence_id".to_string()));
    }

    #[test]
    fn storage_paths_resolve_correctly() {
        // Debug/test builds use the isolated development data directory.
        let data_dir = super::connection::get_data_dir().unwrap();
        assert!(data_dir.ends_with("FireBudget Dev"));

        // get_db_path returns a .db file inside data_dir
        let db_path = super::connection::get_db_path().unwrap();
        assert!(db_path.to_string_lossy().ends_with("firebudget.db"));
        assert!(db_path.starts_with(&data_dir));
    }

    #[test]
    fn pragmas_are_set_correctly() {
        let conn = open_test_connection();
        let fk: i32 = conn
            .pragma_query_value(None, "foreign_keys", |row| row.get(0))
            .unwrap();
        assert_eq!(fk, 1);

        let journal: String = conn
            .pragma_query_value(None, "journal_mode", |row| row.get(0))
            .unwrap();
        assert!(journal == "wal" || journal == "memory");
    }
}
