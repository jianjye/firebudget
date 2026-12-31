use tauri::State;

use crate::app_env;
use crate::db::connection;
use crate::domain::{backup, native_services};
use crate::errors::AppError;
use crate::state::AppState;
use crate::types::dto::{
    AppInfoDto, AppUpdateStatusDto, StoragePathsDto,
};

#[tauri::command]
pub fn app_get_info(_state: State<'_, AppState>) -> Result<AppInfoDto, AppError> {
    let paths = app_get_storage_paths(_state)?;
    Ok(AppInfoDto {
        version: env!("CARGO_PKG_VERSION").to_string(),
        environment: app_env::current_environment().to_string(),
        identifier: app_env::app_identifier().to_string(),
        data_dir: paths.data_dir,
        db_path: paths.db_path,
    })
}

/// A path the active file-picker provider supplies instead of the native
/// dialog. Always `None` outside test mode.
#[tauri::command]
pub fn app_next_picked_file(
    picker: State<'_, Box<dyn native_services::FilePickerService>>,
) -> Option<String> {
    picker.next_picked_file()
}

/// FireBudget's own licence (GNU AGPL v3). The same file ships in the app bundle
/// beside the third-party notices (tauri.conf.json bundle.resources).
const APP_LICENSE: &str = include_str!("../../resources/licenses/LICENSE-AGPL-3.0.txt");

#[tauri::command]
pub fn app_get_license() -> String {
    APP_LICENSE.to_string()
}

#[tauri::command]
pub fn app_check_for_updates() -> Result<AppUpdateStatusDto, AppError> {
    Ok(native_services::update_service().check_for_updates())
}

#[tauri::command]
pub fn app_get_storage_paths(_state: State<'_, AppState>) -> Result<StoragePathsDto, AppError> {
    let data_dir = connection::get_data_dir()?;
    let db_path = data_dir.join("firebudget.db");
    let backup_dir = data_dir.join("backups");
    let export_dir = data_dir.join("exports");

    std::fs::create_dir_all(&backup_dir)
        .map_err(|e| AppError::StorageError(format!("Failed to create backup dir: {e}")))?;
    std::fs::create_dir_all(&export_dir)
        .map_err(|e| AppError::StorageError(format!("Failed to create export dir: {e}")))?;

    Ok(StoragePathsDto {
        environment: app_env::current_environment().to_string(),
        data_dir: data_dir.to_string_lossy().to_string(),
        db_path: db_path.to_string_lossy().to_string(),
        backup_dir: backup_dir.to_string_lossy().to_string(),
        export_dir: export_dir.to_string_lossy().to_string(),
    })
}

#[tauri::command]
pub fn app_reset_local_data(state: State<'_, AppState>) -> Result<(), AppError> {
    let db_path = connection::get_db_path()?;
    let wal_path = db_path.with_extension("db-wal");
    let shm_path = db_path.with_extension("db-shm");

    let mut conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;

    let placeholder = rusqlite::Connection::open_in_memory()
        .map_err(|e| AppError::StorageError(format!("Failed to open temp connection: {e}")))?;
    let old_conn = std::mem::replace(&mut *conn, placeholder);
    drop(old_conn);

    for path in [&db_path, &wal_path, &shm_path] {
        if path.exists() {
            std::fs::remove_file(path).map_err(|e| {
                AppError::StorageError(format!("Failed to delete {}: {e}", path.display()))
            })?;
        }
    }

    *conn = connection::open_default_connection()?;
    Ok(())
}

#[tauri::command]
pub fn app_backup_now(
    state: State<'_, AppState>,
    ledger_name: Option<String>,
) -> Result<backup::BackupResult, AppError> {
    let conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    let name = ledger_name.as_deref().unwrap_or("FireBudget");
    backup::create_backup(&conn, name)
}

#[tauri::command]
pub fn app_restore_from_backup(
    state: State<'_, AppState>,
    backup_path: String,
) -> Result<(), AppError> {
    let mut conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    backup::restore_backup(&mut conn, &backup_path)
}

#[tauri::command]
pub fn app_list_backups() -> Result<Vec<backup::BackupInfo>, AppError> {
    backup::list_backups()
}

#[tauri::command]
pub fn app_delete_backup(backup_path: String) -> Result<(), AppError> {
    backup::delete_backup(&backup_path)
}

fn resolve_export_dir(export_dir: Option<String>) -> Result<String, AppError> {
    match export_dir {
        Some(d) => Ok(d),
        None => {
            let data_dir = connection::get_data_dir()?;
            let exports = data_dir.join("exports");
            std::fs::create_dir_all(&exports)
                .map_err(|e| AppError::StorageError(format!("Failed to create export dir: {e}")))?;
            Ok(exports.to_string_lossy().to_string())
        }
    }
}

/// Full support/debug export: zip with manifest + all CSVs.
#[tauri::command]
pub fn app_export_data(
    state: State<'_, AppState>,
    ledger_id: String,
    export_dir: Option<String>,
) -> Result<String, AppError> {
    let conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    let dir = resolve_export_dir(export_dir)?;
    backup::export_data(&conn, &ledger_id, &dir)
}

/// User-facing transaction export: a single transactions.csv file.
#[tauri::command]
pub fn app_export_transactions_csv(
    state: State<'_, AppState>,
    ledger_id: String,
    export_dir: Option<String>,
) -> Result<String, AppError> {
    let conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    let dir = resolve_export_dir(export_dir)?;
    backup::export_transactions_csv_file(&conn, &ledger_id, &dir)
}

#[cfg(test)]
mod license_tests {
    // Notices ship as text files in the app bundle (tauri.conf.json bundle.resources);
    // only the app's own licence has an in-app view. Guard that the files keep their content.
    const NOTICES: &[&str] = &[
        include_str!("../../resources/licenses/THIRD_PARTY_NOTICES.md"),
        include_str!("../../resources/licenses/THIRD_PARTY_RUST.txt"),
        include_str!("../../resources/licenses/THIRD_PARTY_NPM.txt"),
    ];

    #[test]
    fn bundled_notices_include_rust_npm_and_font_attributions() {
        let all = NOTICES.concat();
        for needle in ["rmcp", "tauri", "rusqlite", "Apache License", "MIT License", "react", "DM Sans"] {
            assert!(all.contains(needle), "missing {needle}");
        }
    }

    #[test]
    fn app_license_is_the_repository_agpl_text() {
        let text = super::app_get_license();
        assert_eq!(text, include_str!("../../../../LICENSE"));
        assert!(text.starts_with("                    GNU AFFERO GENERAL PUBLIC LICENSE\n"));
        assert!(text.contains("Version 3, 19 November 2007"));
        assert!(text.contains("15. Disclaimer of Warranty."));
    }
}
