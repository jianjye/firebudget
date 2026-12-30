use serde::Serialize;

#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("Validation error: {message}")]
    Validation {
        message: String,
        field_errors: Option<std::collections::HashMap<String, Vec<String>>>,
    },

    #[error("Not found: {0}")]
    NotFound(String),

    #[error("Conflict: {0}")]
    Conflict(String),

    #[error("Import error: {0}")]
    ImportError(String),

    #[error("Storage error: {0}")]
    StorageError(String),

    #[error("Internal error: {0}")]
    Internal(String),
}

#[derive(Debug, Serialize)]
pub struct ErrorEnvelope {
    pub code: String,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub field_errors: Option<std::collections::HashMap<String, Vec<String>>>,
}

impl From<&AppError> for ErrorEnvelope {
    fn from(err: &AppError) -> Self {
        match err {
            AppError::Validation {
                message,
                field_errors,
            } => ErrorEnvelope {
                code: "validation".to_string(),
                message: message.clone(),
                field_errors: field_errors.clone(),
            },
            AppError::NotFound(msg) => ErrorEnvelope {
                code: "not_found".to_string(),
                message: msg.clone(),
                field_errors: None,
            },
            AppError::Conflict(msg) => ErrorEnvelope {
                code: "conflict".to_string(),
                message: msg.clone(),
                field_errors: None,
            },
            AppError::ImportError(msg) => ErrorEnvelope {
                code: "import_error".to_string(),
                message: msg.clone(),
                field_errors: None,
            },
            AppError::StorageError(msg) => ErrorEnvelope {
                code: "storage_error".to_string(),
                message: msg.clone(),
                field_errors: None,
            },
            AppError::Internal(msg) => ErrorEnvelope {
                code: "internal".to_string(),
                message: msg.clone(),
                field_errors: None,
            },
        }
    }
}

impl Serialize for AppError {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        let envelope = ErrorEnvelope::from(self);
        envelope.serialize(serializer)
    }
}

impl From<rusqlite::Error> for AppError {
    fn from(err: rusqlite::Error) -> Self {
        AppError::StorageError(err.to_string())
    }
}

impl AppError {
    pub fn validation(message: impl Into<String>) -> Self {
        AppError::Validation {
            message: message.into(),
            field_errors: None,
        }
    }

    pub fn validation_with_fields(
        message: impl Into<String>,
        fields: std::collections::HashMap<String, Vec<String>>,
    ) -> Self {
        AppError::Validation {
            message: message.into(),
            field_errors: Some(fields),
        }
    }

    pub fn not_found(message: impl Into<String>) -> Self {
        AppError::NotFound(message.into())
    }

    pub fn conflict(message: impl Into<String>) -> Self {
        AppError::Conflict(message.into())
    }
}
