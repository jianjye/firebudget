use crate::app_env;
use crate::domain::updates;
use crate::types::dto::AppUpdateStatusDto;

pub trait UpdateService: Send + Sync {
    fn check_for_updates(&self) -> AppUpdateStatusDto;
}

pub struct RealUpdateService;
pub struct CodexUpdateService;

impl UpdateService for RealUpdateService {
    fn check_for_updates(&self) -> AppUpdateStatusDto {
        updates::check_for_updates()
    }
}

impl UpdateService for CodexUpdateService {
    fn check_for_updates(&self) -> AppUpdateStatusDto {
        AppUpdateStatusDto {
            status: "up_to_date".to_string(),
            current_version: env!("CARGO_PKG_VERSION").to_string(),
            latest_version: Some(env!("CARGO_PKG_VERSION").to_string()),
            released_at: None,
            severity: None,
            title: None,
            summary: None,
            changelog_url: None,
            download_url: None,
            message: None,
        }
    }
}

pub fn update_service() -> Box<dyn UpdateService> {
    if app_env::is_codex_test_mode() {
        Box::new(CodexUpdateService)
    } else {
        Box::new(RealUpdateService)
    }
}

/// Keeps the MCP bearer token in a 0600 file inside the environment-scoped app
/// data directory (each environment has its own isolated folder).
pub fn mcp_token_store() -> std::sync::Arc<dyn crate::mcp::token::McpTokenStore> {
    let dir = crate::db::connection::get_data_dir_or_panic();
    std::sync::Arc::new(crate::mcp::token::FileTokenStore::new(
        dir.join("mcp-token"),
    ))
}

/// Supplies file paths in place of the native open dialog, which WebDriver
/// cannot drive. `None` means "show the real dialog".
pub trait FilePickerService: Send + Sync {
    fn next_picked_file(&self) -> Option<String>;
}

pub struct NativeDialogFilePicker;

/// Codex Test hands out the paths listed in `FIREBUDGET_TEST_FILE_PICKS`, one
/// per pick, in order. Once the queue is empty the real dialog shows again.
pub struct QueuedFilePicker {
    queue: std::sync::Mutex<std::collections::VecDeque<String>>,
}

impl QueuedFilePicker {
    pub fn new(paths: impl IntoIterator<Item = String>) -> Self {
        Self {
            queue: std::sync::Mutex::new(paths.into_iter().collect()),
        }
    }
}

impl FilePickerService for NativeDialogFilePicker {
    fn next_picked_file(&self) -> Option<String> {
        None
    }
}

impl FilePickerService for QueuedFilePicker {
    fn next_picked_file(&self) -> Option<String> {
        self.queue.lock().ok()?.pop_front()
    }
}

pub fn file_picker_service() -> Box<dyn FilePickerService> {
    if app_env::is_codex_test_mode() {
        let paths = std::env::var_os("FIREBUDGET_TEST_FILE_PICKS")
            .map(|value| {
                std::env::split_paths(&value)
                    .filter(|path| !path.as_os_str().is_empty())
                    .map(|path| path.to_string_lossy().into_owned())
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        Box::new(QueuedFilePicker::new(paths))
    } else {
        Box::new(NativeDialogFilePicker)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codex_update_service_does_not_fetch_network() {
        let service = CodexUpdateService;
        let status = service.check_for_updates();

        assert_eq!(status.status, "up_to_date");
        assert_eq!(status.current_version, env!("CARGO_PKG_VERSION"));
    }

    #[test]
    fn native_dialog_file_picker_never_supplies_a_path() {
        assert_eq!(NativeDialogFilePicker.next_picked_file(), None);
    }

    #[test]
    fn queued_file_picker_hands_out_paths_in_order_then_defers_to_dialog() {
        let picker = QueuedFilePicker::new([
            "/fixtures/Plan.tsv".to_string(),
            "/fixtures/Register.tsv".to_string(),
        ]);

        assert_eq!(
            picker.next_picked_file().as_deref(),
            Some("/fixtures/Plan.tsv")
        );
        assert_eq!(
            picker.next_picked_file().as_deref(),
            Some("/fixtures/Register.tsv")
        );
        assert_eq!(picker.next_picked_file(), None);
    }
}
