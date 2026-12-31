use std::collections::HashSet;
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

use chrono::{DateTime, Datelike, Duration, Utc};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::db::connection::{get_data_dir, get_db_path, open_connection};
use crate::domain::money;
use crate::errors::AppError;

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BackupKind {
    Manual,
    Automatic,
}

fn default_backup_kind() -> BackupKind {
    BackupKind::Manual
}

#[derive(Debug, Serialize)]
pub struct BackupResult {
    pub path: String,
    pub size_bytes: u64,
}

#[derive(Debug, Serialize)]
pub struct BackupInfo {
    pub path: String,
    pub ledger_name: String,
    pub created_at: String,
    pub app_version: String,
    pub size_bytes: u64,
    pub kind: BackupKind,
}

#[derive(Debug, Serialize, Deserialize)]
struct BackupManifest {
    app_version: String,
    schema_version: i64,
    created_at: String,
    ledger_name: String,
    checksum: String,
    #[serde(default = "default_backup_kind")]
    kind: BackupKind,
}

#[derive(Debug, Serialize, Deserialize)]
struct ExportManifest {
    app_version: String,
    exported_at: String,
    ledger_name: String,
}

const BACKUP_EXTENSION: &str = "firebudget-backup";
const SQLITE_FILENAME: &str = "firebudget.sqlite3";
const MANIFEST_FILENAME: &str = "manifest.json";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

fn backups_dir() -> Result<PathBuf, AppError> {
    let dir = get_data_dir()?.join("backups");
    fs::create_dir_all(&dir)
        .map_err(|e| AppError::StorageError(format!("Failed to create backups dir: {e}")))?;
    Ok(dir)
}

fn sha256_file(path: &Path) -> Result<String, AppError> {
    let mut file = fs::File::open(path)
        .map_err(|e| AppError::StorageError(format!("Failed to open file for checksum: {e}")))?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 8192];
    loop {
        let n = file
            .read(&mut buf)
            .map_err(|e| AppError::StorageError(format!("Read error during checksum: {e}")))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hex::encode(hasher.finalize()))
}

fn app_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

fn current_schema_version(conn: &Connection) -> Result<i64, AppError> {
    let version: i64 = conn
        .prepare("SELECT COALESCE(MAX(version), 0) FROM schema_migrations")?
        .query_row([], |row| row.get(0))?;
    Ok(version)
}

// ---------------------------------------------------------------------------
// 1. Create backup
// ---------------------------------------------------------------------------

pub fn create_backup(conn: &Connection, ledger_name: &str) -> Result<BackupResult, AppError> {
    let dir = backups_dir()?;
    create_backup_with_kind_at(conn, ledger_name, &dir, BackupKind::Manual)
}

/// Testable variant: writes a manual backup into an explicit directory.
/// Production code calls `create_backup`, which resolves the default user-profile path.
#[cfg(test)]
pub(crate) fn create_backup_at(
    conn: &Connection,
    ledger_name: &str,
    backup_dir: &Path,
) -> Result<BackupResult, AppError> {
    create_backup_with_kind_at(conn, ledger_name, backup_dir, BackupKind::Manual)
}

/// Creates an automatic safety backup and runs best-effort tiered retention pruning.
pub(crate) fn create_safety_backup_at(
    conn: &Connection,
    ledger_name: &str,
    backup_dir: &Path,
) -> Result<BackupResult, AppError> {
    create_backup_with_kind_at(conn, ledger_name, backup_dir, BackupKind::Automatic)
}

pub(crate) fn create_backup_with_kind_at(
    conn: &Connection,
    ledger_name: &str,
    backup_dir: &Path,
    kind: BackupKind,
) -> Result<BackupResult, AppError> {
    fs::create_dir_all(backup_dir)
        .map_err(|e| AppError::StorageError(format!("Failed to create backup dir: {e}")))?;
    let timestamp = Utc::now().format("%Y%m%d_%H%M%S%3f");
    let backup_filename = format!("firebudget_{timestamp}.{BACKUP_EXTENSION}");
    let backup_path = backup_dir.join(&backup_filename);

    // VACUUM INTO a temp file to get a clean copy of the database
    let temp_dir = tempdir_in(backup_dir)?;
    let temp_db = temp_dir.join(SQLITE_FILENAME);

    conn.execute(
        "VACUUM INTO ?1",
        rusqlite::params![temp_db.to_string_lossy().to_string()],
    )
    .map_err(|e| AppError::StorageError(format!("VACUUM INTO failed: {e}")))?;

    // Compute SHA-256 of the vacuumed database
    let checksum = sha256_file(&temp_db)?;

    let schema_version = current_schema_version(conn)?;

    let manifest = BackupManifest {
        app_version: app_version(),
        schema_version,
        created_at: Utc::now().to_rfc3339(),
        ledger_name: ledger_name.to_string(),
        checksum,
        kind,
    };

    let manifest_json = serde_json::to_string_pretty(&manifest)
        .map_err(|e| AppError::Internal(format!("Failed to serialize manifest: {e}")))?;

    // Build the zip archive
    let zip_file = fs::File::create(&backup_path)
        .map_err(|e| AppError::StorageError(format!("Failed to create backup file: {e}")))?;
    let mut zip_writer = zip::ZipWriter::new(zip_file);

    let options = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated);

    // Add manifest.json
    zip_writer
        .start_file(MANIFEST_FILENAME, options)
        .map_err(|e| AppError::StorageError(format!("Zip error (manifest): {e}")))?;
    zip_writer
        .write_all(manifest_json.as_bytes())
        .map_err(|e| AppError::StorageError(format!("Zip write error (manifest): {e}")))?;

    // Add the SQLite file
    zip_writer
        .start_file(SQLITE_FILENAME, options)
        .map_err(|e| AppError::StorageError(format!("Zip error (db): {e}")))?;
    let db_bytes = fs::read(&temp_db)
        .map_err(|e| AppError::StorageError(format!("Failed to read temp db: {e}")))?;
    zip_writer
        .write_all(&db_bytes)
        .map_err(|e| AppError::StorageError(format!("Zip write error (db): {e}")))?;

    zip_writer
        .finish()
        .map_err(|e| AppError::StorageError(format!("Zip finish error: {e}")))?;

    // Cleanup temp directory
    let _ = fs::remove_dir_all(&temp_dir);

    let size_bytes = fs::metadata(&backup_path).map(|m| m.len()).unwrap_or(0);

    if kind == BackupKind::Automatic {
        let _ = prune_automatic_backups_in(backup_dir, Utc::now(), Some(&backup_path));
    }

    Ok(BackupResult {
        path: backup_path.to_string_lossy().to_string(),
        size_bytes,
    })
}

const AUTO_BACKUP_KEEP_RECENT: usize = 5;
const AUTO_BACKUP_DAILY_DAYS: i64 = 7;
const AUTO_BACKUP_WEEKLY_DAYS: i64 = 28;
const AUTO_BACKUP_MONTHLY_DAYS: i64 = 90;

/// Prunes automatic safety backups in `backup_dir` using tiered retention:
/// - Always keep `protected_path` (if provided) and the 5 newest automatic backups.
/// - Age <= 7 days: keep 1 (newest) per UTC calendar day.
/// - Age 8..=28 days: keep 1 (newest) per ISO week.
/// - Age 29..=90 days: keep 1 (newest) per calendar month.
/// - Older than 90 days: prune.
/// Manual backups (including legacy backups without a `kind` field) are never pruned.
pub(crate) fn prune_automatic_backups_in(
    backup_dir: &Path,
    now: DateTime<Utc>,
    protected_path: Option<&Path>,
) -> Result<usize, AppError> {
    let entries = fs::read_dir(backup_dir)
        .map_err(|e| AppError::StorageError(format!("Failed to read backups dir: {e}")))?;

    let protected_canon = protected_path.and_then(|p| fs::canonicalize(p).ok());

    let mut auto_backups: Vec<(DateTime<Utc>, PathBuf)> = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        let ext = path.extension().and_then(|e| e.to_str()).unwrap_or_default();
        if ext != BACKUP_EXTENSION {
            continue;
        }
        let Ok(manifest) = read_manifest_from_zip(&path) else {
            continue;
        };
        if manifest.kind != BackupKind::Automatic {
            continue;
        }
        let Ok(parsed) = DateTime::parse_from_rfc3339(&manifest.created_at) else {
            // Keep backups with unparseable timestamps rather than risking data loss.
            continue;
        };
        auto_backups.push((parsed.with_timezone(&Utc), path));
    }

    // Sort newest first; break timestamp ties deterministically by path descending.
    auto_backups.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.cmp(&a.1)));

    let mut kept_days: HashSet<chrono::NaiveDate> = HashSet::new();
    let mut kept_weeks: HashSet<(i32, u32)> = HashSet::new();
    let mut kept_months: HashSet<(i32, u32)> = HashSet::new();
    let mut deleted = 0usize;

    for (idx, (ts, path)) in auto_backups.into_iter().enumerate() {
        let is_protected = protected_path.is_some_and(|p| p == path)
            || protected_canon
                .as_ref()
                .is_some_and(|pc| fs::canonicalize(&path).ok().as_ref() == Some(pc));

        let age = now.signed_duration_since(ts);
        let mut keep = is_protected || idx < AUTO_BACKUP_KEEP_RECENT;

        if age <= Duration::days(AUTO_BACKUP_DAILY_DAYS) {
            if kept_days.insert(ts.date_naive()) {
                keep = true;
            }
        } else if age <= Duration::days(AUTO_BACKUP_WEEKLY_DAYS) {
            let iso = ts.iso_week();
            if kept_weeks.insert((iso.year(), iso.week())) {
                keep = true;
            }
        } else if age <= Duration::days(AUTO_BACKUP_MONTHLY_DAYS) {
            if kept_months.insert((ts.year(), ts.month())) {
                keep = true;
            }
        }

        if !keep && fs::remove_file(&path).is_ok() {
            deleted += 1;
        }
    }

    Ok(deleted)
}

pub fn delete_backup(backup_path: &str) -> Result<(), AppError> {
    let dir = backups_dir()?;
    delete_backup_in(backup_path, &dir)
}

pub(crate) fn delete_backup_in(backup_path: &str, backup_dir: &Path) -> Result<(), AppError> {
    let target = Path::new(backup_path);
    if !target.exists() {
        return Err(AppError::not_found(format!(
            "Backup file not found: {backup_path}"
        )));
    }

    let ext = target
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or_default();
    if ext != BACKUP_EXTENSION {
        return Err(AppError::validation(
            "Only FireBudget backup files can be deleted".to_string(),
        ));
    }

    let canonical_dir = fs::canonicalize(backup_dir)
        .map_err(|e| AppError::StorageError(format!("Failed to resolve backups dir: {e}")))?;
    let canonical_target = fs::canonicalize(target)
        .map_err(|e| AppError::StorageError(format!("Failed to resolve backup path: {e}")))?;

    if canonical_target.parent() != Some(canonical_dir.as_path()) {
        return Err(AppError::validation(
            "Backup path must be inside the backups directory".to_string(),
        ));
    }

    fs::remove_file(&canonical_target)
        .map_err(|e| AppError::StorageError(format!("Failed to delete backup: {e}")))?;
    Ok(())
}

/// Create a temp directory inside `parent`. Returns the path.
fn tempdir_in(parent: &Path) -> Result<PathBuf, AppError> {
    let name = format!("_tmp_backup_{}", uuid::Uuid::new_v4());
    let p = parent.join(name);
    fs::create_dir_all(&p)
        .map_err(|e| AppError::StorageError(format!("Failed to create temp dir: {e}")))?;
    Ok(p)
}

fn sqlite_sidecar_paths(db_path: &Path) -> Vec<PathBuf> {
    let db = db_path.to_string_lossy();
    vec![
        PathBuf::from(format!("{db}-wal")),
        PathBuf::from(format!("{db}-shm")),
        PathBuf::from(format!("{db}-journal")),
    ]
}

fn remove_file_if_exists(path: &Path) -> Result<(), AppError> {
    if !path.exists() {
        return Ok(());
    }

    fs::remove_file(path)
        .map_err(|e| AppError::StorageError(format!("Failed to remove {}: {e}", path.display())))
}

fn recover_database_after_restore_failure(
    conn: &mut Connection,
    target_db_path: &Path,
    rollback_db: &Path,
) {
    let _ = remove_file_if_exists(target_db_path);
    if rollback_db.exists() {
        let _ = fs::rename(rollback_db, target_db_path);
    }
    if let Ok(previous_conn) = open_connection(target_db_path) {
        *conn = previous_conn;
    }
}

// ---------------------------------------------------------------------------
// 2. List backups
// ---------------------------------------------------------------------------

pub fn list_backups() -> Result<Vec<BackupInfo>, AppError> {
    let dir = backups_dir()?;
    list_backups_in(&dir)
}

fn list_backups_in(backup_dir: &Path) -> Result<Vec<BackupInfo>, AppError> {
    let mut results: Vec<BackupInfo> = Vec::new();

    let entries = fs::read_dir(backup_dir)
        .map_err(|e| AppError::StorageError(format!("Failed to read backups dir: {e}")))?;

    for entry in entries {
        let entry = match entry {
            Ok(e) => e,
            Err(_) => continue,
        };
        let path = entry.path();
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or_default();
        if ext != BACKUP_EXTENSION {
            continue;
        }

        // Try to read manifest from the zip
        match read_manifest_from_zip(&path) {
            Ok(manifest) => {
                let size_bytes = fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
                results.push(BackupInfo {
                    path: path.to_string_lossy().to_string(),
                    ledger_name: manifest.ledger_name,
                    created_at: manifest.created_at,
                    app_version: manifest.app_version,
                    size_bytes,
                    kind: manifest.kind,
                });
            }
            Err(_) => {
                // Skip corrupt/unreadable backup files
                continue;
            }
        }
    }

    // Sort by created_at descending (newest first)
    results.sort_by(|a, b| b.created_at.cmp(&a.created_at));

    Ok(results)
}

fn read_manifest_from_zip(path: &Path) -> Result<BackupManifest, AppError> {
    let file = fs::File::open(path)
        .map_err(|e| AppError::StorageError(format!("Failed to open backup: {e}")))?;
    let mut archive = zip::ZipArchive::new(file)
        .map_err(|e| AppError::StorageError(format!("Invalid zip archive: {e}")))?;

    let mut manifest_file = archive
        .by_name(MANIFEST_FILENAME)
        .map_err(|_| AppError::StorageError("Backup missing manifest.json".to_string()))?;

    let mut contents = String::new();
    manifest_file
        .read_to_string(&mut contents)
        .map_err(|e| AppError::StorageError(format!("Failed to read manifest: {e}")))?;

    let manifest: BackupManifest = serde_json::from_str(&contents)
        .map_err(|e| AppError::StorageError(format!("Invalid manifest JSON: {e}")))?;

    Ok(manifest)
}

// ---------------------------------------------------------------------------
// 3. Restore backup
// ---------------------------------------------------------------------------

pub fn restore_backup(conn: &mut Connection, backup_path: &str) -> Result<(), AppError> {
    let data_dir = get_data_dir()?;
    let db_path = get_db_path()?;
    restore_backup_into(conn, backup_path, &data_dir, &db_path)
}

fn restore_backup_into(
    conn: &mut Connection,
    backup_path: &str,
    staging_dir: &Path,
    target_db_path: &Path,
) -> Result<(), AppError> {
    let zip_path = Path::new(backup_path);
    if !zip_path.exists() {
        return Err(AppError::not_found(format!(
            "Backup file not found: {backup_path}"
        )));
    }

    // Open the zip and validate manifest
    let manifest = read_manifest_from_zip(zip_path)?;

    // Extract the SQLite file to a temp location
    fs::create_dir_all(staging_dir)
        .map_err(|e| AppError::StorageError(format!("Failed to create staging dir: {e}")))?;
    let temp_dir = tempdir_in(staging_dir)?;
    let temp_db_path = temp_dir.join(SQLITE_FILENAME);

    {
        let file = fs::File::open(zip_path)
            .map_err(|e| AppError::StorageError(format!("Failed to open backup: {e}")))?;
        let mut archive = zip::ZipArchive::new(file)
            .map_err(|e| AppError::StorageError(format!("Invalid zip archive: {e}")))?;

        let mut db_file = archive
            .by_name(SQLITE_FILENAME)
            .map_err(|_| AppError::StorageError("Backup missing database file".to_string()))?;

        let mut out = fs::File::create(&temp_db_path)
            .map_err(|e| AppError::StorageError(format!("Failed to create temp file: {e}")))?;

        std::io::copy(&mut db_file, &mut out)
            .map_err(|e| AppError::StorageError(format!("Failed to extract database: {e}")))?;
    }

    // Verify checksum
    let actual_checksum = sha256_file(&temp_db_path)?;
    if actual_checksum != manifest.checksum {
        let _ = fs::remove_dir_all(&temp_dir);
        return Err(AppError::StorageError(format!(
            "Checksum mismatch: expected {}, got {}",
            manifest.checksum, actual_checksum
        )));
    }

    // Validate the extracted file is a usable SQLite database
    {
        let test_conn = Connection::open(&temp_db_path)
            .map_err(|e| AppError::StorageError(format!("Invalid database in backup: {e}")))?;
        test_conn
            .execute_batch("SELECT 1 FROM ledgers LIMIT 1")
            .map_err(|_| {
                AppError::StorageError(
                    "Backup database does not contain FireBudget data".to_string(),
                )
            })?;
    }

    // Prepare the restored database beside the target before touching the live
    // database. Once the live connection is closed, keep the old database as a
    // rollback candidate until the restored database reopens successfully.
    let target_parent = target_db_path.parent().ok_or_else(|| {
        AppError::StorageError(format!(
            "Database path has no parent: {}",
            target_db_path.display()
        ))
    })?;
    fs::create_dir_all(target_parent)
        .map_err(|e| AppError::StorageError(format!("Failed to create db parent dir: {e}")))?;

    let restore_id = uuid::Uuid::new_v4();
    let restore_candidate = target_parent.join(format!("_tmp_restore_{restore_id}.sqlite3"));
    let rollback_db = target_parent.join(format!("_tmp_restore_{restore_id}.previous"));
    fs::copy(&temp_db_path, &restore_candidate)
        .map_err(|e| AppError::StorageError(format!("Failed to prepare restored database: {e}")))?;

    // Upgrade the candidate before it replaces the live database. This keeps
    // restores from older app versions immediately usable without requiring a
    // restart to run newly-added migrations.
    {
        let candidate_conn = open_connection(&restore_candidate).map_err(|e| {
            AppError::StorageError(format!("Failed to open restored database: {e}"))
        })?;
        crate::db::migrations::run_all(&candidate_conn).map_err(|e| {
            AppError::StorageError(format!("Failed to migrate restored database: {e}"))
        })?;
    }

    let placeholder = Connection::open_in_memory()
        .map_err(|e| AppError::StorageError(format!("Failed to open temporary connection: {e}")))?;
    let old_conn = std::mem::replace(conn, placeholder);
    drop(old_conn);

    if target_db_path.exists() {
        fs::rename(target_db_path, &rollback_db).map_err(|e| {
            AppError::StorageError(format!("Failed to move current database aside: {e}"))
        })?;
    }

    for sidecar in sqlite_sidecar_paths(target_db_path) {
        if let Err(err) = remove_file_if_exists(&sidecar) {
            recover_database_after_restore_failure(conn, target_db_path, &rollback_db);
            return Err(err);
        }
    }

    if let Err(err) = fs::rename(&restore_candidate, target_db_path)
        .or_else(|_| fs::copy(&restore_candidate, target_db_path).map(|_| ()))
        .map_err(|e| AppError::StorageError(format!("Failed to replace database: {e}")))
    {
        recover_database_after_restore_failure(conn, target_db_path, &rollback_db);
        return Err(err);
    }

    // Cleanup temp
    let _ = fs::remove_dir_all(&temp_dir);

    // Reopen connection
    match open_connection(target_db_path) {
        Ok(restored_conn) => {
            *conn = restored_conn;
            let _ = remove_file_if_exists(&rollback_db);
            let _ = remove_file_if_exists(&restore_candidate);
        }
        Err(err) => {
            recover_database_after_restore_failure(conn, target_db_path, &rollback_db);
            let _ = remove_file_if_exists(&restore_candidate);
            return Err(AppError::StorageError(format!(
                "Failed to reopen restored database: {err}"
            )));
        }
    }

    Ok(())
}

// ---------------------------------------------------------------------------
// 4. Export data (CSV)
// ---------------------------------------------------------------------------

pub fn export_data(
    conn: &Connection,
    ledger_id: &str,
    export_dir: &str,
) -> Result<String, AppError> {
    let export_path = Path::new(export_dir);
    fs::create_dir_all(export_path)
        .map_err(|e| AppError::StorageError(format!("Failed to create export dir: {e}")))?;

    // Verify ledger exists and get the name
    let ledger_name: String = conn
        .prepare("SELECT name FROM ledgers WHERE id = ?1")?
        .query_row([ledger_id], |row| row.get(0))
        .map_err(|_| AppError::not_found(format!("Ledger not found: {ledger_id}")))?;

    let timestamp = Utc::now().format("%Y%m%d_%H%M%S");
    let zip_filename = format!("firebudget_export_{timestamp}.zip");
    let zip_path = export_path.join(&zip_filename);

    let zip_file = fs::File::create(&zip_path)
        .map_err(|e| AppError::StorageError(format!("Failed to create export file: {e}")))?;
    let mut zip_writer = zip::ZipWriter::new(zip_file);
    let options = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated);

    // manifest.json
    let manifest = ExportManifest {
        app_version: app_version(),
        exported_at: Utc::now().to_rfc3339(),
        ledger_name: ledger_name.clone(),
    };
    let manifest_json = serde_json::to_string_pretty(&manifest)
        .map_err(|e| AppError::Internal(format!("Failed to serialize manifest: {e}")))?;
    zip_writer
        .start_file(MANIFEST_FILENAME, options)
        .map_err(|e| AppError::StorageError(format!("Zip error: {e}")))?;
    zip_writer
        .write_all(manifest_json.as_bytes())
        .map_err(|e| AppError::StorageError(format!("Zip write error: {e}")))?;

    // accounts.csv
    zip_writer
        .start_file("accounts.csv", options)
        .map_err(|e| AppError::StorageError(format!("Zip error: {e}")))?;
    let accounts_csv = export_accounts_csv(conn, ledger_id)?;
    zip_writer
        .write_all(accounts_csv.as_bytes())
        .map_err(|e| AppError::StorageError(format!("Zip write error: {e}")))?;

    // categories.csv
    zip_writer
        .start_file("categories.csv", options)
        .map_err(|e| AppError::StorageError(format!("Zip error: {e}")))?;
    let categories_csv = export_categories_csv(conn, ledger_id)?;
    zip_writer
        .write_all(categories_csv.as_bytes())
        .map_err(|e| AppError::StorageError(format!("Zip write error: {e}")))?;

    // transactions.csv
    zip_writer
        .start_file("transactions.csv", options)
        .map_err(|e| AppError::StorageError(format!("Zip error: {e}")))?;
    let transactions_csv = export_transactions_csv(conn, ledger_id)?;
    zip_writer
        .write_all(transactions_csv.as_bytes())
        .map_err(|e| AppError::StorageError(format!("Zip write error: {e}")))?;

    // Loan-interest tables are exported separately so generated charges remain
    // auditable: the CSV contains rate history and calculation breakdowns
    // instead of only the resulting transaction.
    for (filename, csv) in [
        (
            "loan_interest_settings.csv",
            export_loan_interest_settings_csv(conn, ledger_id)?,
        ),
        (
            "loan_interest_rates.csv",
            export_loan_interest_rates_csv(conn, ledger_id)?,
        ),
        (
            "loan_interest_postings.csv",
            export_loan_interest_postings_csv(conn, ledger_id)?,
        ),
    ] {
        zip_writer
            .start_file(filename, options)
            .map_err(|e| AppError::StorageError(format!("Zip error ({filename}): {e}")))?;
        zip_writer
            .write_all(csv.as_bytes())
            .map_err(|e| AppError::StorageError(format!("Zip write error ({filename}): {e}")))?;
    }

    // budget_rows.csv
    zip_writer
        .start_file("budget_rows.csv", options)
        .map_err(|e| AppError::StorageError(format!("Zip error: {e}")))?;
    let budget_rows_csv = export_budget_rows_csv(conn, ledger_id)?;
    zip_writer
        .write_all(budget_rows_csv.as_bytes())
        .map_err(|e| AppError::StorageError(format!("Zip write error: {e}")))?;

    zip_writer
        .finish()
        .map_err(|e| AppError::StorageError(format!("Zip finish error: {e}")))?;

    Ok(zip_path.to_string_lossy().to_string())
}

// ---------------------------------------------------------------------------
// 4b. User-facing transaction CSV export
// ---------------------------------------------------------------------------

/// Write a standalone `transactions.csv` for the given ledger into `export_dir`.
/// Returns the absolute path of the created file. This is the user-facing CSV
/// the spec distinguishes from the full support/debug zip.
pub fn export_transactions_csv_file(
    conn: &Connection,
    ledger_id: &str,
    export_dir: &str,
) -> Result<String, AppError> {
    let export_path = Path::new(export_dir);
    fs::create_dir_all(export_path)
        .map_err(|e| AppError::StorageError(format!("Failed to create export dir: {e}")))?;

    // Verify ledger exists so we don't silently export an empty file for a bad id.
    conn.prepare("SELECT 1 FROM ledgers WHERE id = ?1")?
        .query_row([ledger_id], |_| Ok(()))
        .map_err(|_| AppError::not_found(format!("Ledger not found: {ledger_id}")))?;

    let csv = export_transactions_csv(conn, ledger_id)?;

    let timestamp = Utc::now().format("%Y%m%d_%H%M%S");
    let filename = format!("firebudget_transactions_{timestamp}.csv");
    let file_path = export_path.join(&filename);

    fs::write(&file_path, csv.as_bytes())
        .map_err(|e| AppError::StorageError(format!("Failed to write CSV: {e}")))?;

    Ok(file_path.to_string_lossy().to_string())
}

// ---------------------------------------------------------------------------
// CSV generators (use the csv crate for proper escaping)
// ---------------------------------------------------------------------------

fn export_accounts_csv(conn: &Connection, ledger_id: &str) -> Result<String, AppError> {
    let minor_unit = ledger_minor_unit(conn, ledger_id)?;
    let mut wtr = csv::Writer::from_writer(Vec::new());
    wtr.write_record(["id", "name", "account_type", "closed_at", "balance"])
        .map_err(|e| AppError::Internal(format!("CSV error: {e}")))?;

    let mut stmt = conn.prepare(
        "SELECT a.id, a.name, a.account_type, a.closed_at,
                COALESCE(
                    (SELECT t.running_balance_minor FROM transactions t
                     WHERE t.account_id = a.id
                     ORDER BY t.date DESC, t.created_at DESC LIMIT 1),
                    0
                ) AS balance_minor
         FROM accounts a
         WHERE a.ledger_id = ?1
         ORDER BY a.name",
    )?;

    let rows = stmt.query_map([ledger_id], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
            row.get::<_, Option<String>>(3)?,
            row.get::<_, i64>(4)?,
        ))
    })?;

    for row in rows {
        let (id, name, account_type, closed_at, balance_minor) = row?;
        let balance = format_minor_units(balance_minor, minor_unit);
        wtr.write_record(&[
            id,
            name,
            account_type,
            closed_at.unwrap_or_default(),
            balance,
        ])
        .map_err(|e| AppError::Internal(format!("CSV error: {e}")))?;
    }

    let data = wtr
        .into_inner()
        .map_err(|e| AppError::Internal(format!("CSV flush error: {e}")))?;
    Ok(String::from_utf8(data).unwrap_or_default())
}

fn export_categories_csv(conn: &Connection, ledger_id: &str) -> Result<String, AppError> {
    let mut wtr = csv::Writer::from_writer(Vec::new());
    wtr.write_record(["id", "group_name", "name", "sort_order", "is_hidden"])
        .map_err(|e| AppError::Internal(format!("CSV error: {e}")))?;

    let mut stmt = conn.prepare(
        "SELECT c.id, cg.name, c.name, c.sort_order, c.is_hidden
         FROM categories c
         JOIN category_groups cg ON cg.id = c.group_id
         WHERE c.ledger_id = ?1
         ORDER BY cg.sort_order, c.sort_order",
    )?;

    let rows = stmt.query_map([ledger_id], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
            row.get::<_, i64>(3)?,
            row.get::<_, bool>(4)?,
        ))
    })?;

    for row in rows {
        let (id, group_name, name, sort_order, is_hidden) = row?;
        wtr.write_record(&[
            id,
            group_name,
            name,
            sort_order.to_string(),
            is_hidden.to_string(),
        ])
        .map_err(|e| AppError::Internal(format!("CSV error: {e}")))?;
    }

    let data = wtr
        .into_inner()
        .map_err(|e| AppError::Internal(format!("CSV flush error: {e}")))?;
    Ok(String::from_utf8(data).unwrap_or_default())
}

fn export_transactions_csv(conn: &Connection, ledger_id: &str) -> Result<String, AppError> {
    let minor_unit = ledger_minor_unit(conn, ledger_id)?;
    let mut wtr = csv::Writer::from_writer(Vec::new());
    wtr.write_record([
        "id",
        "date",
        "account_name",
        "payee",
        "category_name",
        "amount",
        "memo",
    ])
    .map_err(|e| AppError::Internal(format!("CSV error: {e}")))?;

    let mut stmt = conn.prepare(
        "SELECT t.id, t.date, a.name, t.payee,
                COALESCE(c.name, ''),
                t.amount_minor,
                COALESCE(t.memo, '')
         FROM transactions t
         JOIN accounts a ON a.id = t.account_id
         LEFT JOIN categories c ON c.id = t.category_id
         WHERE t.ledger_id = ?1
         ORDER BY t.date, t.created_at",
    )?;

    let rows = stmt.query_map([ledger_id], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
            row.get::<_, String>(3)?,
            row.get::<_, String>(4)?,
            row.get::<_, i64>(5)?,
            row.get::<_, String>(6)?,
        ))
    })?;

    for row in rows {
        let (id, date, account_name, payee, category_name, amount_minor, memo) = row?;
        let amount = format_minor_units(amount_minor, minor_unit);
        wtr.write_record(&[id, date, account_name, payee, category_name, amount, memo])
            .map_err(|e| AppError::Internal(format!("CSV error: {e}")))?;
    }

    let data = wtr
        .into_inner()
        .map_err(|e| AppError::Internal(format!("CSV flush error: {e}")))?;
    Ok(String::from_utf8(data).unwrap_or_default())
}

fn export_loan_interest_settings_csv(
    conn: &Connection,
    ledger_id: &str,
) -> Result<String, AppError> {
    let mut wtr = csv::Writer::from_writer(Vec::new());
    wtr.write_record([
        "account_id",
        "method",
        "accrual_start_date",
        "payee",
        "enabled",
        "created_at",
        "updated_at",
    ])
    .map_err(|e| AppError::Internal(format!("CSV error: {e}")))?;
    let mut stmt = conn.prepare("SELECT account_id, method, accrual_start_date, payee, enabled, created_at, updated_at FROM loan_interest_settings WHERE ledger_id = ?1 ORDER BY account_id")?;
    let rows = stmt.query_map([ledger_id], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
            row.get::<_, String>(3)?,
            row.get::<_, i64>(4)?,
            row.get::<_, String>(5)?,
            row.get::<_, String>(6)?,
        ))
    })?;
    for row in rows {
        let (account_id, method, start, payee, enabled, created, updated) = row?;
        wtr.write_record([
            account_id,
            method,
            start,
            payee,
            (enabled != 0).to_string(),
            created,
            updated,
        ])
        .map_err(|e| AppError::Internal(format!("CSV error: {e}")))?;
    }
    let data = wtr
        .into_inner()
        .map_err(|e| AppError::Internal(format!("CSV flush error: {e}")))?;
    Ok(String::from_utf8(data).unwrap_or_default())
}

fn export_loan_interest_rates_csv(conn: &Connection, ledger_id: &str) -> Result<String, AppError> {
    let mut wtr = csv::Writer::from_writer(Vec::new());
    wtr.write_record([
        "account_id",
        "effective_date",
        "annual_rate_micropct",
        "created_at",
        "updated_at",
    ])
    .map_err(|e| AppError::Internal(format!("CSV error: {e}")))?;
    let mut stmt = conn.prepare("SELECT r.account_id, r.effective_date, r.annual_rate_micropct, r.created_at, r.updated_at FROM loan_interest_rates r JOIN loan_interest_settings s ON s.account_id = r.account_id WHERE s.ledger_id = ?1 ORDER BY r.account_id, r.effective_date")?;
    let rows = stmt.query_map([ledger_id], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, i64>(2)?,
            row.get::<_, String>(3)?,
            row.get::<_, String>(4)?,
        ))
    })?;
    for row in rows {
        let (account_id, effective_date, rate, created, updated) = row?;
        wtr.write_record([
            account_id,
            effective_date,
            rate.to_string(),
            created,
            updated,
        ])
        .map_err(|e| AppError::Internal(format!("CSV error: {e}")))?;
    }
    let data = wtr
        .into_inner()
        .map_err(|e| AppError::Internal(format!("CSV flush error: {e}")))?;
    Ok(String::from_utf8(data).unwrap_or_default())
}

fn export_loan_interest_postings_csv(
    conn: &Connection,
    ledger_id: &str,
) -> Result<String, AppError> {
    let mut wtr = csv::Writer::from_writer(Vec::new());
    wtr.write_record([
        "id",
        "account_id",
        "year",
        "month",
        "period_start",
        "period_end",
        "opening_balance_minor",
        "interest_amount_minor",
        "calculation_version",
        "transaction_id",
        "calculation_json",
        "created_at",
        "updated_at",
    ])
    .map_err(|e| AppError::Internal(format!("CSV error: {e}")))?;
    let mut stmt = conn.prepare("SELECT id, account_id, year, month, period_start, period_end, opening_balance_minor, interest_amount_minor, calculation_version, COALESCE(transaction_id, ''), calculation_json, created_at, updated_at FROM loan_interest_postings WHERE ledger_id = ?1 ORDER BY account_id, year, month")?;
    let rows = stmt.query_map([ledger_id], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, i32>(2)?,
            row.get::<_, i32>(3)?,
            row.get::<_, String>(4)?,
            row.get::<_, String>(5)?,
            row.get::<_, i64>(6)?,
            row.get::<_, i64>(7)?,
            row.get::<_, i32>(8)?,
            row.get::<_, String>(9)?,
            row.get::<_, String>(10)?,
            row.get::<_, String>(11)?,
            row.get::<_, String>(12)?,
        ))
    })?;
    for row in rows {
        let (
            id,
            account_id,
            year,
            month,
            start,
            end,
            opening,
            interest,
            version,
            transaction_id,
            json,
            created,
            updated,
        ) = row?;
        wtr.write_record([
            id,
            account_id,
            year.to_string(),
            month.to_string(),
            start,
            end,
            opening.to_string(),
            interest.to_string(),
            version.to_string(),
            transaction_id,
            json,
            created,
            updated,
        ])
        .map_err(|e| AppError::Internal(format!("CSV error: {e}")))?;
    }
    let data = wtr
        .into_inner()
        .map_err(|e| AppError::Internal(format!("CSV flush error: {e}")))?;
    Ok(String::from_utf8(data).unwrap_or_default())
}

fn export_budget_rows_csv(conn: &Connection, ledger_id: &str) -> Result<String, AppError> {
    let minor_unit = ledger_minor_unit(conn, ledger_id)?;
    let mut wtr = csv::Writer::from_writer(Vec::new());
    wtr.write_record([
        "year",
        "month",
        "category_name",
        "budgeted",
        "activity",
        "available",
    ])
    .map_err(|e| AppError::Internal(format!("CSV error: {e}")))?;

    let mut stmt = conn.prepare(
        "SELECT b.year, b.month, c.name,
                b.budgeted_minor, b.activity_minor, b.available_minor
         FROM budgets b
         JOIN categories c ON c.id = b.category_id
         WHERE b.ledger_id = ?1
         ORDER BY b.year, b.month, c.name",
    )?;

    let rows = stmt.query_map([ledger_id], |row| {
        Ok((
            row.get::<_, i64>(0)?,
            row.get::<_, i64>(1)?,
            row.get::<_, String>(2)?,
            row.get::<_, i64>(3)?,
            row.get::<_, i64>(4)?,
            row.get::<_, i64>(5)?,
        ))
    })?;

    for row in rows {
        let (year, month, category_name, budgeted, activity, available) = row?;
        wtr.write_record(&[
            year.to_string(),
            month.to_string(),
            category_name,
            format_minor_units(budgeted, minor_unit),
            format_minor_units(activity, minor_unit),
            format_minor_units(available, minor_unit),
        ])
        .map_err(|e| AppError::Internal(format!("CSV error: {e}")))?;
    }

    let data = wtr
        .into_inner()
        .map_err(|e| AppError::Internal(format!("CSV flush error: {e}")))?;
    Ok(String::from_utf8(data).unwrap_or_default())
}

fn ledger_minor_unit(conn: &Connection, ledger_id: &str) -> Result<u32, AppError> {
    let currency: String = conn
        .prepare("SELECT currency FROM ledgers WHERE id = ?1")?
        .query_row([ledger_id], |row| row.get(0))
        .map_err(|_| AppError::not_found(format!("Ledger not found: {ledger_id}")))?;

    money::minor_unit_for(&currency)
}

fn format_minor_units(amount_minor: i64, minor_unit: u32) -> String {
    let negative = amount_minor < 0;
    let factor = 10_i64.pow(minor_unit);
    let absolute = amount_minor.unsigned_abs();
    let whole = absolute / factor as u64;
    let fraction = absolute % factor as u64;
    let sign = if negative { "-" } else { "" };

    if minor_unit == 0 {
        return format!("{sign}{whole}");
    }

    format!(
        "{sign}{whole}.{fraction:0width$}",
        width = minor_unit as usize,
    )
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::connection::open_test_connection;

    fn seed_test_data(conn: &Connection) -> String {
        let now = Utc::now().to_rfc3339();
        let ledger_id = "ledger-1";
        conn.execute(
            "INSERT INTO ledgers (id, name, currency, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5)",
            rusqlite::params![ledger_id, "Test Ledger", "USD", &now, &now],
        ).unwrap();

        conn.execute(
            "INSERT INTO category_groups (id, ledger_id, name, sort_order, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            rusqlite::params!["cg-1", ledger_id, "Fixed Expenses", 0, &now, &now],
        ).unwrap();

        conn.execute(
            "INSERT INTO categories (id, ledger_id, group_id, name, sort_order, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            rusqlite::params!["cat-1", ledger_id, "cg-1", "Rent", 0, &now, &now],
        ).unwrap();

        conn.execute(
            "INSERT INTO accounts (id, ledger_id, name, account_type, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            rusqlite::params!["acc-1", ledger_id, "Checking", "cash", &now, &now],
        ).unwrap();

        conn.execute(
            "INSERT INTO transactions (id, ledger_id, account_id, category_id, payee, amount_minor, date, running_balance_minor, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            rusqlite::params!["txn-1", ledger_id, "acc-1", "cat-1", "Landlord", -150000, "2026-01-15", -150000, &now, &now],
        ).unwrap();

        conn.execute(
            "INSERT INTO budgets (id, ledger_id, category_id, year, month, budgeted_minor, activity_minor, available_minor, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            rusqlite::params!["bud-1", ledger_id, "cat-1", 2026, 1, 150000, -150000, 0, &now, &now],
        ).unwrap();

        ledger_id.to_string()
    }

    #[test]
    fn test_format_minor_units() {
        assert_eq!(format_minor_units(12345, 2), "123.45");
        assert_eq!(format_minor_units(-12345, 2), "-123.45");
        assert_eq!(format_minor_units(0, 2), "0.00");
        assert_eq!(format_minor_units(5, 2), "0.05");
        assert_eq!(format_minor_units(-5, 2), "-0.05");
        assert_eq!(format_minor_units(1500, 0), "1500");
        assert_eq!(format_minor_units(12345, 3), "12.345");
    }

    #[test]
    fn test_export_accounts_csv() {
        let conn = open_test_connection();
        let ledger_id = seed_test_data(&conn);
        let csv = export_accounts_csv(&conn, &ledger_id).unwrap();
        assert!(csv.contains("id,name,account_type,closed_at,balance"));
        assert!(csv.contains("Checking"));
        assert!(csv.contains("-1500.00"));
    }

    #[test]
    fn test_export_categories_csv() {
        let conn = open_test_connection();
        let ledger_id = seed_test_data(&conn);
        let csv = export_categories_csv(&conn, &ledger_id).unwrap();
        assert!(csv.contains("id,group_name,name,sort_order,is_hidden"));
        assert!(csv.contains("Fixed Expenses"));
        assert!(csv.contains("Rent"));
    }

    #[test]
    fn test_export_transactions_csv() {
        let conn = open_test_connection();
        let ledger_id = seed_test_data(&conn);
        let csv = export_transactions_csv(&conn, &ledger_id).unwrap();
        assert!(csv.contains("id,date,account_name,payee,category_name,amount,memo"));
        assert!(csv.contains("Landlord"));
        assert!(csv.contains("-1500.00"));
    }

    #[test]
    fn test_export_budget_rows_csv() {
        let conn = open_test_connection();
        let ledger_id = seed_test_data(&conn);
        let csv = export_budget_rows_csv(&conn, &ledger_id).unwrap();
        assert!(csv.contains("year,month,category_name,budgeted,activity,available"));
        assert!(csv.contains("Rent"));
        assert!(csv.contains("1500.00"));
    }

    // ---- Backup round-trip helpers ---------------------------------------

    /// Open a file-backed connection so VACUUM INTO has a real source path.
    fn open_file_connection(path: &Path) -> Connection {
        let conn = open_connection(path).unwrap();
        crate::db::migrations::run_all(&conn).unwrap();
        conn
    }

    #[test]
    fn test_create_backup_and_list_roundtrip() {
        let tmp = tempfile::tempdir().unwrap();
        let source_db = tmp.path().join("source.sqlite3");
        let backup_dir = tmp.path().join("backups");

        let conn = open_file_connection(&source_db);
        let ledger_id = seed_test_data(&conn);
        let _ = ledger_id;

        let result = create_backup_at(&conn, "Test Ledger", &backup_dir).unwrap();
        assert!(result.size_bytes > 0);
        assert!(Path::new(&result.path).exists());

        let listed = list_backups_in(&backup_dir).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].ledger_name, "Test Ledger");
        assert!(listed[0].app_version.len() > 0);
    }

    #[test]
    fn test_restore_backup_into_roundtrip() {
        let tmp = tempfile::tempdir().unwrap();
        let source_db = tmp.path().join("source.sqlite3");
        let target_db = tmp.path().join("target.sqlite3");
        let backup_dir = tmp.path().join("backups");
        let staging = tmp.path().join("staging");

        // Seed source DB and take a backup.
        let source_conn = open_file_connection(&source_db);
        let ledger_id = seed_test_data(&source_conn);
        let backup = create_backup_at(&source_conn, "Test Ledger", &backup_dir).unwrap();
        drop(source_conn);

        // Restore into a fresh target path.
        let mut target_conn = Connection::open_in_memory().unwrap();
        restore_backup_into(&mut target_conn, &backup.path, &staging, &target_db).unwrap();

        // Verify the restored target contains the seeded data.
        let payee: String = target_conn
            .query_row(
                "SELECT payee FROM transactions WHERE ledger_id = ?1",
                [&ledger_id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(payee, "Landlord");
    }

    #[test]
    fn test_restore_backup_migrates_pre_recurring_schema() {
        let tmp = tempfile::tempdir().unwrap();
        let source_db = tmp.path().join("source.sqlite3");
        let target_db = tmp.path().join("target.sqlite3");
        let backup_dir = tmp.path().join("backups");
        let staging = tmp.path().join("staging");

        let source_conn = open_file_connection(&source_db);
        seed_test_data(&source_conn);
        source_conn
            .execute_batch(
                "PRAGMA foreign_keys = OFF;
                 DROP INDEX idx_transactions_recurring_occurrence;
                 ALTER TABLE transactions DROP COLUMN recurring_occurrence_id;
                 DROP TABLE recurring_occurrences;
                 DROP TABLE recurring_transactions;
                 DELETE FROM schema_migrations WHERE version = 10;
                 PRAGMA foreign_keys = ON;",
            )
            .unwrap();
        let backup = create_backup_at(&source_conn, "Test Ledger", &backup_dir).unwrap();
        drop(source_conn);

        let mut target_conn = Connection::open_in_memory().unwrap();
        restore_backup_into(&mut target_conn, &backup.path, &staging, &target_db).unwrap();

        let migration_applied: i64 = target_conn
            .query_row(
                "SELECT COUNT(*) FROM schema_migrations WHERE version = 10",
                [],
                |row| row.get(0),
            )
            .unwrap();
        let recurring_table_count: i64 = target_conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master
                 WHERE type = 'table' AND name IN ('recurring_transactions', 'recurring_occurrences')",
                [],
                |row| row.get(0),
            )
            .unwrap();

        assert_eq!(migration_applied, 1);
        assert_eq!(recurring_table_count, 2);
    }

    #[test]
    fn test_restore_backup_into_replaces_open_file_database() {
        let tmp = tempfile::tempdir().unwrap();
        let source_db = tmp.path().join("source.sqlite3");
        let target_db = tmp.path().join("target.sqlite3");
        let backup_dir = tmp.path().join("backups");
        let staging = tmp.path().join("staging");

        let source_conn = open_file_connection(&source_db);
        let ledger_id = seed_test_data(&source_conn);
        let backup = create_backup_at(&source_conn, "Test Ledger", &backup_dir).unwrap();
        drop(source_conn);

        let mut target_conn = open_file_connection(&target_db);
        let now = Utc::now().to_rfc3339();
        target_conn
            .execute(
                "INSERT INTO ledgers (id, name, currency, date_format, number_format, created_at, updated_at)
                 VALUES ('target-ledger', 'Target', 'USD', 'MDY', 'comma_dot', ?1, ?2)",
                rusqlite::params![&now, &now],
            )
            .unwrap();

        restore_backup_into(&mut target_conn, &backup.path, &staging, &target_db).unwrap();

        let payee: String = target_conn
            .query_row(
                "SELECT payee FROM transactions WHERE ledger_id = ?1",
                [&ledger_id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(payee, "Landlord");

        let target_count: i64 = target_conn
            .query_row(
                "SELECT COUNT(*) FROM ledgers WHERE id = 'target-ledger'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(target_count, 0);
    }

    #[test]
    fn test_restore_backup_into_rejects_missing_file() {
        let tmp = tempfile::tempdir().unwrap();
        let mut conn = Connection::open_in_memory().unwrap();
        let result = restore_backup_into(
            &mut conn,
            "/no/such/backup.firebudget-backup",
            tmp.path(),
            &tmp.path().join("target.sqlite3"),
        );
        assert!(matches!(result, Err(AppError::NotFound(_))));
    }

    #[test]
    fn test_export_transactions_csv_file_writes_standalone_csv() {
        let tmp = tempfile::tempdir().unwrap();
        let conn = open_test_connection();
        let ledger_id = seed_test_data(&conn);

        let path =
            export_transactions_csv_file(&conn, &ledger_id, tmp.path().to_str().unwrap()).unwrap();
        assert!(path.ends_with(".csv"));
        assert!(Path::new(&path).exists());

        let contents = fs::read_to_string(&path).unwrap();
        assert!(contents.contains("id,date,account_name,payee,category_name,amount,memo"));
        assert!(contents.contains("Landlord"));
    }

    #[test]
    fn test_export_transactions_csv_file_rejects_unknown_ledger() {
        let tmp = tempfile::tempdir().unwrap();
        let conn = open_test_connection();
        let result =
            export_transactions_csv_file(&conn, "no-such-ledger", tmp.path().to_str().unwrap());
        assert!(matches!(result, Err(AppError::NotFound(_))));
    }

    #[test]
    fn test_export_data_archive_uses_budget_rows_filename() {
        let tmp = tempfile::tempdir().unwrap();
        let conn = open_test_connection();
        let ledger_id = seed_test_data(&conn);

        let zip_path = export_data(&conn, &ledger_id, tmp.path().to_str().unwrap()).unwrap();
        let file = fs::File::open(&zip_path).unwrap();
        let mut archive = zip::ZipArchive::new(file).unwrap();

        let names: Vec<String> = (0..archive.len())
            .map(|i| archive.by_index(i).unwrap().name().unwrap().to_string())
            .collect();
        assert!(names.contains(&"manifest.json".to_string()));
        assert!(names.contains(&"accounts.csv".to_string()));
        assert!(names.contains(&"categories.csv".to_string()));
        assert!(names.contains(&"transactions.csv".to_string()));
        assert!(
            names.contains(&"budget_rows.csv".to_string()),
            "archive should contain budget_rows.csv (spec-required name), got {names:?}"
        );
        assert!(!names.contains(&"budgets.csv".to_string()));
    }

    fn write_synthetic_backup(
        backup_dir: &Path,
        filename: &str,
        created_at: &str,
        kind_field: Option<&str>,
    ) -> PathBuf {
        fs::create_dir_all(backup_dir).unwrap();
        let path = backup_dir.join(filename);
        let file = fs::File::create(&path).unwrap();
        let mut zip_writer = zip::ZipWriter::new(file);
        let options = zip::write::SimpleFileOptions::default();

        let manifest_json = match kind_field {
            Some(kind) => format!(
                r#"{{"app_version":"1.0.0","schema_version":1,"created_at":"{created_at}","ledger_name":"Test","checksum":"abc","kind":"{kind}"}}"#
            ),
            None => format!(
                r#"{{"app_version":"1.0.0","schema_version":1,"created_at":"{created_at}","ledger_name":"Test","checksum":"abc"}}"#
            ),
        };
        zip_writer.start_file(MANIFEST_FILENAME, options).unwrap();
        zip_writer.write_all(manifest_json.as_bytes()).unwrap();
        zip_writer.finish().unwrap();
        path
    }

    #[test]
    fn test_legacy_manifest_defaults_to_manual_and_is_never_pruned() {
        let tmp = tempfile::tempdir().unwrap();
        let backup_dir = tmp.path().join("backups");
        let now = DateTime::parse_from_rfc3339("2026-12-31T12:00:00Z")
            .unwrap()
            .with_timezone(&Utc);

        let legacy = write_synthetic_backup(
            &backup_dir,
            "legacy.firebudget-backup",
            "2025-01-01T00:00:00Z",
            None,
        );
        let manual = write_synthetic_backup(
            &backup_dir,
            "manual-old.firebudget-backup",
            "2025-02-01T00:00:00Z",
            Some("manual"),
        );

        let listed = list_backups_in(&backup_dir).unwrap();
        assert_eq!(listed.len(), 2);
        assert!(listed.iter().all(|b| b.kind == BackupKind::Manual));

        let deleted = prune_automatic_backups_in(&backup_dir, now, None).unwrap();
        assert_eq!(deleted, 0);
        assert!(legacy.exists());
        assert!(manual.exists());
    }

    #[test]
    fn test_tiered_automatic_backup_pruning() {
        let tmp = tempfile::tempdir().unwrap();
        let backup_dir = tmp.path().join("backups");
        let now = DateTime::parse_from_rfc3339("2026-12-31T12:00:00Z")
            .unwrap()
            .with_timezone(&Utc);

        // Burst of 12 backups today (newest 5 should be kept; remaining 7 from today pruned).
        let mut today_paths = Vec::new();
        for minute in 0..12 {
            let ts = now - Duration::minutes(minute);
            let p = write_synthetic_backup(
                &backup_dir,
                &format!("today_{minute:02}.firebudget-backup"),
                &ts.to_rfc3339(),
                Some("automatic"),
            );
            today_paths.push(p);
        }

        // 2 backups on day -3 (only newest kept).
        let d3_new = write_synthetic_backup(
            &backup_dir,
            "d3_new.firebudget-backup",
            &(now - Duration::days(3)).to_rfc3339(),
            Some("automatic"),
        );
        let d3_old = write_synthetic_backup(
            &backup_dir,
            "d3_old.firebudget-backup",
            &(now - Duration::days(3) - Duration::hours(2)).to_rfc3339(),
            Some("automatic"),
        );

        // 2 backups in week -2 (days 14 and 15, same ISO week: Dec 17 & Dec 16, 2026 -> Thu & Wed).
        let w2_new = write_synthetic_backup(
            &backup_dir,
            "w2_new.firebudget-backup",
            "2026-12-17T12:00:00Z",
            Some("automatic"),
        );
        let w2_old = write_synthetic_backup(
            &backup_dir,
            "w2_old.firebudget-backup",
            "2026-12-16T12:00:00Z",
            Some("automatic"),
        );

        // 2 backups in Nov 2026 (within 29..=90 days: only newest kept).
        let m2_new = write_synthetic_backup(
            &backup_dir,
            "m2_new.firebudget-backup",
            "2026-11-20T12:00:00Z",
            Some("automatic"),
        );
        let m2_old = write_synthetic_backup(
            &backup_dir,
            "m2_old.firebudget-backup",
            "2026-11-05T12:00:00Z",
            Some("automatic"),
        );

        // 1 backup > 90 days old (deleted) and 1 > 90 days old that is protected (kept).
        let expired = write_synthetic_backup(
            &backup_dir,
            "expired.firebudget-backup",
            "2026-08-01T12:00:00Z",
            Some("automatic"),
        );
        let protected = write_synthetic_backup(
            &backup_dir,
            "protected.firebudget-backup",
            "2026-07-01T12:00:00Z",
            Some("automatic"),
        );

        let deleted = prune_automatic_backups_in(&backup_dir, now, Some(&protected)).unwrap();
        // Deleted: 7 from today + d3_old + w2_old + m2_old + expired = 11.
        assert_eq!(deleted, 11);

        for (i, p) in today_paths.iter().enumerate() {
            assert_eq!(p.exists(), i < 5, "today backup {i}");
        }
        assert!(d3_new.exists());
        assert!(!d3_old.exists());
        assert!(w2_new.exists());
        assert!(!w2_old.exists());
        assert!(m2_new.exists());
        assert!(!m2_old.exists());
        assert!(!expired.exists());
        assert!(protected.exists());
    }

    #[test]
    fn test_delete_backup_in_validates_path_and_deletes() {
        let tmp = tempfile::tempdir().unwrap();
        let backup_dir = tmp.path().join("backups");
        let valid = write_synthetic_backup(
            &backup_dir,
            "ok.firebudget-backup",
            "2026-12-31T12:00:00Z",
            Some("manual"),
        );
        let outside = tmp.path().join("outside.firebudget-backup");
        fs::write(&outside, b"nope").unwrap();
        let wrong_ext = backup_dir.join("notes.txt");
        fs::write(&wrong_ext, b"nope").unwrap();

        assert!(matches!(
            delete_backup_in(outside.to_str().unwrap(), &backup_dir),
            Err(AppError::Validation { .. })
        ));
        assert!(outside.exists());

        assert!(matches!(
            delete_backup_in(wrong_ext.to_str().unwrap(), &backup_dir),
            Err(AppError::Validation { .. })
        ));
        assert!(wrong_ext.exists());

        assert!(matches!(
            delete_backup_in(
                backup_dir.join("missing.firebudget-backup").to_str().unwrap(),
                &backup_dir
            ),
            Err(AppError::NotFound(_))
        ));

        delete_backup_in(valid.to_str().unwrap(), &backup_dir).unwrap();
        assert!(!valid.exists());
    }
}
