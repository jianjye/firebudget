//! Orchestration layer for CSV and YNAB imports: always takes a pre-import
//! safety snapshot before mutating the database. The snapshot is mandatory —
//! if it fails the import does not run.
//!
//! The command layer (and the MCP import tool) resolve the snapshot directory
//! from the user profile with `default_snapshot_dir`. Tests exercise this module
//! directly with a tempdir so the real user data dir is never touched.

use std::path::{Path, PathBuf};

use rusqlite::Connection;

use crate::db::connection;
use crate::db::repositories::ledgers as ledger_repo;
use crate::domain::{backup, csv_import, statement_import, ynab_import};
use crate::errors::AppError;

/// The user-profile directory that pre-import snapshots are written to.
pub(crate) fn default_snapshot_dir() -> Result<PathBuf, AppError> {
    let dir = connection::get_data_dir()?.join("backups");
    std::fs::create_dir_all(&dir)
        .map_err(|e| AppError::StorageError(format!("Failed to create backups dir: {e}")))?;
    Ok(dir)
}

fn snapshot_before_import(
    conn: &Connection,
    ledger_id: &str,
    snapshot_dir: &Path,
) -> Result<(), AppError> {
    let ledger = ledger_repo::get(conn, ledger_id)?;
    backup::create_safety_backup_at(conn, &ledger.name, snapshot_dir)?;
    Ok(())
}

pub fn csv_import_with_snapshot(
    conn: &mut Connection,
    ledger_id: &str,
    account_id: &str,
    file_path: &str,
    date_format: &str,
    snapshot_dir: &Path,
) -> Result<csv_import::CsvImportResult, AppError> {
    snapshot_before_import(conn, ledger_id, snapshot_dir)?;
    csv_import::execute_csv_import(conn, ledger_id, account_id, file_path, date_format)
}

pub fn statement_import_with_snapshot(
    conn: &mut Connection,
    ledger_id: &str,
    input: statement_import::StatementImportInput,
    snapshot_dir: &Path,
) -> Result<statement_import::StatementImportResult, statement_import::StatementImportError> {
    if !input.dry_run {
        // Preflight as a dry run so a commit that will be rejected (invalid
        // rows, unacknowledged warnings, app error) takes no snapshot.
        let preflight = statement_import::import_statement(
            conn,
            ledger_id,
            statement_import::StatementImportInput {
                dry_run: true,
                ..input.clone()
            },
        )?;
        if !input.acknowledge_warnings && preflight.rows.iter().any(|r| !r.warnings.is_empty()) {
            let warned = preflight
                .rows
                .into_iter()
                .filter(|r| !r.warnings.is_empty())
                .collect();
            return Err(statement_import::StatementImportError::WarningsUnacknowledged(warned));
        }
        snapshot_before_import(conn, ledger_id, snapshot_dir)?;
    }
    statement_import::import_statement(conn, ledger_id, input)
}

pub fn ynab_import_with_snapshot(
    conn: &mut Connection,
    ledger_id: &str,
    data: ynab_import::YnabImportData,
    snapshot_dir: &Path,
) -> Result<ynab_import::YnabImportResult, AppError> {
    verify_ynab_import_eligibility(conn, ledger_id)?;
    snapshot_before_import(conn, ledger_id, snapshot_dir)?;
    ynab_import::execute_ynab_import(conn, ledger_id, data)
}

fn verify_ynab_import_eligibility(conn: &Connection, ledger_id: &str) -> Result<(), AppError> {
    let setup_status: String = conn
        .query_row(
            "SELECT setup_status FROM ledgers WHERE id = ?1",
            [ledger_id],
            |row| row.get(0),
        )
        .map_err(|error| match error {
            rusqlite::Error::QueryReturnedNoRows => {
                AppError::not_found(format!("Ledger not found: {ledger_id}"))
            }
            other => AppError::from(other),
        })?;
    if setup_status != "ynab_import_pending" {
        return Err(AppError::ImportError(
            "YNAB import is only available while this budget setup is pending.".to_string(),
        ));
    }

    let forbidden: [(&str, &str); 4] = [
        ("accounts", "SELECT COUNT(*) FROM accounts WHERE ledger_id = ?1"),
        ("category groups", "SELECT COUNT(*) FROM category_groups WHERE ledger_id = ?1 AND is_system_category_group = 0"),
        ("categories", "SELECT COUNT(*) FROM categories WHERE ledger_id = ?1 AND is_system_category = 0"),
        ("budget rows", "SELECT COUNT(*) FROM budgets WHERE ledger_id = ?1"),
    ];
    for (label, sql) in forbidden {
        let count: i64 = conn.query_row(sql, [ledger_id], |row| row.get(0))?;
        if count != 0 {
            return Err(AppError::ImportError(format!(
                "YNAB import requires a pristine pending budget; found {label}."
            )));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::connection::open_connection;
    use crate::domain::accounts::create_account;
    use crate::domain::ledgers::{create_ledger, create_ledger_for_setup};
    use crate::domain::ynab_import::{YnabAccountConfig, YnabImportData, YnabTransaction};
    use crate::types::dto::{CreateAccountInput, CreateLedgerInput, LedgerSetupMethod};
    use std::collections::HashMap;

    /// Open a file-backed connection so VACUUM INTO (used by create_backup_at)
    /// has a real source path. In-memory databases can't be VACUUMed to a file.
    fn open_file_conn(path: &Path) -> Connection {
        let conn = open_connection(path).unwrap();
        crate::db::migrations::run_all(&conn).unwrap();
        conn
    }

    fn list_backups(dir: &Path) -> Vec<std::path::PathBuf> {
        if !dir.exists() {
            return vec![];
        }
        std::fs::read_dir(dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .map(|e| e.path())
            .filter(|p| {
                p.extension()
                    .and_then(|e| e.to_str())
                    .map(|s| s == "firebudget-backup")
                    .unwrap_or(false)
            })
            .collect()
    }

    #[test]
    fn statement_import_takes_snapshot_only_for_accepted_commits() {
        use crate::domain::statement_import::{
            StatementImportError, StatementImportInput, StatementRow,
        };

        let tmp = tempfile::tempdir().unwrap();
        let db_path = tmp.path().join("app.sqlite3");
        let snapshot_dir = tmp.path().join("snapshots");

        let mut conn = open_file_conn(&db_path);
        let ledger = create_ledger(
            &mut conn,
            CreateLedgerInput {
                name: "Main".into(),
                description: None,
                currency: None,
                date_format: None,
                number_format: None,
            },
        )
        .unwrap();
        let account = create_account(
            &mut conn,
            &ledger.id,
            CreateAccountInput {
                name: "Checking".into(),
                account_type: "cash".into(),
                transfer_category_id: None,
                opening_balance_minor: Some(0),
            },
        )
        .unwrap();

        let input = |dry_run: bool| StatementImportInput {
            account_id: account.id.clone(),
            source: None,
            dry_run,
            mark_cleared: false,
            acknowledge_warnings: false,
            rows: vec![StatementRow {
                date: "2026-01-15".into(),
                payee: "Shop".into(),
                amount_minor: -5000,
                memo: None,
                category_id: None,
                transfer_account_id: None,
            }],
        };

        let dry = statement_import_with_snapshot(&mut conn, &ledger.id, input(true), &snapshot_dir)
            .unwrap();
        assert!(dry.dry_run);
        assert!(list_backups(&snapshot_dir).is_empty());

        // Rejected commits take no snapshot: invalid rows ...
        let mut invalid = input(false);
        invalid.rows[0].amount_minor = 0;
        assert!(matches!(
            statement_import_with_snapshot(&mut conn, &ledger.id, invalid, &snapshot_dir),
            Err(StatementImportError::InvalidRows(_))
        ));
        // ... and unacknowledged warnings (two existing look-alike rows).
        for day in ["2026-01-14", "2026-01-16"] {
            crate::domain::transactions::create_transaction(
                &mut conn,
                &ledger.id,
                crate::types::dto::CreateTransactionInput {
                    account_id: account.id.clone(),
                    category_id: None,
                    payee: "Shop".into(),
                    memo: None,
                    amount_minor: -5000,
                    date: day.into(),
                },
            )
            .unwrap();
        }
        assert!(matches!(
            statement_import_with_snapshot(&mut conn, &ledger.id, input(false), &snapshot_dir),
            Err(StatementImportError::WarningsUnacknowledged(_))
        ));
        assert!(list_backups(&snapshot_dir).is_empty());

        let mut acknowledged = input(false);
        acknowledged.acknowledge_warnings = true;

        statement_import_with_snapshot(&mut conn, &ledger.id, acknowledged, &snapshot_dir)
            .unwrap();
        assert_eq!(list_backups(&snapshot_dir).len(), 1);
    }

    #[test]
    fn test_csv_import_with_snapshot_writes_backup_before_mutation() {
        let tmp = tempfile::tempdir().unwrap();
        let db_path = tmp.path().join("app.sqlite3");
        let snapshot_dir = tmp.path().join("snapshots");

        let mut conn = open_file_conn(&db_path);
        let ledger = create_ledger(
            &mut conn,
            CreateLedgerInput {
                name: "Main".into(),
                description: None,
                currency: None,
                date_format: None,
                number_format: None,
            },
        )
        .unwrap();
        let account = create_account(
            &mut conn,
            &ledger.id,
            CreateAccountInput {
                name: "Checking".into(),
                account_type: "cash".into(),
                transfer_category_id: None,
                opening_balance_minor: Some(0),
            },
        )
        .unwrap();

        let csv_path = tmp.path().join("in.csv");
        std::fs::write(
            &csv_path,
            "Date,Description,Amount\n01/15/2026,Shop,-50.00\n",
        )
        .unwrap();

        let result = csv_import_with_snapshot(
            &mut conn,
            &ledger.id,
            &account.id,
            csv_path.to_str().unwrap(),
            "MDY",
            &snapshot_dir,
        )
        .unwrap();
        assert_eq!(result.imported_count, 1);

        // Snapshot file must exist — proves the backup ran.
        let backups = list_backups(&snapshot_dir);
        assert_eq!(
            backups.len(),
            1,
            "expected exactly one snapshot, got {:?}",
            backups
        );
    }

    #[test]
    fn test_csv_import_snapshot_captures_pre_import_state() {
        // Rigorous ordering check: the snapshot must be taken BEFORE the import,
        // so the snapshot must not contain the imported transaction.
        let tmp = tempfile::tempdir().unwrap();
        let db_path = tmp.path().join("app.sqlite3");
        let snapshot_dir = tmp.path().join("snapshots");
        let staging = tmp.path().join("staging");
        let restored_db = tmp.path().join("restored.sqlite3");

        let mut conn = open_file_conn(&db_path);
        let ledger = create_ledger(
            &mut conn,
            CreateLedgerInput {
                name: "Main".into(),
                description: None,
                currency: None,
                date_format: None,
                number_format: None,
            },
        )
        .unwrap();
        let account = create_account(
            &mut conn,
            &ledger.id,
            CreateAccountInput {
                name: "Checking".into(),
                account_type: "cash".into(),
                transfer_category_id: None,
                opening_balance_minor: Some(0),
            },
        )
        .unwrap();

        let csv_path = tmp.path().join("in.csv");
        std::fs::write(
            &csv_path,
            "Date,Description,Amount\n01/15/2026,PostImportPayee,-50.00\n",
        )
        .unwrap();

        csv_import_with_snapshot(
            &mut conn,
            &ledger.id,
            &account.id,
            csv_path.to_str().unwrap(),
            "MDY",
            &snapshot_dir,
        )
        .unwrap();
        drop(conn);

        let backup_path = list_backups(&snapshot_dir)
            .into_iter()
            .next()
            .expect("snapshot must exist");

        // Extract the snapshot's sqlite payload into a fresh target file and
        // open it. We don't use the production `restore_backup` here because
        // that variant writes to the real user-profile db path.
        std::fs::create_dir_all(&staging).unwrap();
        let extracted = staging.join("firebudget.sqlite3");
        {
            let file = std::fs::File::open(&backup_path).unwrap();
            let mut archive = zip::ZipArchive::new(file).unwrap();
            let mut db_file = archive.by_name("firebudget.sqlite3").unwrap();
            let mut out = std::fs::File::create(&extracted).unwrap();
            std::io::copy(&mut db_file, &mut out).unwrap();
        }
        std::fs::copy(&extracted, &restored_db).unwrap();
        let restored = open_connection(&restored_db).unwrap();

        let count: i64 = restored
            .query_row(
                "SELECT COUNT(*) FROM transactions WHERE payee = 'PostImportPayee'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(
            count, 0,
            "snapshot was taken after the import — ordering is wrong"
        );
    }

    #[test]
    fn test_ynab_import_with_snapshot_writes_backup_before_mutation() {
        let tmp = tempfile::tempdir().unwrap();
        let db_path = tmp.path().join("app.sqlite3");
        let snapshot_dir = tmp.path().join("snapshots");

        let mut conn = open_file_conn(&db_path);
        let ledger = create_ledger_for_setup(
            &mut conn,
            CreateLedgerInput {
                name: "Main".into(),
                description: None,
                currency: None,
                date_format: None,
                number_format: None,
            },
            LedgerSetupMethod::Ynab,
        )
        .unwrap();

        let data = YnabImportData {
            category_groups: vec!["Monthly".into()],
            categories: {
                let mut m = HashMap::new();
                m.insert("Monthly".into(), vec!["Groceries".into()]);
                m
            },
            accounts: vec![YnabAccountConfig {
                name: "Checking".into(),
                detected_type: "cash".into(),
                transfer_category_key: None,
            }],
            transactions: vec![YnabTransaction {
                row_number: 1,
                account: "Checking".into(),
                date: "2026-01-15".into(),
                payee: "Store".into(),
                category_group: Some("Monthly".into()),
                category: Some("Groceries".into()),
                memo: None,
                amount_minor: -5000,
                is_transfer: false,
                is_starting_balance: false,
                is_inflow: false,
                transfer_to_account: None,
            }],
            starting_balances: vec![],
            transfer_pairs: vec![],
            unmatched_transfers: vec![],
            budgets: vec![],
        };

        let result = ynab_import_with_snapshot(&mut conn, &ledger.id, data, &snapshot_dir).unwrap();
        assert!(result.success, "errors: {:?}", result.errors);

        let backups = list_backups(&snapshot_dir);
        assert_eq!(backups.len(), 1);
    }

    fn pending_ledger(conn: &mut Connection) -> String {
        create_ledger_for_setup(
            conn,
            CreateLedgerInput {
                name: "Pending".into(),
                description: None,
                currency: None,
                date_format: None,
                number_format: None,
            },
            LedgerSetupMethod::Ynab,
        )
        .unwrap()
        .id
    }

    #[test]
    fn ready_ledgers_are_not_eligible_for_ynab_import() {
        let mut conn = crate::db::connection::open_test_connection();
        let ledger = create_ledger(
            &mut conn,
            CreateLedgerInput {
                name: "Ready".into(),
                description: None,
                currency: None,
                date_format: None,
                number_format: None,
            },
        )
        .unwrap();

        assert!(verify_ynab_import_eligibility(&conn, &ledger.id).is_err());
    }

    #[test]
    fn pending_ledgers_with_forbidden_footprints_are_not_eligible() {
        for footprint in ["accounts", "category_groups", "categories", "budgets"] {
            let mut conn = crate::db::connection::open_test_connection();
            let ledger_id = pending_ledger(&mut conn);
            let system_group_id: String = conn
                .query_row(
                    "SELECT id FROM category_groups WHERE ledger_id = ?1 AND is_system_category_group = 1",
                    [&ledger_id],
                    |row| row.get(0),
                )
                .unwrap();
            let system_category_id: String = conn
                .query_row(
                    "SELECT id FROM categories WHERE ledger_id = ?1 AND is_system_category = 1 LIMIT 1",
                    [&ledger_id],
                    |row| row.get(0),
                )
                .unwrap();

            match footprint {
                "accounts" => conn.execute(
                    "INSERT INTO accounts (id, ledger_id, name, account_type, created_at, updated_at)
                     VALUES ('account', ?1, 'Checking', 'cash', 'now', 'now')",
                    [&ledger_id],
                ),
                "category_groups" => conn.execute(
                    "INSERT INTO category_groups
                        (id, ledger_id, name, is_system_category_group, created_at, updated_at)
                     VALUES ('group', ?1, 'Imported', 0, 'now', 'now')",
                    [&ledger_id],
                ),
                "categories" => conn.execute(
                    "INSERT INTO categories
                        (id, ledger_id, group_id, name, is_system_category, created_at, updated_at)
                     VALUES ('category', ?1, ?2, 'Imported', 0, 'now', 'now')",
                    rusqlite::params![ledger_id, system_group_id],
                ),
                "budgets" => conn.execute(
                    "INSERT INTO budgets
                        (id, ledger_id, category_id, year, month, created_at, updated_at)
                     VALUES ('budget', ?1, ?2, 2026, 8, 'now', 'now')",
                    rusqlite::params![ledger_id, system_category_id],
                ),
                _ => unreachable!(),
            }
            .unwrap();

            assert!(
                verify_ynab_import_eligibility(&conn, &ledger_id).is_err(),
                "{footprint} should make the pending ledger ineligible"
            );
        }
    }
}
