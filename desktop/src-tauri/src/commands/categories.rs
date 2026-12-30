use serde::Deserialize;
use tauri::{AppHandle, State};

use crate::db::repositories::{categories as cat_repo, category_groups as group_repo};
use crate::domain::categories as cat_domain;
use crate::errors::AppError;
use crate::events::{
    self, payloads::CategoryDeletedPayload, payloads::CategoryGroupDeletedPayload,
    EVENT_CATEGORY_DELETED, EVENT_CATEGORY_GROUP_DELETED,
};
use crate::state::AppState;
use crate::types::dto::{
    CategoryDeletionInfoDto, CategoryDto, CategoryGroupDeletionInfoDto, CategoryGroupDto,
    UpdateCategoryGroupInput, UpdateCategoryInput, VisibilityChange,
};

// --- Category Group Commands ---

#[tauri::command]
pub fn category_group_list(
    state: State<'_, AppState>,
    ledger_id: String,
) -> Result<Vec<CategoryGroupDto>, AppError> {
    let conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    group_repo::list_with_categories(&conn, &ledger_id)
}

#[tauri::command]
pub fn category_group_create(
    state: State<'_, AppState>,
    ledger_id: String,
    name: String,
) -> Result<CategoryGroupDto, AppError> {
    let conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    cat_domain::create_category_group(&conn, &ledger_id, &name)
}

#[tauri::command]
pub fn category_group_update(
    state: State<'_, AppState>,
    id: String,
    input: UpdateCategoryGroupInput,
) -> Result<CategoryGroupDto, AppError> {
    let conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    cat_domain::update_category_group(&conn, &id, input)
}

#[tauri::command]
pub fn category_group_delete(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    reassign_to_group_id: Option<String>,
) -> Result<(), AppError> {
    let conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    cat_domain::delete_category_group_with_optional_reassign(
        &conn,
        &id,
        reassign_to_group_id.as_deref(),
    )?;
    events::emit(
        &app,
        EVENT_CATEGORY_GROUP_DELETED,
        CategoryGroupDeletedPayload {
            category_group_id: id,
            reassigned_to_group_id: reassign_to_group_id,
        },
    );
    Ok(())
}

#[tauri::command]
pub fn category_group_reorder_categories(
    state: State<'_, AppState>,
    group_id: String,
    category_ids: Vec<String>,
) -> Result<(), AppError> {
    let conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    cat_domain::reorder_categories(&conn, &group_id, category_ids)
}

#[derive(Debug, Clone, Deserialize)]
pub struct SortOrderUpdate {
    pub id: String,
    pub sort_order: i32,
}

#[tauri::command]
pub fn category_group_batch_update_sort_orders(
    state: State<'_, AppState>,
    updates: Vec<SortOrderUpdate>,
) -> Result<i64, AppError> {
    let conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    let pairs: Vec<(String, i32)> = updates.into_iter().map(|u| (u.id, u.sort_order)).collect();
    cat_domain::batch_update_sort_orders(&conn, pairs)
}

#[tauri::command]
pub fn category_group_deletion_info(
    state: State<'_, AppState>,
    id: String,
) -> Result<CategoryGroupDeletionInfoDto, AppError> {
    let conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    cat_domain::category_group_deletion_info(&conn, &id)
}

// --- Category Commands ---

#[tauri::command]
pub fn category_list(
    state: State<'_, AppState>,
    ledger_id: String,
) -> Result<Vec<CategoryDto>, AppError> {
    let conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    cat_repo::list(&conn, &ledger_id)
}

#[tauri::command]
pub fn category_create(
    state: State<'_, AppState>,
    ledger_id: String,
    group_id: String,
    name: String,
) -> Result<CategoryDto, AppError> {
    let conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    cat_domain::create_category(&conn, &ledger_id, &group_id, &name)
}

#[tauri::command]
pub fn category_update(
    state: State<'_, AppState>,
    id: String,
    input: UpdateCategoryInput,
) -> Result<CategoryDto, AppError> {
    let conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    cat_domain::update_category(&conn, &id, input)
}

#[tauri::command]
pub fn category_delete(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    reassign_to_category_id: Option<String>,
) -> Result<(), AppError> {
    let conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    cat_domain::delete_category_with_optional_reassign(
        &conn,
        &id,
        reassign_to_category_id.as_deref(),
    )?;
    events::emit(
        &app,
        EVENT_CATEGORY_DELETED,
        CategoryDeletedPayload {
            category_id: id,
            reassigned_to_category_id: reassign_to_category_id,
        },
    );
    Ok(())
}

#[tauri::command]
pub fn category_set_hidden(
    state: State<'_, AppState>,
    id: String,
    is_hidden: bool,
) -> Result<CategoryDto, AppError> {
    let conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    cat_domain::set_category_hidden(&conn, &id, is_hidden)
}

#[tauri::command]
pub fn category_visibility_bulk(
    state: State<'_, AppState>,
    changes: Vec<VisibilityChange>,
) -> Result<i64, AppError> {
    let conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    cat_domain::visibility_bulk(&conn, changes)
}

#[tauri::command]
pub fn category_deletion_info(
    state: State<'_, AppState>,
    id: String,
) -> Result<CategoryDeletionInfoDto, AppError> {
    let conn = state
        .db
        .lock()
        .map_err(|e| AppError::Internal(e.to_string()))?;
    cat_domain::category_deletion_info(&conn, &id)
}
