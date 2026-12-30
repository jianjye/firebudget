pub mod auth;
pub mod host;
pub mod server;
pub mod token;
pub mod tools;

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, RwLock};

use serde::{Deserialize, Serialize};
use tauri::AppHandle;
use tokio_util::sync::CancellationToken;

use crate::app_env;
use crate::errors::AppError;
use token::{generate_token, McpTokenStore};

const CONFIG_FILENAME: &str = "mcp-settings.json";

#[derive(Debug, Default, Serialize, Deserialize)]
pub struct McpConfig {
    pub enabled: bool,
}

/// Missing or unreadable config means MCP is off.
pub fn load_config(path: &Path) -> McpConfig {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

pub fn save_config(path: &Path, config: &McpConfig) -> Result<(), AppError> {
    let tmp = path.with_extension("json.tmp");
    let bytes = serde_json::to_vec(config).map_err(|e| AppError::Internal(e.to_string()))?;
    std::fs::write(&tmp, bytes).map_err(|e| AppError::StorageError(e.to_string()))?;
    std::fs::rename(&tmp, path).map_err(|e| AppError::StorageError(e.to_string()))
}

pub fn port_for(environment: &str, codex_test: bool) -> u16 {
    if codex_test {
        37543
    } else if environment == app_env::ENV_DEV {
        37542
    } else {
        37541
    }
}

pub fn port() -> u16 {
    port_for(
        app_env::current_environment(),
        app_env::is_codex_test_mode(),
    )
}

pub fn endpoint_url() -> String {
    format!("http://127.0.0.1:{}/mcp", port())
}

#[derive(Debug, Clone, Serialize)]
pub struct McpStatusDto {
    pub enabled: bool,
    /// `off` | `running` | `error`
    pub state: String,
    pub port: u16,
    pub endpoint_url: String,
    pub error: Option<String>,
    pub last_request_at: Option<String>,
}

/// How long `stop()` waits for the listener to drain before aborting it.
const STOP_GRACE: std::time::Duration = std::time::Duration::from_secs(2);

/// A live listener: the cancellation token stops rmcp sessions and axum's graceful
/// shutdown; the JoinHandle lets `stop()` wait until the socket is actually released.
struct Running {
    cancel: CancellationToken,
    task: tauri::async_runtime::JoinHandle<()>,
}

impl Running {
    fn is_alive(&self) -> bool {
        !self.task.inner().is_finished()
    }

    /// Cancels, then waits up to `STOP_GRACE` for the task to exit. If it does not,
    /// aborts it and waits briefly for the abort so the listening socket is dropped
    /// before a quick re-enable tries to bind the same port.
    async fn shutdown(self) {
        let Running { cancel, mut task } = self;
        cancel.cancel();
        if tokio::time::timeout(STOP_GRACE, &mut task).await.is_err() {
            task.abort();
            let _ = tokio::time::timeout(std::time::Duration::from_millis(500), &mut task).await;
        }
    }
}

/// Tauri-managed MCP listener state. Off by default; enabled state persists in
/// `mcp-settings.json` in the data directory.
pub struct McpServer {
    token_store: Arc<dyn McpTokenStore>,
    config_path: PathBuf,
    pub(crate) live_token: Arc<RwLock<String>>,
    last_request_at: Arc<Mutex<Option<String>>>,
    running: tokio::sync::Mutex<Option<Running>>,
    error: Mutex<Option<String>>,
}

impl McpServer {
    pub fn new(token_store: Arc<dyn McpTokenStore>, config_path: PathBuf) -> Self {
        Self {
            token_store,
            config_path,
            live_token: Arc::new(RwLock::new(String::new())),
            last_request_at: Arc::new(Mutex::new(None)),
            running: tokio::sync::Mutex::new(None),
            error: Mutex::new(None),
        }
    }

    pub fn default_config_path() -> Result<PathBuf, AppError> {
        Ok(crate::db::connection::get_data_dir()?.join(CONFIG_FILENAME))
    }

    /// Loads the stored token into the live copy used by the auth middleware,
    /// generating and persisting one on first use.
    pub(crate) fn load_live_token(&self) -> Result<(), AppError> {
        let token = match self.token_store.get()? {
            Some(t) if !t.is_empty() => t,
            _ => {
                let t = generate_token();
                self.token_store.set(&t)?;
                t
            }
        };
        *self
            .live_token
            .write()
            .map_err(|e| AppError::Internal(e.to_string()))? = token;
        Ok(())
    }

    fn set_error(&self, error: Option<String>) {
        if let Ok(mut slot) = self.error.lock() {
            *slot = error;
        }
    }

    pub fn status(&self) -> McpStatusDto {
        let enabled = load_config(&self.config_path).enabled;
        // A contended lock means start/stop is in progress; report it as running.
        // A listener task that exited on its own is reported as an error.
        let (running, died) = match self.running.try_lock() {
            Ok(r) => match r.as_ref() {
                Some(r) if r.is_alive() => (true, false),
                Some(_) => (false, true),
                None => (false, false),
            },
            Err(_) => (true, false),
        };
        let error = self.error.lock().ok().and_then(|e| e.clone()).or_else(|| {
            died.then(|| {
                "The MCP listener stopped unexpectedly. Turn MCP off and on again.".to_string()
            })
        });
        let state = if error.is_some() {
            "error"
        } else if running {
            "running"
        } else {
            "off"
        };
        McpStatusDto {
            enabled,
            state: state.into(),
            port: port(),
            endpoint_url: endpoint_url(),
            error,
            last_request_at: self.last_request_at.lock().ok().and_then(|l| l.clone()),
        }
    }

    pub async fn set_enabled(
        &self,
        app: AppHandle,
        enabled: bool,
    ) -> Result<McpStatusDto, AppError> {
        save_config(&self.config_path, &McpConfig { enabled })?;
        if enabled {
            self.start(app).await;
        } else {
            self.stop().await;
        }
        Ok(self.status())
    }

    pub async fn autostart(&self, app: AppHandle) {
        if load_config(&self.config_path).enabled {
            self.start(app).await;
        }
    }

    pub fn token(&self) -> Result<Option<String>, AppError> {
        self.token_store.get()
    }

    /// Replaces the stored token and the live copy, so the old token stops working
    /// on the very next request without restarting the listener.
    pub fn rotate_token(&self) -> Result<String, AppError> {
        let t = generate_token();
        self.token_store.set(&t)?;
        *self
            .live_token
            .write()
            .map_err(|e| AppError::Internal(e.to_string()))? = t.clone();
        Ok(t)
    }

    async fn start(&self, app: AppHandle) {
        let mut running = self.running.lock().await;
        match running.take() {
            Some(r) if r.is_alive() => {
                *running = Some(r);
                return;
            }
            // A dead listener is cleaned up and replaced.
            Some(r) => r.shutdown().await,
            None => {}
        }
        self.set_error(None);
        if let Err(e) = self.load_live_token() {
            self.set_error(Some(format!("Could not load the access token: {e}")));
            return;
        }
        let port = port();
        let host = format!("127.0.0.1:{port}");
        let listener = match tokio::net::TcpListener::bind(&host).await {
            Ok(l) => l,
            Err(e) => {
                self.set_error(Some(format!("Port {port} is unavailable: {e}")));
                return;
            }
        };
        let cancel = CancellationToken::new();
        let auth_state = auth::AuthState::new(
            host.clone(),
            self.live_token.clone(),
            self.last_request_at.clone(),
        );
        let router = server::router(app, auth_state, host, cancel.clone());
        let shutdown = cancel.clone();
        let task = tauri::async_runtime::spawn(async move {
            if let Err(e) = axum::serve(listener, router)
                .with_graceful_shutdown(shutdown.cancelled_owned())
                .await
            {
                eprintln!("[mcp] listener stopped: {e}");
            }
        });
        *running = Some(Running { cancel, task });
    }

    async fn stop(&self) {
        let mut running = self.running.lock().await;
        if let Some(r) = running.take() {
            r.shutdown().await;
        }
        self.set_error(None);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mcp::token::MemoryTokenStore;

    #[test]
    fn config_round_trip_and_default_off() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("mcp-settings.json");
        assert!(!load_config(&path).enabled);
        save_config(&path, &McpConfig { enabled: true }).unwrap();
        assert!(load_config(&path).enabled);
    }

    #[test]
    fn rotate_replaces_token_and_updates_live_copy() {
        let dir = tempfile::tempdir().unwrap();
        let store = Arc::new(MemoryTokenStore::default());
        let server = McpServer::new(store.clone(), dir.path().join("mcp-settings.json"));
        store.set("old").unwrap();
        server.load_live_token().unwrap();
        let new = server.rotate_token().unwrap();
        assert_ne!(new, "old");
        assert_eq!(store.get().unwrap().as_deref(), Some(new.as_str()));
        assert_eq!(*server.live_token.read().unwrap(), new);
    }

    fn spawn_listener_task(
        honour_cancel: bool,
    ) -> (
        std::net::SocketAddr,
        CancellationToken,
        tauri::async_runtime::JoinHandle<()>,
    ) {
        let std_listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        std_listener.set_nonblocking(true).unwrap();
        let addr = std_listener.local_addr().unwrap();
        let cancel = CancellationToken::new();
        let token = cancel.clone();
        let task = tauri::async_runtime::spawn(async move {
            let listener = tokio::net::TcpListener::from_std(std_listener).unwrap();
            if honour_cancel {
                token.cancelled().await;
            } else {
                std::future::pending::<()>().await;
            }
            drop(listener);
        });
        (addr, cancel, task)
    }

    #[tokio::test]
    async fn shutdown_releases_port_before_returning() {
        let (addr, cancel, task) = spawn_listener_task(true);
        let running = Running { cancel, task };
        assert!(running.is_alive());
        running.shutdown().await;
        std::net::TcpListener::bind(addr).expect("port is free after shutdown");
    }

    #[tokio::test]
    async fn shutdown_aborts_listener_that_ignores_cancellation() {
        let (addr, cancel, task) = spawn_listener_task(false);
        let running = Running { cancel, task };
        let started = std::time::Instant::now();
        running.shutdown().await;
        assert!(started.elapsed() < STOP_GRACE + std::time::Duration::from_secs(2));
        std::net::TcpListener::bind(addr).expect("port is free after forced stop");
    }

    #[tokio::test]
    async fn finished_listener_is_not_alive() {
        let (_addr, cancel, task) = spawn_listener_task(true);
        cancel.cancel();
        let running = Running { cancel, task };
        for _ in 0..100 {
            if !running.is_alive() {
                return;
            }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
        panic!("listener task should have finished");
    }

    #[test]
    fn ports_are_environment_specific() {
        assert_eq!(port_for("production", false), 37541);
        assert_eq!(port_for("dev", false), 37542);
        assert_eq!(port_for("dev", true), 37543);
        assert_eq!(port_for("production", true), 37543);
    }
}
