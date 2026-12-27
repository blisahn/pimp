//! Rules and storage for the app. Nothing here depends on Tauri (ADR 0003).

pub mod backup;
pub mod error;
pub mod import;
mod migration;
pub mod model;
mod rules;
pub mod store;

pub use error::{Error, Result};
pub use store::Store;
mod snapshot;
mod undo;
