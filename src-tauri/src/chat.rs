use std::{
    io,
    path::PathBuf,
    sync::{
        Arc, Condvar, Mutex, MutexGuard, PoisonError,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};

use pimp_chat::{
    ApiModels, Attachment, AttachmentError, Backend, Choice, Conversation, Conversations, Entry,
    Event, Failure, MAX_ATTACHMENT_FRAME, Programs, ProjectChoice, Status, Uuid,
};
use serde::Serialize;
use tauri::{
    AppHandle, Manager, State,
    ipc::{Channel, InvokeBody, Request, Response},
};
use zeroize::Zeroizing;

use crate::Db;

#[derive(Debug, Serialize)]
#[serde(untagged)]
pub(crate) enum ChatError {
    Core(pimp_core::Error),
    Code {
        code: ErrorCode,
    },
    Backend {
        code: ErrorCode,
        failure: Failure,
    },
    Attachment {
        code: ErrorCode,
        reason: AttachmentError,
    },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub(crate) enum ErrorCode {
    #[serde(rename = "chat_busy")]
    Busy,
    #[serde(rename = "chat_failure")]
    Failure,
    #[serde(rename = "chat_storage")]
    Storage,
    #[serde(rename = "chat_damaged")]
    Damaged,
    #[serde(rename = "chat_not_found")]
    NotFound,
    #[serde(rename = "chat_worker")]
    Worker,
    #[serde(rename = "chat_attachment")]
    Attachment,
}

impl From<pimp_core::Error> for ChatError {
    fn from(error: pimp_core::Error) -> Self {
        Self::Core(error)
    }
}

impl From<io::Error> for ChatError {
    fn from(error: io::Error) -> Self {
        if let Some(reason) = error
            .get_ref()
            .and_then(|cause| cause.downcast_ref::<AttachmentError>())
        {
            return Self::Attachment {
                code: ErrorCode::Attachment,
                reason: *reason,
            };
        }
        let code = match error.kind() {
            io::ErrorKind::WouldBlock => ErrorCode::Busy,
            io::ErrorKind::InvalidData => ErrorCode::Damaged,
            io::ErrorKind::NotFound => ErrorCode::NotFound,
            _ => ErrorCode::Storage,
        };
        Self::Code { code }
    }
}

impl From<Failure> for ChatError {
    fn from(failure: Failure) -> Self {
        Self::Backend {
            code: ErrorCode::Failure,
            failure,
        }
    }
}

impl From<AttachmentError> for ChatError {
    fn from(reason: AttachmentError) -> Self {
        Self::Attachment {
            code: ErrorCode::Attachment,
            reason,
        }
    }
}

#[derive(Clone)]
pub(crate) struct Chat {
    folder: PathBuf,
    database: PathBuf,
    gate: Arc<Gate>,
    cancelled_search: Arc<Mutex<Option<Uuid>>>,
}

impl Chat {
    pub(crate) fn new(folder: PathBuf, database: PathBuf) -> Self {
        Self {
            folder,
            database,
            gate: Arc::default(),
            cancelled_search: Arc::default(),
        }
    }

    fn conversations(&self) -> Result<Conversations, ChatError> {
        let programs = Programs::desktop(
            &self.folder,
            self.database.clone(),
            &std::env::current_exe()?,
        )?;
        Ok(Conversations::new(
            self.folder.join("conversations"),
            programs,
        )?)
    }

    pub(crate) fn restore(&self) -> Result<Guard, ChatError> {
        self.gate.acquire(Activity::Restore)
    }

    pub(crate) fn shutdown(&self) {
        self.gate.shutdown(Duration::from_secs(2));
    }

    pub(crate) fn cleanup_attachments(&self) -> Result<(), ChatError> {
        Ok(self
            .conversations()?
            .cleanup_attachments(std::time::SystemTime::now())?)
    }
}

#[derive(Default)]
struct Gate {
    state: Mutex<GateState>,
    finished: Condvar,
    cancel_checks: AtomicBool,
}

#[derive(Default)]
struct GateState {
    closing: bool,
    activity: Option<Activity>,
    checks: usize,
}

enum Activity {
    Turn {
        cancel: Arc<AtomicBool>,
        id: Option<Uuid>,
    },
    Restore,
}

pub(crate) struct Guard(Arc<Gate>);

struct CheckGuard<'a>(&'a Gate);

impl Drop for CheckGuard<'_> {
    fn drop(&mut self) {
        self.0.lock().checks -= 1;
        self.0.finished.notify_all();
    }
}

impl Drop for Guard {
    fn drop(&mut self) {
        self.0.lock().activity = None;
        self.0.finished.notify_all();
    }
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub(crate) enum TurnStatus {
    Idle,
    Running { id: Option<Uuid> },
}

impl Gate {
    fn lock(&self) -> MutexGuard<'_, GateState> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn acquire(self: &Arc<Self>, activity: Activity) -> Result<Guard, ChatError> {
        let mut state = self.lock();
        if state.closing || state.activity.is_some() {
            return Err(ChatError::Code {
                code: ErrorCode::Busy,
            });
        }
        state.activity = Some(activity);
        Ok(Guard(self.clone()))
    }

    fn start(self: &Arc<Self>, id: Option<Uuid>) -> Result<(Guard, Arc<AtomicBool>), ChatError> {
        let cancel = Arc::new(AtomicBool::new(false));
        let guard = self.acquire(Activity::Turn {
            cancel: cancel.clone(),
            id,
        })?;
        Ok((guard, cancel))
    }

    fn set_id(&self, id: Uuid) {
        if let Some(Activity::Turn { id: current, .. }) = &mut self.lock().activity {
            *current = Some(id);
        }
    }

    fn check(&self) -> Result<CheckGuard<'_>, ChatError> {
        let mut state = self.lock();
        if state.closing {
            return Err(Failure::Cancelled.into());
        }
        state.checks += 1;
        Ok(CheckGuard(self))
    }

    fn status(&self) -> TurnStatus {
        match &self.lock().activity {
            Some(Activity::Turn { id, .. }) => TurnStatus::Running { id: *id },
            _ => TurnStatus::Idle,
        }
    }

    fn cancel(&self) {
        Self::cancel_turn(&self.lock());
    }

    fn cancel_turn(state: &GateState) {
        if let Some(Activity::Turn { cancel, .. }) = &state.activity {
            cancel.store(true, Ordering::Relaxed);
        }
    }

    fn shutdown(&self, timeout: Duration) {
        let mut state = self.lock();
        state.closing = true;
        Self::cancel_turn(&state);
        self.cancel_checks.store(true, Ordering::Relaxed);
        let _ = self.finished.wait_timeout_while(state, timeout, |state| {
            state.checks != 0 || matches!(state.activity, Some(Activity::Turn { .. }))
        });
    }
}

pub(crate) async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, ChatError> + Send + 'static,
) -> Result<T, ChatError> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|_| ChatError::Code {
            code: ErrorCode::Worker,
        })?
}

#[tauri::command]
pub(crate) async fn chat_status(
    chat: State<'_, Chat>,
    backend: Backend,
) -> Result<Status, ChatError> {
    let chat = chat.inner().clone();
    blocking(move || {
        let _check = chat.gate.check()?;
        Ok(chat
            .conversations()?
            .programs
            .status_until(backend, &chat.gate.cancel_checks)?)
    })
    .await
}

#[tauri::command]
pub(crate) async fn chat_set_key(backend: Backend, key: String) -> Result<(), ChatError> {
    let key = Zeroizing::new(key);
    blocking(move || Ok(backend.set_key(&key)?)).await
}

#[tauri::command]
pub(crate) async fn chat_clear_key(backend: Backend) -> Result<(), ChatError> {
    blocking(move || Ok(backend.clear_key()?)).await
}

#[tauri::command]
pub(crate) fn chat_models() -> &'static [ApiModels; 2] {
    pimp_chat::models()
}

// Runs outside the turn gate, so reading the list never holds a message back.
#[tauri::command]
pub(crate) async fn chat_model_choices(
    chat: State<'_, Chat>,
    backend: Backend,
) -> Result<Vec<Choice>, ChatError> {
    let chat = chat.inner().clone();
    blocking(move || {
        let _check = chat.gate.check()?;
        Ok(chat
            .conversations()?
            .programs
            .choices_until(backend, &chat.gate.cancel_checks)?)
    })
    .await
}

#[tauri::command]
pub(crate) async fn chat_list(
    chat: State<'_, Chat>,
    query: Option<String>,
    search_id: Uuid,
) -> Result<Vec<Entry>, ChatError> {
    let chat = chat.inner().clone();
    blocking(move || {
        Ok(chat
            .conversations()?
            .search_until(query.as_deref().unwrap_or_default(), || {
                *chat.cancelled_search.lock().unwrap() == Some(search_id)
            })?)
    })
    .await
}

#[tauri::command]
pub(crate) fn chat_cancel_search(chat: State<'_, Chat>, search_id: Uuid) {
    *chat.cancelled_search.lock().unwrap() = Some(search_id);
}

#[tauri::command]
pub(crate) async fn chat_rename(
    chat: State<'_, Chat>,
    id: Uuid,
    title: String,
) -> Result<(), ChatError> {
    let chat = chat.inner().clone();
    blocking(move || Ok(chat.conversations()?.rename(id, &title)?)).await
}

#[tauri::command]
pub(crate) async fn chat_open(chat: State<'_, Chat>, id: Uuid) -> Result<Conversation, ChatError> {
    let chat = chat.inner().clone();
    blocking(move || Ok(chat.conversations()?.open(id)?)).await
}

#[tauri::command]
pub(crate) async fn chat_delete(
    chat: State<'_, Chat>,
    id: Uuid,
) -> Result<pimp_chat::Deleted, ChatError> {
    let chat = chat.inner().clone();
    blocking(move || Ok(chat.conversations()?.delete(id)?)).await
}

#[tauri::command]
pub(crate) async fn chat_attach(
    chat: State<'_, Chat>,
    request: Request<'_>,
) -> Result<Attachment, ChatError> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err(AttachmentError::InvalidFrame.into());
    };
    if bytes.len() > MAX_ATTACHMENT_FRAME {
        return Err(AttachmentError::TooLarge.into());
    }
    let bytes = bytes.clone();
    let chat = chat.inner().clone();
    blocking(move || Ok(chat.conversations()?.attach(&bytes)?)).await
}

#[tauri::command]
pub(crate) async fn chat_attachment(
    chat: State<'_, Chat>,
    id: Uuid,
) -> Result<Response, ChatError> {
    let chat = chat.inner().clone();
    blocking(move || Ok(Response::new(chat.conversations()?.attachment(id)?))).await
}

#[tauri::command]
pub(crate) async fn chat_discard(chat: State<'_, Chat>, id: Uuid) -> Result<(), ChatError> {
    let chat = chat.inner().clone();
    blocking(move || Ok(chat.conversations()?.discard(id)?)).await
}

#[derive(serde::Deserialize)]
pub(crate) struct SendRequest {
    id: Option<Uuid>,
    backend: Backend,
    model: Option<String>,
    text: String,
    #[serde(default)]
    project: ProjectChoice,
    #[serde(default)]
    attachments: Vec<Uuid>,
}

#[tauri::command]
pub(crate) async fn chat_proposal(
    chat: State<'_, Chat>,
    id: Uuid,
    proposal_id: Uuid,
    action: pimp_core::memory::ProposalAction,
) -> Result<pimp_core::memory::Proposal, ChatError> {
    let chat = chat.inner().clone();
    blocking(move || {
        chat.conversations()?
            .chat_proposal(id, proposal_id, action)
            .map_err(|error| match error.downcast::<pimp_core::Error>() {
                Ok(error) => ChatError::Core(error),
                Err(error) => error.into(),
            })
    })
    .await
}

#[tauri::command]
pub(crate) async fn chat_send(
    app: AppHandle,
    chat: State<'_, Chat>,
    request: SendRequest,
    channel: Channel<Event>,
) -> Result<Conversation, ChatError> {
    let chat = chat.inner().clone();
    let (guard, cancel) = chat.gate.start(request.id)?;
    blocking(move || {
        let _guard = guard;
        let db = app.state::<Db>();
        db.with(|state, path| state.open(&db.folder, path).map(|_| ()))?;
        Ok(chat.conversations()?.send_turn(
            request.id,
            request.backend,
            request.model.as_deref().unwrap_or_default(),
            &request.text,
            request.project,
            &request.attachments,
            |event| {
                if let Event::Started(id) = &event {
                    chat.gate.set_id(*id);
                }
                // Reloading the web view can disconnect this receiver.
                let _ = channel.send(event);
            },
            &cancel,
        )?)
    })
    .await
}

#[tauri::command]
pub(crate) fn chat_status_turn(chat: State<'_, Chat>) -> TurnStatus {
    chat.gate.status()
}

#[tauri::command]
pub(crate) fn chat_cancel(chat: State<'_, Chat>) {
    chat.gate.cancel();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn attachment_wire_errors_and_legacy_send_arguments() {
        let request: SendRequest = serde_json::from_value(serde_json::json!({
            "backend":"claude","text":"fictional"
        }))
        .unwrap();
        assert!(request.attachments.is_empty());
        assert_eq!(request.project, ProjectChoice::Keep);
        let error = ChatError::from(io::Error::from(AttachmentError::InvalidFrame));
        assert_eq!(
            serde_json::to_value(error).unwrap(),
            serde_json::json!({
                "code":"chat_attachment","reason":"invalid_frame"
            })
        );
        assert_eq!(
            serde_json::to_value(Failure::FileRejected).unwrap(),
            "file_rejected"
        );
    }

    #[test]
    fn send_project_choices_are_distinct() {
        for (project, expected) in [
            (serde_json::json!({"type":"keep"}), ProjectChoice::Keep),
            (
                serde_json::json!({"type":"general"}),
                ProjectChoice::General,
            ),
            (
                serde_json::json!({"type":"project","id":42}),
                ProjectChoice::Project { id: 42 },
            ),
        ] {
            let request: SendRequest = serde_json::from_value(serde_json::json!({
                "backend":"claude","text":"fictional","project":project
            }))
            .unwrap();
            assert_eq!(request.project, expected);
        }
    }

    fn busy(error: ChatError) {
        assert!(matches!(
            error,
            ChatError::Code {
                code: ErrorCode::Busy
            }
        ));
    }

    #[test]
    fn turns_and_restore_exclude_each_other_and_allow_cancellation_after_reload() {
        let chat = Chat::new(PathBuf::new(), PathBuf::new());
        let (turn, cancel) = chat.gate.start(None).unwrap();
        busy(chat.gate.start(None).err().unwrap());
        busy(chat.restore().err().unwrap());
        assert_eq!(chat.gate.status(), TurnStatus::Running { id: None });
        let id = Uuid::new_v4();
        chat.gate.set_id(id);
        assert_eq!(
            chat.clone().gate.status(),
            TurnStatus::Running { id: Some(id) }
        );
        chat.clone().gate.cancel();
        assert!(cancel.load(Ordering::Relaxed));
        drop(turn);
        let restore = chat.restore().unwrap();
        busy(chat.gate.start(None).err().unwrap());
        drop(restore);
        assert!(chat.gate.start(None).is_ok());
    }

    #[test]
    fn chat_wire_values_are_tagged_and_catalog_matches_api_defaults() {
        let models = serde_json::to_value(chat_models()).unwrap();
        assert_eq!(models[0]["backend"], "open_ai_api");
        assert_eq!(models[0]["default"], "gpt-6.3-astra");
        assert_eq!(models[1]["default"], "claude-opus-5-6");
        for group in models.as_array().unwrap() {
            assert_eq!(group["prices_checked"], "2026-12-28");
            assert_eq!(group["default"], group["choices"][0]["id"]);
        }
        assert_eq!(
            models[1]["choices"][2]["long_prompt"]["above_input_tokens"],
            100_000
        );
        let damaged = Entry::Damaged {
            id: None,
            file: PathBuf::from("/fictional/path"),
        };
        assert_eq!(
            serde_json::to_value(damaged).unwrap(),
            serde_json::json!({"type": "damaged", "id": null})
        );
        let id = Uuid::new_v4();
        assert_eq!(
            serde_json::to_value(Event::Started(id)).unwrap(),
            serde_json::json!({"type":"started", "data":id})
        );
    }

    #[test]
    fn shutdown_cancels_and_waits_for_the_worker() {
        let gate = Arc::new(Gate::default());
        let (turn, cancel) = gate.start(None).unwrap();
        std::thread::scope(|scope| {
            scope.spawn(move || {
                let until = std::time::Instant::now() + Duration::from_secs(2);
                while !cancel.load(Ordering::Relaxed) {
                    assert!(std::time::Instant::now() < until);
                    std::thread::sleep(Duration::from_millis(1));
                }
                drop(turn);
            });
            gate.shutdown(Duration::from_secs(2));
            assert_eq!(gate.status(), TurnStatus::Idle);
            busy(gate.start(None).err().unwrap());
        });
    }

    #[test]
    fn shutdown_waits_for_checks_that_do_not_hold_the_turn_gate() {
        let gate = Arc::new(Gate::default());
        let check = gate.check().unwrap();
        drop(gate.start(None).unwrap());
        std::thread::scope(|scope| {
            scope.spawn(|| {
                let until = std::time::Instant::now() + Duration::from_secs(1);
                while !gate.cancel_checks.load(Ordering::Relaxed) {
                    assert!(std::time::Instant::now() < until);
                    std::thread::sleep(Duration::from_millis(1));
                }
                std::thread::sleep(Duration::from_millis(10));
                drop(check);
            });
            gate.shutdown(Duration::from_secs(2));
            assert_eq!(gate.lock().checks, 0);
            assert!(gate.check().is_err());
        });
    }

    #[tokio::test]
    async fn blocking_turn_can_run_its_own_runtime_and_releases_after_panic() {
        let gate = Arc::new(Gate::default());
        let (turn, _) = gate.start(None).unwrap();
        let result = blocking::<()>(move || {
            let _turn = turn;
            let runtime = tokio::runtime::Builder::new_current_thread()
                .build()
                .unwrap();
            runtime.block_on(async { tokio::task::yield_now().await });
            Ok(())
        })
        .await;
        assert!(result.is_ok());

        let (turn, _) = gate.start(None).unwrap();
        let result = blocking::<()>(move || {
            let _turn = turn;
            panic!("fictional worker panic");
        })
        .await;
        assert!(matches!(
            result,
            Err(ChatError::Code {
                code: ErrorCode::Worker
            })
        ));
        assert!(gate.start(None).is_ok());
    }
}
