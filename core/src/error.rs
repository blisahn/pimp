use serde::{Serialize, Serializer, ser::SerializeStruct};

pub type Result<T> = std::result::Result<T, Error>;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("An area with this name already exists.")]
    DuplicateName,
    #[error("The area “{0}” already exists.")]
    ExistingArea(String),
    #[error("Record not found.")]
    NotFound,
    #[error("{0}")]
    Invalid(&'static str),
    #[error("A memory entry can contain at most 500 characters, including its reason.")]
    MemoryTooLong,
    #[error("This memory list can contain at most 4,000 characters across enabled entries.")]
    MemoryListFull,
    #[error("Move the projects out of this stage first.")]
    StageNotEmpty,
    #[error("An area needs at least one stage.")]
    LastStage,
    #[error("This was changed since, so it cannot be undone.")]
    ChangedSince,
    #[error("The data changed since it was read. Read it again before saving.")]
    Stale,
    #[error("The database was restored. Read it again before making changes.")]
    Restored,
    #[error("The request was cancelled.")]
    Cancelled,
    #[error("The database is busy. Try again.")]
    Busy,
    #[error("There is no database yet. Open the PIMP app once.")]
    NoDatabase,
    #[error("The database is from an older version. Open the PIMP app once.")]
    OlderVersion,
    #[error("Database operation failed.")]
    Storage(#[source] rusqlite::Error),
    #[error("Database requires a newer app version.")]
    NewerVersion,
    #[error("Could not prepare the database backup.")]
    Backup(#[source] std::io::Error),
    #[error("Could not complete the backup operation.")]
    BackupOperation(#[source] Box<dyn std::error::Error + Send + Sync>),
    #[error("Could not read the import file.")]
    File(#[from] std::io::Error),
    #[error("Invalid import file.")]
    Json(#[from] serde_json::Error),
}

impl From<rusqlite::Error> for Error {
    fn from(error: rusqlite::Error) -> Self {
        match error {
            rusqlite::Error::QueryReturnedNoRows => Self::NotFound,
            _ => Self::Storage(error),
        }
    }
}

impl Error {
    pub fn code(&self) -> &'static str {
        match self {
            Self::DuplicateName | Self::ExistingArea(_) => "duplicate_name",
            Self::NotFound => "not_found",
            Self::Invalid(_) | Self::Json(_) => "invalid",
            Self::MemoryTooLong => "memory_too_long",
            Self::MemoryListFull => "memory_list_full",
            Self::StageNotEmpty => "stage_not_empty",
            Self::LastStage => "last_stage",
            Self::BackupOperation(_) => "backup",
            Self::ChangedSince => "changed_since",
            Self::Stale => "stale",
            Self::Restored => "restored",
            Self::Cancelled => "cancelled",
            Self::Busy => "busy",
            Self::Storage(_)
            | Self::File(_)
            | Self::Backup(_)
            | Self::NoDatabase
            | Self::OlderVersion
            | Self::NewerVersion => "storage",
        }
    }
}

impl Serialize for Error {
    fn serialize<S: Serializer>(&self, serializer: S) -> std::result::Result<S::Ok, S::Error> {
        let mut state = serializer.serialize_struct("Error", 2)?;
        state.serialize_field("code", self.code())?;
        state.serialize_field("message", &self.to_string())?;
        state.end()
    }
}
