//! The seam between MCP tool dispatch and the running app: database access,
//! the import/edit snapshot directory, and UI event emission.
//! Production uses `AppHost` (Tauri); tests supply an in-memory host so the
//! real `tools::call` path runs end to end without a Tauri runtime.

use std::path::PathBuf;
use std::sync::MutexGuard;

use rusqlite::Connection;
use serde_json::Value;
use tauri::{AppHandle, Manager};

use crate::domain::imports;
use crate::errors::AppError;
use crate::events;
use crate::state::AppState;

pub trait ToolHost: Send + Sync + 'static {
    /// Locks the app database. Called on a blocking thread.
    fn lock_db(&self) -> Result<MutexGuard<'_, Connection>, AppError>;
    /// Where safety snapshots go. Resolved only for commits that will be applied.
    fn snapshot_dir(&self) -> Result<PathBuf, AppError>;
    /// Emits a UI event. Failures must not affect the tool result.
    fn emit(&self, event: &str, payload: Value);
}

pub struct AppHost {
    app: AppHandle,
}

impl AppHost {
    pub fn new(app: AppHandle) -> Self {
        Self { app }
    }
}

impl ToolHost for AppHost {
    fn lock_db(&self) -> Result<MutexGuard<'_, Connection>, AppError> {
        self.app
            .state::<AppState>()
            .inner()
            .db
            .lock()
            .map_err(|e| AppError::Internal(e.to_string()))
    }

    fn snapshot_dir(&self) -> Result<PathBuf, AppError> {
        imports::default_snapshot_dir()
    }

    fn emit(&self, event: &str, payload: Value) {
        events::emit(&self.app, event, payload);
    }
}
