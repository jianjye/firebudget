use tauri::{AppHandle, State};

use crate::errors::AppError;
use crate::mcp::{McpServer, McpStatusDto};

#[tauri::command]
pub fn mcp_status(server: State<'_, McpServer>) -> McpStatusDto {
    server.status()
}

#[tauri::command]
pub async fn mcp_set_enabled(
    app: AppHandle,
    server: State<'_, McpServer>,
    enabled: bool,
) -> Result<McpStatusDto, AppError> {
    server.set_enabled(app, enabled).await
}

#[tauri::command]
pub fn mcp_get_token(server: State<'_, McpServer>) -> Result<Option<String>, AppError> {
    server.token()
}

#[tauri::command]
pub fn mcp_rotate_token(server: State<'_, McpServer>) -> Result<String, AppError> {
    server.rotate_token()
}
