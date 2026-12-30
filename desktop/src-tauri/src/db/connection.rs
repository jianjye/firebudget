use std::fs;
use std::path::PathBuf;

use rusqlite::Connection;

use crate::app_env;
use crate::errors::AppError;

pub fn get_data_dir() -> Result<PathBuf, AppError> {
    let data_dir = match app_env::test_data_dir_override() {
        Some(dir) => dir,
        None => dirs_next()
            .unwrap_or_else(|| PathBuf::from("."))
            .join(app_env::data_dir_name()),
    };
    fs::create_dir_all(&data_dir)
        .map_err(|e| AppError::StorageError(format!("Failed to create data directory: {e}")))?;
    Ok(data_dir)
}

/// Panicking version for use during app startup (before error envelope is available).
pub fn get_data_dir_or_panic() -> PathBuf {
    get_data_dir().expect("Failed to create data directory")
}

pub fn get_db_path() -> Result<PathBuf, AppError> {
    Ok(get_data_dir()?.join("firebudget.db"))
}

/// Panicking version for use during app startup.
pub fn get_db_path_or_panic() -> PathBuf {
    get_data_dir_or_panic().join("firebudget.db")
}

fn dirs_next() -> Option<PathBuf> {
    #[cfg(target_os = "macos")]
    {
        std::env::var("HOME").ok().map(|home| {
            PathBuf::from(home)
                .join("Library")
                .join("Application Support")
        })
    }
    #[cfg(target_os = "windows")]
    {
        std::env::var("APPDATA").ok().map(PathBuf::from)
    }
    #[cfg(target_os = "linux")]
    {
        std::env::var("XDG_DATA_HOME")
            .ok()
            .map(PathBuf::from)
            .or_else(|| {
                std::env::var("HOME")
                    .ok()
                    .map(|h| PathBuf::from(h).join(".local").join("share"))
            })
    }
}

pub fn open_connection(path: &std::path::Path) -> Result<Connection, AppError> {
    let conn = Connection::open(path)?;
    conn.execute_batch(
        "PRAGMA foreign_keys = ON;
         PRAGMA journal_mode = WAL;
         PRAGMA synchronous = NORMAL;",
    )?;
    Ok(conn)
}

pub fn open_default_connection() -> Result<Connection, AppError> {
    let path = get_db_path()?;
    let conn = open_connection(&path)?;
    crate::db::migrations::run_all(&conn)?;
    Ok(conn)
}

#[cfg(test)]
pub fn open_test_connection() -> Connection {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(
        "PRAGMA foreign_keys = ON;
         PRAGMA journal_mode = WAL;
         PRAGMA synchronous = NORMAL;",
    )
    .unwrap();
    crate::db::migrations::run_all(&conn).unwrap();
    conn
}
