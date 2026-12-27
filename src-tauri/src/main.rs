//! Desktop entry point: a thin adapter over `pimp-core` (ADR 0003).

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::sync::{Mutex, MutexGuard, PoisonError};

use chrono::Utc;
use chrono_tz::Tz;
use pimp_core::error::Error;
use pimp_core::model::{Action, Id, Snapshot};
use pimp_core::store::Store;
use tauri::{Manager, State};

type Db = Mutex<Store>;

/// Every write is one transaction, so a store left by a panic is still consistent.
fn lock<'a>(db: &'a State<'_, Db>) -> MutexGuard<'a, Store> {
    db.lock().unwrap_or_else(PoisonError::into_inner)
}

fn local_zone() -> Tz {
    iana_time_zone::get_timezone()
        .ok()
        .and_then(|name| name.parse().ok())
        .unwrap_or(Tz::UTC)
}

#[tauri::command(async)]
fn snapshot(db: State<'_, Db>) -> Result<Snapshot, Error> {
    lock(&db).snapshot(Utc::now(), local_zone())
}

#[tauri::command(async)]
fn apply(db: State<'_, Db>, action: Action) -> Result<Option<Id>, Error> {
    lock(&db).apply(action, Utc::now())
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let folder = app.path().app_data_dir()?;
            std::fs::create_dir_all(&folder)?;
            app.manage(Mutex::new(Store::open(folder.join("pimp.db"))?));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![snapshot, apply])
        .run(tauri::generate_context!())
        .expect("failed to start the app");
}
