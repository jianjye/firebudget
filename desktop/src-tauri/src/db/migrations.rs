use rusqlite::Connection;

use crate::errors::AppError;

const MIGRATION_LIST: [(i64, &str); 17] = [
    (1, MIGRATION_001_LEDGERS),
    (2, MIGRATION_002_CATEGORY_GROUPS),
    (3, MIGRATION_003_CATEGORIES),
    (4, MIGRATION_004_ACCOUNTS),
    (5, MIGRATION_005_TRANSACTIONS),
    (6, MIGRATION_006_BUDGETS),
    (7, MIGRATION_007_IMPORTS),
    (8, MIGRATION_008_YNAB_IMPORTS),
    (9, MIGRATION_009_TRANSACTION_RECONCILIATION),
    (10, MIGRATION_010_RECURRING_TRANSACTIONS),
    (11, MIGRATION_011_LEDGER_SETUP_STATUS),
    (12, MIGRATION_012_LOAN_INTEREST),
    (13, MIGRATION_013_DROP_LOAN_CHECKPOINTS),
    (14, MIGRATION_014_INTEREST_FEES_CATEGORY),
    (15, MIGRATION_015_SYSTEM_CATEGORY_KEYS),
    (16, MIGRATION_016_MCP_IMPORT_JOURNAL),
    (17, MIGRATION_017_RECURRING_END_DATE),
];

pub fn run_all(conn: &Connection) -> Result<(), AppError> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS schema_migrations (
            version INTEGER PRIMARY KEY,
            applied_at TEXT NOT NULL DEFAULT (datetime('now'))
        );",
    )?;

    let migrations: Vec<(i64, &str)> = MIGRATION_LIST.to_vec();

    for (version, sql) in migrations {
        let applied: bool = conn
            .prepare("SELECT COUNT(*) FROM schema_migrations WHERE version = ?1")?
            .query_row([version], |row| row.get::<_, i64>(0))
            .map(|count| count > 0)?;

        if !applied {
            let tx = conn.unchecked_transaction()?;
            tx.execute_batch(sql)?;
            tx.execute(
                "INSERT INTO schema_migrations (version) VALUES (?1)",
                [version],
            )?;
            tx.commit()?;
        }
    }

    Ok(())
}

const MIGRATION_001_LEDGERS: &str = "
CREATE TABLE ledgers (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT,
    currency TEXT NOT NULL DEFAULT 'USD',
    demo INTEGER NOT NULL DEFAULT 0,
    date_format TEXT NOT NULL DEFAULT 'MDY',
    number_format TEXT NOT NULL DEFAULT 'comma_dot',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
";

const MIGRATION_002_CATEGORY_GROUPS: &str = "
CREATE TABLE category_groups (
    id TEXT PRIMARY KEY,
    ledger_id TEXT NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,
    is_hidden INTEGER NOT NULL DEFAULT 0,
    is_system_category_group INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX idx_category_groups_ledger_sort ON category_groups(ledger_id, sort_order);
CREATE INDEX idx_category_groups_ledger_hidden_sort ON category_groups(ledger_id, is_hidden, sort_order);
";

const MIGRATION_003_CATEGORIES: &str = "
CREATE TABLE categories (
    id TEXT PRIMARY KEY,
    ledger_id TEXT NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE,
    group_id TEXT NOT NULL REFERENCES category_groups(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,
    is_hidden INTEGER NOT NULL DEFAULT 0,
    is_system_category INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX idx_categories_group ON categories(group_id);
CREATE INDEX idx_categories_ledger_group ON categories(ledger_id, group_id);
CREATE INDEX idx_categories_ledger_hidden_sort ON categories(ledger_id, is_hidden, sort_order);
CREATE INDEX idx_categories_ledger_system ON categories(ledger_id, is_system_category);
";

const MIGRATION_004_ACCOUNTS: &str = "
CREATE TABLE accounts (
    id TEXT PRIMARY KEY,
    ledger_id TEXT NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    account_type TEXT NOT NULL,
    closed_at TEXT,
    transfer_category_id TEXT REFERENCES categories(id),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX idx_accounts_ledger_closed ON accounts(ledger_id, closed_at);
CREATE INDEX idx_accounts_ledger_transfer_cat ON accounts(ledger_id, transfer_category_id);
";

const MIGRATION_005_TRANSACTIONS: &str = "
CREATE TABLE transactions (
    id TEXT PRIMARY KEY,
    ledger_id TEXT NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE,
    account_id TEXT NOT NULL REFERENCES accounts(id),
    category_id TEXT REFERENCES categories(id),
    payee TEXT NOT NULL DEFAULT '',
    memo TEXT,
    amount_minor INTEGER NOT NULL DEFAULT 0,
    date TEXT NOT NULL,
    transfer_pair_id TEXT,
    transfer_account_id TEXT REFERENCES accounts(id),
    transfer_type TEXT,
    budget_impact INTEGER NOT NULL DEFAULT 1,
    running_balance_minor INTEGER NOT NULL DEFAULT 0,
    import_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX idx_txn_ledger_account_date ON transactions(ledger_id, account_id, date);
CREATE INDEX idx_txn_ledger_category_budget_date ON transactions(ledger_id, category_id, budget_impact, date);
CREATE INDEX idx_txn_transfer_pair ON transactions(transfer_pair_id);
CREATE INDEX idx_txn_transfer_type ON transactions(transfer_type);
CREATE INDEX idx_txn_ledger_import ON transactions(ledger_id, import_id);
";

const MIGRATION_006_BUDGETS: &str = "
CREATE TABLE budgets (
    id TEXT PRIMARY KEY,
    ledger_id TEXT NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE,
    category_id TEXT NOT NULL REFERENCES categories(id),
    year INTEGER NOT NULL,
    month INTEGER NOT NULL,
    budgeted_minor INTEGER NOT NULL DEFAULT 0,
    activity_minor INTEGER NOT NULL DEFAULT 0,
    available_minor INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(ledger_id, category_id, year, month)
);
CREATE INDEX idx_budgets_ledger_year_month ON budgets(ledger_id, year, month);
";

const MIGRATION_007_IMPORTS: &str = "
CREATE TABLE imports (
    id TEXT PRIMARY KEY,
    ledger_id TEXT NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE,
    filename TEXT NOT NULL,
    status TEXT NOT NULL,
    total_rows INTEGER NOT NULL DEFAULT 0,
    imported_count INTEGER NOT NULL DEFAULT 0,
    skipped_count INTEGER NOT NULL DEFAULT 0,
    corrected_count INTEGER NOT NULL DEFAULT 0,
    correction_details TEXT,
    error_message TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX idx_imports_ledger_created ON imports(ledger_id, created_at);
";

const MIGRATION_008_YNAB_IMPORTS: &str = "
CREATE TABLE ynab_imports (
    id TEXT PRIMARY KEY,
    ledger_id TEXT NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE,
    status TEXT NOT NULL,
    stats TEXT,
    error_message TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX idx_ynab_imports_ledger_status ON ynab_imports(ledger_id, status);
";

const MIGRATION_009_TRANSACTION_RECONCILIATION: &str = "
ALTER TABLE transactions ADD COLUMN cleared_at TEXT;
ALTER TABLE transactions ADD COLUMN reconciled_at TEXT;
CREATE INDEX idx_txn_ledger_account_cleared_reconciled
    ON transactions(ledger_id, account_id, cleared_at, reconciled_at);
";

const MIGRATION_010_RECURRING_TRANSACTIONS: &str = "
CREATE TABLE recurring_transactions (
    id TEXT PRIMARY KEY,
    ledger_id TEXT NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE,
    rule_kind TEXT NOT NULL CHECK (rule_kind IN ('regular', 'transfer')),
    source_account_id TEXT NOT NULL REFERENCES accounts(id),
    destination_account_id TEXT REFERENCES accounts(id),
    category_id TEXT REFERENCES categories(id),
    payee TEXT NOT NULL DEFAULT '',
    memo TEXT,
    amount_minor INTEGER NOT NULL,
    start_date TEXT NOT NULL,
    next_date TEXT NOT NULL,
    interval_count INTEGER NOT NULL CHECK (interval_count > 0),
    interval_unit TEXT NOT NULL CHECK (interval_unit IN ('day', 'week', 'month', 'year')),
    anchor_day INTEGER NOT NULL CHECK (anchor_day BETWEEN 1 AND 31),
    anchor_is_month_end INTEGER NOT NULL CHECK (anchor_is_month_end IN (0, 1)),
    stopped_at TEXT,
    revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    CHECK (
        (rule_kind = 'regular' AND destination_account_id IS NULL)
        OR
        (rule_kind = 'transfer'
            AND destination_account_id IS NOT NULL
            AND destination_account_id <> source_account_id
            AND category_id IS NULL
            AND amount_minor > 0)
    )
);

CREATE INDEX idx_recurring_transactions_due
    ON recurring_transactions(ledger_id, next_date, id)
    WHERE stopped_at IS NULL;
CREATE INDEX idx_recurring_transactions_source_account
    ON recurring_transactions(source_account_id);
CREATE INDEX idx_recurring_transactions_destination_account
    ON recurring_transactions(destination_account_id);
CREATE INDEX idx_recurring_transactions_category
    ON recurring_transactions(category_id);

CREATE TABLE recurring_occurrences (
    id TEXT PRIMARY KEY,
    ledger_id TEXT NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE,
    recurring_transaction_id TEXT NOT NULL REFERENCES recurring_transactions(id) ON DELETE CASCADE,
    scheduled_date TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE(recurring_transaction_id, scheduled_date)
);

CREATE INDEX idx_recurring_occurrences_ledger_date
    ON recurring_occurrences(ledger_id, scheduled_date);

ALTER TABLE transactions ADD COLUMN recurring_occurrence_id TEXT
    REFERENCES recurring_occurrences(id) ON DELETE SET NULL;
CREATE INDEX idx_transactions_recurring_occurrence
    ON transactions(recurring_occurrence_id);
";

const MIGRATION_011_LEDGER_SETUP_STATUS: &str = "
ALTER TABLE ledgers
ADD COLUMN setup_status TEXT NOT NULL DEFAULT 'ready'
CHECK (setup_status IN ('ready', 'ynab_import_pending'));
";

const MIGRATION_012_LOAN_INTEREST: &str = "
CREATE TABLE loan_interest_settings (
    account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
    ledger_id TEXT NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE,
    method TEXT NOT NULL DEFAULT 'monthly_opening_actual_365'
        CHECK (method = 'monthly_opening_actual_365'),
    accrual_start_date TEXT NOT NULL,
    payee TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX idx_loan_interest_settings_ledger_enabled
    ON loan_interest_settings(ledger_id, enabled, account_id);

CREATE TABLE loan_interest_rates (
    account_id TEXT NOT NULL REFERENCES loan_interest_settings(account_id) ON DELETE CASCADE,
    effective_date TEXT NOT NULL,
    annual_rate_micropct INTEGER NOT NULL CHECK (annual_rate_micropct >= 0),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (account_id, effective_date)
);

CREATE INDEX idx_loan_interest_rates_account_date
    ON loan_interest_rates(account_id, effective_date);

CREATE TABLE loan_interest_postings (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL REFERENCES loan_interest_settings(account_id) ON DELETE CASCADE,
    ledger_id TEXT NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE,
    year INTEGER NOT NULL,
    month INTEGER NOT NULL CHECK (month BETWEEN 1 AND 12),
    period_start TEXT NOT NULL,
    period_end TEXT NOT NULL,
    opening_balance_minor INTEGER NOT NULL,
    interest_amount_minor INTEGER NOT NULL,
    calculation_json TEXT NOT NULL,
    calculation_version INTEGER NOT NULL,
    transaction_id TEXT UNIQUE REFERENCES transactions(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (account_id, year, month)
);

CREATE INDEX idx_loan_interest_postings_account_period
    ON loan_interest_postings(account_id, year, month);
CREATE INDEX idx_loan_interest_postings_ledger_period
    ON loan_interest_postings(ledger_id, year, month);
CREATE INDEX idx_loan_interest_postings_transaction
    ON loan_interest_postings(transaction_id);

CREATE TABLE loan_balance_checkpoints (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL REFERENCES loan_interest_settings(account_id) ON DELETE CASCADE,
    ledger_id TEXT NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE,
    statement_date TEXT NOT NULL,
    target_balance_minor INTEGER NOT NULL,
    adjustment_transaction_id TEXT UNIQUE REFERENCES transactions(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (account_id, statement_date)
);

CREATE INDEX idx_loan_balance_checkpoints_account_date
    ON loan_balance_checkpoints(account_id, statement_date);
CREATE INDEX idx_loan_balance_checkpoints_ledger_date
    ON loan_balance_checkpoints(ledger_id, statement_date);
CREATE INDEX idx_loan_balance_checkpoints_adjustment_transaction
    ON loan_balance_checkpoints(adjustment_transaction_id);
";

const MIGRATION_013_DROP_LOAN_CHECKPOINTS: &str = "
DROP TABLE IF EXISTS loan_balance_checkpoints;
";

const MIGRATION_014_INTEREST_FEES_CATEGORY: &str = "
INSERT INTO categories (id, ledger_id, group_id, name, sort_order, is_hidden, is_system_category, created_at, updated_at)
SELECT lower(hex(randomblob(16))),
       g.ledger_id,
       g.id,
       'Loan Interest & Fees',
       4,
       0,
       1,
       strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
       strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM category_groups g
WHERE g.is_system_category_group = 1
  AND NOT EXISTS (
    SELECT 1 FROM categories c
    WHERE c.ledger_id = g.ledger_id AND c.name = 'Loan Interest & Fees'
  );
";

// Built-in categories get a stable key so code no longer finds them by name. Only one row per
// ledger is keyed, so a stray duplicate can never block the unique index (and app startup).
// "Available to Budget" is matched too because some local databases were renamed by hand first.
// After keying, the Inflow category takes its new name.
const MIGRATION_015_SYSTEM_CATEGORY_KEYS: &str = "
ALTER TABLE categories ADD COLUMN system_key TEXT;

UPDATE categories SET system_key = 'inflow'
WHERE id IN (
    SELECT MIN(id) FROM categories
    WHERE is_system_category = 1 AND name IN ('Inflow', 'Available to Budget')
    GROUP BY ledger_id
);
UPDATE categories SET system_key = 'transfer'
WHERE id IN (
    SELECT MIN(id) FROM categories
    WHERE is_system_category = 1 AND name = 'Transfer'
    GROUP BY ledger_id
);
UPDATE categories SET system_key = 'asset_adjustment'
WHERE id IN (
    SELECT MIN(id) FROM categories
    WHERE is_system_category = 1 AND name = 'Asset Adjustment'
    GROUP BY ledger_id
);
UPDATE categories SET system_key = 'loan_interest_fees'
WHERE id IN (
    SELECT MIN(id) FROM categories
    WHERE is_system_category = 1 AND name = 'Loan Interest & Fees'
    GROUP BY ledger_id
);

UPDATE categories
SET name = 'Available to Budget', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE system_key = 'inflow' AND name <> 'Available to Budget';

CREATE UNIQUE INDEX idx_categories_ledger_system_key
    ON categories(ledger_id, system_key) WHERE system_key IS NOT NULL;
";

// The import journal records exactly what each MCP statement import changed,
// so `revert_import` can undo only that import.
const MIGRATION_016_MCP_IMPORT_JOURNAL: &str = "
CREATE TABLE statement_import_journal (
    import_id TEXT NOT NULL REFERENCES imports(id) ON DELETE CASCADE,
    ledger_id TEXT NOT NULL REFERENCES ledgers(id) ON DELETE CASCADE,
    seq INTEGER NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('created', 'matched', 'linked')),
    transaction_id TEXT NOT NULL,
    pair_transaction_id TEXT,
    tagged INTEGER NOT NULL DEFAULT 0 CHECK (tagged IN (0, 1)),
    cleared_by_import INTEGER NOT NULL DEFAULT 0 CHECK (cleared_by_import IN (0, 1)),
    original_json TEXT,
    after_json TEXT,
    pair_after_json TEXT,
    PRIMARY KEY (import_id, seq)
);
CREATE INDEX idx_statement_import_journal_txn ON statement_import_journal(transaction_id);
CREATE INDEX idx_statement_import_journal_pair ON statement_import_journal(pair_transaction_id);
";

/// Optional last date a recurring rule may occur on (inclusive). NULL = no end.
const MIGRATION_017_RECURRING_END_DATE: &str = "
ALTER TABLE recurring_transactions ADD COLUMN end_date TEXT;
";

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn migration_11_defaults_existing_ledgers_to_ready() {
        let conn = Connection::open_in_memory().unwrap();
        // Apply the real schema through version 10 so later migrations find
        // the tables they touch, then mark them applied and treat the ledger
        // as pre-existing.
        for (version, sql) in MIGRATION_LIST.iter() {
            if *version <= 10 {
                conn.execute_batch(sql).unwrap();
            }
        }
        conn.execute_batch(
            "CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT);
             INSERT INTO schema_migrations (version) VALUES
                (1),(2),(3),(4),(5),(6),(7),(8),(9),(10);
             INSERT INTO ledgers
                (id, name, currency, date_format, number_format, created_at, updated_at)
             VALUES ('old-ledger', 'Old budget', 'USD', 'MDY', 'comma_dot', 'now', 'now');",
        )
        .unwrap();

        run_all(&conn).unwrap();

        let status: String = conn
            .query_row(
                "SELECT setup_status FROM ledgers WHERE id = 'old-ledger'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(status, "ready");
        assert!(conn
            .execute(
                "UPDATE ledgers SET setup_status = 'invalid' WHERE id = 'old-ledger'",
                [],
            )
            .is_err());
    }

    #[test]
    fn migration_17_adds_a_nullable_recurring_end_date() {
        let conn = Connection::open_in_memory().unwrap();
        run_all(&conn).unwrap();
        let (kind, not_null): (String, i64) = conn
            .query_row(
                "SELECT type, \"notnull\" FROM pragma_table_info('recurring_transactions')
                 WHERE name = 'end_date'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!((kind.as_str(), not_null), ("TEXT", 0));
    }

    #[test]
    fn migration_12_creates_loan_interest_schema_and_constraints() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(MIGRATION_001_LEDGERS).unwrap();
        conn.execute_batch(MIGRATION_002_CATEGORY_GROUPS).unwrap();
        conn.execute_batch(MIGRATION_003_CATEGORIES).unwrap();
        conn.execute_batch(MIGRATION_004_ACCOUNTS).unwrap();
        conn.execute_batch(MIGRATION_005_TRANSACTIONS).unwrap();
        // Later migrations alter the recurring tables, so they must exist.
        conn.execute_batch(MIGRATION_010_RECURRING_TRANSACTIONS)
            .unwrap();
        conn.execute_batch(
            "CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT);
             INSERT INTO schema_migrations (version) VALUES (1),(2),(3),(4),(5),(6),(7),(8),(9),(10),(11);
             ALTER TABLE ledgers ADD COLUMN setup_status TEXT NOT NULL DEFAULT 'ready'
               CHECK (setup_status IN ('ready', 'ynab_import_pending'));
             INSERT INTO ledgers (id, name, currency, date_format, number_format, created_at, updated_at)
               VALUES ('ledger-1', 'Test', 'USD', 'MDY', 'comma_dot', 'now', 'now');
             INSERT INTO accounts (id, ledger_id, name, account_type, created_at, updated_at)
               VALUES ('account-1', 'ledger-1', 'Loan', 'loan', 'now', 'now');",
        )
        .unwrap();

        run_all(&conn).unwrap();

        conn.execute(
            "INSERT INTO loan_interest_settings
             (account_id, ledger_id, accrual_start_date, payee, created_at, updated_at)
             VALUES ('account-1', 'ledger-1', '2026-01-01', 'Loan interest', 'now', 'now')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO loan_interest_rates
             (account_id, effective_date, annual_rate_micropct, created_at, updated_at)
             VALUES ('account-1', '2026-01-01', 4850000, 'now', 'now')",
            [],
        )
        .unwrap();
        assert!(conn
            .execute(
                "INSERT INTO loan_interest_rates
                 (account_id, effective_date, annual_rate_micropct, created_at, updated_at)
                 VALUES ('account-1', '2026-01-01', -1, 'now', 'now')",
                [],
            )
            .is_err());

        conn.execute("DELETE FROM accounts WHERE id = 'account-1'", [])
            .unwrap();
        let settings_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM loan_interest_settings", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(settings_count, 0);
    }

    fn db_at_migration_14() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        for (version, sql) in MIGRATION_LIST.iter() {
            if *version <= 14 {
                conn.execute_batch(sql).unwrap();
            }
        }
        conn.execute_batch(
            "CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT);
             INSERT INTO schema_migrations (version) VALUES
                (1),(2),(3),(4),(5),(6),(7),(8),(9),(10),(11),(12),(13),(14);",
        )
        .unwrap();
        conn
    }

    fn add_ledger(conn: &Connection, ledger_id: &str, inflow_name: &str) {
        conn.execute_batch(&format!(
            "INSERT INTO ledgers (id, name, currency, date_format, number_format, created_at, updated_at)
               VALUES ('{ledger_id}', 'Ledger', 'USD', 'MDY', 'comma_dot', 'now', 'now');
             INSERT INTO category_groups (id, ledger_id, name, sort_order, is_system_category_group, created_at, updated_at)
               VALUES ('{ledger_id}-sys', '{ledger_id}', 'Account Activity', 0, 1, 'now', 'now'),
                      ('{ledger_id}-mine', '{ledger_id}', 'Mine', 1, 0, 'now', 'now');
             INSERT INTO categories (id, ledger_id, group_id, name, sort_order, is_system_category, created_at, updated_at)
               VALUES ('{ledger_id}-inflow', '{ledger_id}', '{ledger_id}-sys', '{inflow_name}', 1, 1, 'now', 'now'),
                      ('{ledger_id}-transfer', '{ledger_id}', '{ledger_id}-sys', 'Transfer', 2, 1, 'now', 'now'),
                      ('{ledger_id}-asset', '{ledger_id}', '{ledger_id}-sys', 'Asset Adjustment', 3, 1, 'now', 'now'),
                      ('{ledger_id}-interest', '{ledger_id}', '{ledger_id}-sys', 'Loan Interest & Fees', 4, 1, 'now', 'now'),
                      ('{ledger_id}-user-inflow', '{ledger_id}', '{ledger_id}-mine', 'Inflow', 1, 0, 'now', 'now');"
        ))
        .unwrap();
    }

    fn key_and_name(conn: &Connection, id: &str) -> (Option<String>, String) {
        conn.query_row(
            "SELECT system_key, name FROM categories WHERE id = ?1",
            [id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap()
    }

    #[test]
    fn migration_15_keys_system_categories_and_renames_inflow() {
        let conn = db_at_migration_14();
        add_ledger(&conn, "old", "Inflow");
        add_ledger(&conn, "renamed", "Available to Budget");

        run_all(&conn).unwrap();

        for ledger in ["old", "renamed"] {
            assert_eq!(
                key_and_name(&conn, &format!("{ledger}-inflow")),
                (Some("inflow".into()), "Available to Budget".into())
            );
            assert_eq!(
                key_and_name(&conn, &format!("{ledger}-transfer")),
                (Some("transfer".into()), "Transfer".into())
            );
            assert_eq!(
                key_and_name(&conn, &format!("{ledger}-asset")),
                (Some("asset_adjustment".into()), "Asset Adjustment".into())
            );
            assert_eq!(
                key_and_name(&conn, &format!("{ledger}-interest")),
                (
                    Some("loan_interest_fees".into()),
                    "Loan Interest & Fees".into()
                )
            );
            // A user's own category that shares the old name is left alone.
            assert_eq!(
                key_and_name(&conn, &format!("{ledger}-user-inflow")),
                (None, "Inflow".into())
            );
        }

        // Lookups use the key, so a later rename doesn't break them.
        conn.execute(
            "UPDATE categories SET name = 'Renamed' WHERE id = 'old-inflow'",
            [],
        )
        .unwrap();
        let found = crate::db::repositories::categories::find_system_category(
            &conn,
            "old",
            crate::types::system_category::SystemCategory::Inflow,
        )
        .unwrap();
        assert_eq!(found.id, "old-inflow");
    }

    #[test]
    fn migration_15_tolerates_duplicate_system_rows() {
        let conn = db_at_migration_14();
        add_ledger(&conn, "dup", "Inflow");
        conn.execute_batch(
            "INSERT INTO categories (id, ledger_id, group_id, name, sort_order, is_system_category, created_at, updated_at)
               VALUES ('dup-transfer-2', 'dup', 'dup-sys', 'Transfer', 5, 1, 'now', 'now');",
        )
        .unwrap();

        run_all(&conn).unwrap();

        let keyed: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM categories WHERE ledger_id = 'dup' AND system_key = 'transfer'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(keyed, 1);
        assert!(conn
            .execute(
                "UPDATE categories SET system_key = 'transfer' WHERE id = 'dup-transfer-2'",
                [],
            )
            .is_err());
    }
}
