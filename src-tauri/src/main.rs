//! Desktop entry point: a thin adapter over `pimp-core` (ADR 0003).

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod chat;

use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};

use chrono::{NaiveDate, Utc};
use chrono_tz::Tz;
use pimp_core::backup::{self, BackupStatus, DailyBackups};
use pimp_core::error::Error;
use pimp_core::history::Change;
use pimp_core::model::{Action, Id, Memory, Snapshot};
use pimp_core::store::Store;
use tauri::{Manager, State};

/// Opened on first use, so a failure reaches the window and can be retried there.
struct Db {
    folder: PathBuf,
    state: Mutex<DbState>,
}

#[derive(Default)]
struct DbState {
    store: Option<Store>,
    backups: DailyBackups,
}

impl DbState {
    fn open(&mut self, folder: &Path, path: &Path) -> Result<&mut Store, Error> {
        if self.store.is_none() {
            std::fs::create_dir_all(folder)?;
            self.store = Some(Store::open(path)?);
        }
        Ok(self.store.as_mut().expect("the store was just opened"))
    }
}

impl Db {
    fn path(&self) -> PathBuf {
        self.folder.join("pimp.db")
    }

    fn with<T>(
        &self,
        run: impl FnOnce(&mut DbState, &Path) -> Result<T, Error>,
    ) -> Result<T, Error> {
        let mut state = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        run(&mut state, &self.path())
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
    db.with(|state, path| {
        let snapshot = state
            .open(&db.folder, path)?
            .snapshot(Utc::now(), local_zone())?;
        state.backups.after_snapshot(
            state.store.as_ref().expect("the store was just opened"),
            path,
            &snapshot,
        );
        Ok(snapshot)
    })
}

#[tauri::command(async)]
fn memories(db: State<'_, Db>) -> Result<Vec<Memory>, Error> {
    db.with(|state, path| state.open(&db.folder, path)?.memories())
}

#[tauri::command(async)]
fn memory_skip_count(db: State<'_, Db>) -> Result<i64, Error> {
    db.with(|state, path| state.open(&db.folder, path)?.memory_skip_count())
}

#[tauri::command(async)]
fn clear_memory_skips(db: State<'_, Db>) -> Result<(), Error> {
    db.with(|state, path| state.open(&db.folder, path)?.clear_memory_skips())
}

#[tauri::command(async)]
fn apply(db: State<'_, Db>, action: Action, expected: Option<i64>) -> Result<Option<Id>, Error> {
    db.with(|state, path| {
        state
            .open(&db.folder, path)?
            .apply(action, Utc::now(), expected)
    })
}

#[tauri::command(async)]
fn backup_status(db: State<'_, Db>) -> Result<BackupStatus, Error> {
    db.with(|state, path| state.backups.status(path))
}

#[tauri::command]
async fn restore_backup(app: tauri::AppHandle, day: NaiveDate) -> Result<(), chat::ChatError> {
    chat::blocking(move || {
        let _restore = app.state::<chat::Chat>().restore()?;
        let db = app.state::<Db>();
        Ok(db.with(|state, path| backup::restore_store(&mut state.store, path, day, Utc::now()))?)
    })
    .await
}

#[tauri::command(async)]
fn history(db: State<'_, Db>, limit: usize, before: Option<Id>) -> Result<Vec<Change>, Error> {
    db.with(|state, path| state.open(&db.folder, path)?.history(limit, before))
}

#[tauri::command(async)]
fn changes(db: State<'_, Db>, ids: Vec<Id>) -> Result<Vec<Change>, Error> {
    db.with(|state, path| state.open(&db.folder, path)?.changes(&ids))
}

#[tauri::command(async)]
fn data_version(db: State<'_, Db>) -> Result<i64, Error> {
    db.with(|state, path| state.open(&db.folder, path)?.data_version())
}

#[cfg(target_os = "macos")]
#[tauri::command(async)]
fn open_external_url(url: String) -> Result<(), String> {
    let parsed = tauri::Url::parse(&url).map_err(|e| e.to_string())?;
    if !matches!(parsed.scheme(), "https" | "http" | "mailto") {
        return Err("Unsupported URL scheme".into());
    }
    pimp_chat::with_process_spawn_lock(|| {
        tauri_plugin_opener::open_url(parsed.as_str(), None::<&str>)
    })
    .map_err(|e| e.to_string())
}

fn main() {
    let builder = tauri::Builder::default()
        // Two windows could overwrite each other's edits. This plugin must come first.
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }));
    // On macOS, open links through the command that serializes subprocess launches.
    #[cfg(not(target_os = "macos"))]
    let builder = builder.plugin(tauri_plugin_opener::init());
    builder
        .setup(|app| {
            let folder = app.path().app_data_dir()?;
            let db = Db {
                folder,
                state: Mutex::default(),
            };
            let chat = chat::Chat::new(db.folder.join("chat"), db.path());
            if chat.cleanup_attachments().is_err() {
                eprintln!("Could not clean up staged chat attachments.");
            }
            app.manage(chat);
            app.manage(db);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            #[cfg(target_os = "macos")]
            open_external_url,
            snapshot,
            memories,
            memory_skip_count,
            clear_memory_skips,
            chat::chat_proposal,
            apply,
            backup_status,
            restore_backup,
            history,
            changes,
            data_version,
            chat::chat_status,
            chat::chat_set_key,
            chat::chat_clear_key,
            chat::chat_models,
            chat::chat_model_choices,
            chat::chat_list,
            chat::chat_cancel_search,
            chat::chat_rename,
            chat::chat_open,
            chat::chat_delete,
            chat::chat_attach,
            chat::chat_attachment,
            chat::chat_discard,
            chat::chat_send,
            chat::chat_status_turn,
            chat::chat_cancel,
        ])
        .build(tauri::generate_context!())
        .expect("failed to start the app")
        .run(|app, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                app.state::<chat::Chat>().shutdown();
            }
        });
}
