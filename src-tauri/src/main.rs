//! Desktop entry point: a thin adapter over `pimp-core` (ADR 0003).

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::path::PathBuf;
use std::sync::{Mutex, PoisonError};

use chrono::Utc;
use chrono_tz::Tz;
use pimp_core::error::Error;
use pimp_core::model::{Action, Id, Snapshot};
use pimp_core::store::Store;
use tauri::{Manager, State};

/// Opened on first use, so a failure reaches the window and can be retried there.
struct Db {
    folder: PathBuf,
    store: Mutex<Option<Store>>,
}

impl Db {
    fn with<T>(&self, run: impl FnOnce(&mut Store) -> Result<T, Error>) -> Result<T, Error> {
        // Every write is one transaction, so a store left by a panic is still consistent.
        let mut store = self.store.lock().unwrap_or_else(PoisonError::into_inner);
        if store.is_none() {
            std::fs::create_dir_all(&self.folder)?;
            *store = Some(Store::open(self.folder.join("pimp.db"))?);
        }
        run(store.as_mut().expect("the store was just opened"))
    }
}

fn local_zone() -> Tz {
    iana_time_zone::get_timezone()
        .ok()
        .and_then(|name| name.parse().ok())
        .unwrap_or(Tz::UTC)
}

#[tauri::command(async)]
fn snapshot(db: State<'_, Db>) -> Result<Snapshot, Error> {
    db.with(|store| store.snapshot(Utc::now(), local_zone()))
}

#[tauri::command(async)]
fn apply(db: State<'_, Db>, action: Action) -> Result<Option<Id>, Error> {
    db.with(|store| store.apply(action, Utc::now()))
}

fn main() {
    tauri::Builder::default()
        // Two windows could overwrite each other's edits. This plugin must come first.
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let folder = app.path().app_data_dir()?;
            app.manage(Db {
                folder,
                store: Mutex::new(None),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![snapshot, apply])
        .run(tauri::generate_context!())
        .expect("failed to start the app");
}
