//! Rules and storage for the app. Nothing here depends on Tauri (ADR 0003).

pub mod agent;
pub mod backup;
pub mod chat;
pub mod error;
pub mod history;
pub mod import;
mod lock;
pub mod memory;
mod migration;
pub mod model;
pub mod questions;
mod rules;
pub mod store;

pub use error::{Error, Result};
pub use store::Store;
mod snapshot;
mod undo;
