//! What an assistant may write (ADR 0019): partial updates, never a deletion.

use crate::{
    Error, Result, Store,
    backup::DailyBackups,
    history::{self, Item, State},
    model::{Action, FieldValue, Id, NewStage, Priority, Snapshot, TaskLink},
    store::{apply, field_area, stage_area},
};
use chrono::{DateTime, NaiveDate, NaiveTime, Utc};
use chrono_tz::Tz;
use rusqlite::{Transaction, TransactionBehavior};
use serde::{Deserialize, Deserializer};
use serde_json::Value;
use std::{collections::BTreeMap, fs::File, path::Path};

/// Without an id the item is created. An absent or null value stays as it is, so a text
/// is cleared with an empty string and a date with its `clear_` flag.
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum AgentAction {
    CreateArea(NewArea),
    SaveProject(ProjectPatch),
    SaveTask(TaskPatch),
    SaveDeadline(DeadlinePatch),
    SaveLink(LinkPatch),
}

#[derive(Debug, Clone, Default, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(default, deny_unknown_fields)]
pub struct ProjectPatch {
    /// Project ID to update. Omit or pass null to create a new project.
    pub id: Option<Id>,
    /// Stage ID. Required for a new project; also decides the area, which never changes.
    pub stage_id: Option<Id>,
    /// Project name. Required for a new project; cannot be blank. Absent or null stays unchanged.
    pub name: Option<String>,
    /// Project notes. Absent or null stays unchanged; pass "" to clear.
    pub notes: Option<String>,
    /// Awaited reply note. Absent or null stays unchanged; pass "" to clear.
    pub waiting: Option<String>,
    /// Only these fields change; pass "" as the value to clear one.
    #[serde(deserialize_with = "list")]
    pub values: Vec<FieldValue>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(default, deny_unknown_fields)]
pub struct TaskPatch {
    /// Task ID to update. Omit or pass null to create a new task.
    pub id: Option<Id>,
    /// Task title. Required for a new task; cannot be blank. Absent or null stays unchanged.
    pub title: Option<String>,
    /// Task notes. Absent or null stays unchanged; pass "" to clear.
    pub notes: Option<String>,
    /// Task priority (high, normal, or low). Defaults to normal when creating; absent or null stays unchanged.
    pub priority: Option<Priority>,
    /// Due date (YYYY-MM-DD). Absent or null stays unchanged.
    pub due: Option<NaiveDate>,
    /// Set true to remove the due date.
    #[serde(deserialize_with = "flag")]
    #[cfg_attr(feature = "schema", schemars(with = "Option<bool>"))]
    pub clear_due: bool,
    /// Mark the task done (true) or open (false). Absent or null stays unchanged.
    pub done: Option<bool>,
    /// Mark the task starred (true) or unstarred (false). Absent or null stays unchanged.
    pub starred: Option<bool>,
    /// Added to the task's projects, or changes the note of one already linked. At least one project is required when creating.
    #[serde(deserialize_with = "list")]
    pub projects: Vec<TaskLinkPatch>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(default, deny_unknown_fields)]
pub struct DeadlinePatch {
    /// Deadline ID to update. Omit or pass null to create a new deadline.
    pub id: Option<Id>,
    /// Project ID. Required only for a new deadline; cannot move an existing one.
    pub project_id: Option<Id>,
    /// Deadline label. Required for a new deadline; cannot be blank. Absent or null stays unchanged.
    pub label: Option<String>,
    /// Deadline date (YYYY-MM-DD). Required for a new deadline. Absent or null stays unchanged.
    pub date: Option<NaiveDate>,
    /// Optional deadline time (HH:MM:SS). Absent or null stays unchanged.
    pub time: Option<NaiveTime>,
    /// Optional IANA time zone (for example Europe/Rome). Absent or null stays unchanged.
    #[cfg_attr(feature = "schema", schemars(with = "Option<String>"))]
    pub zone: Option<Tz>,
    /// Removes the time and its zone.
    #[serde(deserialize_with = "flag")]
    #[cfg_attr(feature = "schema", schemars(with = "Option<bool>"))]
    pub clear_time: bool,
    /// A changed date, time, or zone becomes unverified unless this is set to true.
    pub verified: Option<bool>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(default, deny_unknown_fields)]
pub struct LinkPatch {
    /// Link ID to update. Omit or pass null to create a new link.
    pub id: Option<Id>,
    /// Project ID. Required only for a new link; cannot move an existing one.
    pub project_id: Option<Id>,
    /// Link title. Required for a new link; cannot be blank. Absent or null stays unchanged.
    pub title: Option<String>,
    /// Link URL (http, https, or mailto). Required for a new link. Absent or null stays unchanged.
    pub url: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct TaskLinkPatch {
    /// Project ID to link to this task.
    pub project_id: Id,
    /// Note specific to this project. Absent or null keeps an existing note (or "" on a new link); pass "" to clear.
    pub note: Option<String>,
}

/// Folds Turkish characters so ASCII and Turkish spellings match regardless of case.
pub fn fold_turkish(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for ch in text.chars() {
        match ch {
            'İ' | 'I' | 'ı' | 'i' => out.push('i'),
            'Ş' | 'ş' => out.push('s'),
            'Ğ' | 'ğ' => out.push('g'),
            'Ü' | 'ü' => out.push('u'),
            'Ö' | 'ö' => out.push('o'),
            'Ç' | 'ç' => out.push('c'),
            '\u{0307}' => {}
            _ => out.extend(ch.to_lowercase()),
        }
    }
    out
}

#[derive(Debug, Clone, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct NewArea {
    pub name: String,
    #[cfg_attr(feature = "schema", schemars(length(min = 1, max = 8)))]
    pub stages: Vec<NewStage>,
    #[serde(default)]
    #[cfg_attr(feature = "schema", schemars(length(max = 8)))]
    pub fields: Vec<String>,
}

fn create_area(tx: &Transaction, area: NewArea, now: DateTime<Utc>) -> Result<Id> {
    let NewArea {
        name,
        stages,
        fields,
    } = area;
    if stages.len() > 8 || fields.len() > 8 {
        return Err(Error::Invalid(
            "An assistant can create up to eight stages and eight fields.",
        ));
    }
    let key = fold_turkish(crate::store::required(&name)?);
    let mut names = tx.prepare("SELECT name FROM areas")?;
    for existing in names.query_map([], |row| row.get::<_, String>(0))? {
        let existing = existing?;
        if fold_turkish(existing.trim()) == key {
            return Err(Error::ExistingArea(existing));
        }
    }
    let area_id = apply(tx, Action::CreateArea { name, stages }, now)?.ok_or(Error::NotFound)?;
    for name in fields {
        apply(
            tx,
            Action::SaveField {
                id: None,
                area_id,
                name,
                colored: false,
            },
            now,
        )?;
    }
    Ok(area_id)
}

/// Assistants often send null for an argument they leave out.
fn list<'de, D: Deserializer<'de>, T: Deserialize<'de>>(
    deserializer: D,
) -> std::result::Result<Vec<T>, D::Error> {
    Ok(Option::deserialize(deserializer)?.unwrap_or_default())
}

fn flag<'de, D: Deserializer<'de>>(deserializer: D) -> std::result::Result<bool, D::Error> {
    Ok(Option::deserialize(deserializer)?.unwrap_or_default())
}

/// The only way in for an assistant: it can read and patch, and has no way to delete.
/// Never creates or upgrades a database. Close it after each call, because restoring a
/// backup waits for it.
pub struct AgentStore {
    // Closed before the lock is released.
    pub(crate) store: Store,
    _lock: File,
}

impl AgentStore {
    pub fn open(path: impl AsRef<Path>) -> Result<Self> {
        let path = path.as_ref();
        if !path.is_file() {
            return Err(Error::NoDatabase);
        }
        let lock = crate::lock::acquire(path, false)?;
        Ok(Self {
            store: Store::open_existing(path)?,
            _lock: lock,
        })
    }

    pub fn snapshot(&self, now: DateTime<Utc>, zone: Tz) -> Result<Snapshot> {
        self.store.snapshot(now, zone)
    }

    pub fn application_id(&self) -> Result<i32> {
        crate::backup::application_id(&self.store.db)
    }

    /// A chat's committed history entries, only in the database where it ran.
    pub fn turn_change_ids(&self, application_id: i32, turn: &str) -> Result<Vec<Id>> {
        if self.application_id()? != application_id {
            return Ok(vec![]);
        }
        history::turn_change_ids(&self.store.db, turn)
    }

    pub fn backup_daily(&self, backups: &mut DailyBackups, path: &Path, day: NaiveDate) {
        backups.ensure(&self.store, path, day);
    }

    /// Applies one change and records it in the history. Returns the item's id.
    pub fn apply(&mut self, agent: &str, action: AgentAction, now: DateTime<Utc>) -> Result<Id> {
        self.apply_cancellable(agent, action, now, || false)
    }

    pub fn apply_cancellable(
        &mut self,
        agent: &str,
        action: AgentAction,
        now: DateTime<Utc>,
        cancelled: impl Fn() -> bool,
    ) -> Result<Id> {
        self.apply_for_turn(agent, action, now, cancelled, None)
    }

    pub fn apply_for_turn(
        &mut self,
        agent: &str,
        action: AgentAction,
        now: DateTime<Utc>,
        cancelled: impl Fn() -> bool,
        chat_turn: Option<&str>,
    ) -> Result<Id> {
        let tx = self
            .store
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        if cancelled() {
            return Err(Error::Cancelled);
        }
        let (item, id, before) = match action {
            AgentAction::CreateArea(area) => (Item::Area, create_area(&tx, area, now)?, None),
            AgentAction::SaveProject(p) => patch(&tx, now, Item::Project, p.id, |state| {
                project(&tx, state, p)
            })?,
            AgentAction::SaveTask(p) => {
                patch(&tx, now, Item::Task, p.id, |state| task(state, p, now))?
            }
            AgentAction::SaveDeadline(p) => {
                patch(&tx, now, Item::Deadline, p.id, |state| deadline(state, p))?
            }
            AgentAction::SaveLink(p) => patch(&tx, now, Item::Link, p.id, |state| link(state, p))?,
        };
        history::record(
            &tx,
            history::Origin { agent, chat_turn },
            item,
            id,
            before,
            now,
        )?;
        if cancelled() {
            return Err(Error::Cancelled);
        }
        tx.commit()?;
        Ok(id)
    }
}

fn patch(
    tx: &Transaction,
    now: DateTime<Utc>,
    item: Item,
    id: Option<Id>,
    edit: impl FnOnce(&mut State) -> Result<()>,
) -> Result<(Item, Id, Option<State>)> {
    let before = id
        .map(|id| history::state(tx, item, id)?.ok_or(Error::NotFound))
        .transpose()?;
    let mut state = before.clone().unwrap_or_else(|| item.blank());
    edit(&mut state)?;
    Ok((item, history::write(tx, item, id, &state, now)?, before))
}

fn set<T: serde::Serialize>(state: &mut State, key: &str, value: Option<T>) -> Result<()> {
    if let Some(value) = value {
        history::put(state, key, serde_json::to_value(value)?);
    }
    Ok(())
}

fn owner(state: &mut State, id: Option<Id>, project: Option<Id>) -> Result<()> {
    if id.is_some() && project.is_some_and(|p| history::get(state, "project_id") != p) {
        return Err(Error::Invalid("An item cannot move to another project."));
    }
    set(state, "project_id", project)
}

fn project(tx: &Transaction, state: &mut State, patch: ProjectPatch) -> Result<()> {
    if patch.id.is_none() && patch.stage_id.is_none() {
        return Err(Error::Invalid("A new project needs a stage."));
    }
    set(state, "stage", patch.stage_id)?;
    set(state, "name", patch.name)?;
    set(state, "notes", patch.notes)?;
    set(state, "waiting", patch.waiting)?;
    let mut seen = BTreeMap::new();
    for FieldValue { field_id, value } in patch.values {
        if seen.insert(field_id, ()).is_some() {
            return Err(Error::Invalid("Duplicate field."));
        }
        let value = value.trim();
        // Nonempty values are checked when saving the project.
        if value.is_empty() {
            let stage = history::get(state, "stage")
                .as_i64()
                .ok_or(Error::NotFound)?;
            if field_area(tx, field_id)? != Some(stage_area(tx, stage)?) {
                return Err(Error::Invalid("Field does not belong to the area."));
            }
        }
        history::put(
            state,
            &format!("value:{field_id}"),
            (!value.is_empty()).then_some(value).into(),
        );
    }
    Ok(())
}

fn task(state: &mut State, patch: TaskPatch, now: DateTime<Utc>) -> Result<()> {
    set(state, "title", patch.title)?;
    set(state, "notes", patch.notes)?;
    set(state, "priority", patch.priority)?;
    if patch.clear_due {
        history::put(state, "due", Value::Null);
    }
    set(state, "due", patch.due)?;
    set(state, "starred", patch.starred)?;
    if let Some(done) = patch.done
        && done == history::get(state, "done").is_null()
    {
        history::put(state, "done", done.then(|| now.to_rfc3339()).into());
    }
    for TaskLinkPatch { project_id, note } in patch.projects {
        let key = format!("project:{project_id}");
        if note.is_some() || !state.contains_key(&key) {
            history::put(state, &key, note.unwrap_or_default().into());
        }
    }
    Ok(())
}

fn deadline(state: &mut State, patch: DeadlinePatch) -> Result<()> {
    owner(state, patch.id, patch.project_id)?;
    let moment = |s: &State| ["date", "time", "zone"].map(|key| history::get(s, key).clone());
    let old = moment(state);
    set(state, "label", patch.label)?;
    set(state, "date", patch.date)?;
    if patch.clear_time {
        history::put(state, "time", Value::Null);
        history::put(state, "zone", Value::Null);
    }
    set(state, "time", patch.time)?;
    set(state, "zone", patch.zone)?;
    let verified = patch
        .verified
        .or_else(|| (moment(state) != old).then_some(false));
    set(state, "verified", verified)
}

fn link(state: &mut State, patch: LinkPatch) -> Result<()> {
    owner(state, patch.id, patch.project_id)?;
    set(state, "title", patch.title)?;
    set(state, "url", patch.url)
}

/// Turns a full state back into the normal write, so every rule stays in one place.
pub(crate) fn action(
    tx: &Transaction,
    item: Item,
    id: Option<Id>,
    state: &State,
) -> Result<Action> {
    fn read<T: serde::de::DeserializeOwned>(state: &State, key: &str) -> Result<T> {
        serde_json::from_value(history::get(state, key).clone())
            .map_err(|_| Error::Invalid("A required value is missing."))
    }
    fn keyed(state: &State, prefix: &str) -> Vec<(Id, String)> {
        state
            .iter()
            .filter_map(|(key, value)| {
                Some((
                    key.strip_prefix(prefix)?.parse().ok()?,
                    value.as_str()?.to_owned(),
                ))
            })
            .collect()
    }
    Ok(match item {
        Item::Area => return Err(Error::Invalid("Areas cannot be edited by assistants.")),
        Item::Project => {
            let stage_id = read(state, "stage")?;
            Action::SaveProject {
                id,
                area_id: stage_area(tx, stage_id)?,
                stage_id,
                name: read(state, "name")?,
                notes: read(state, "notes")?,
                waiting: read(state, "waiting")?,
                values: keyed(state, "value:")
                    .into_iter()
                    .map(|(field_id, value)| FieldValue { field_id, value })
                    .collect(),
            }
        }
        Item::Task => Action::SaveTask {
            id,
            title: read(state, "title")?,
            notes: read(state, "notes")?,
            priority: read(state, "priority")?,
            due: read(state, "due")?,
            projects: keyed(state, "project:")
                .into_iter()
                .map(|(project_id, note)| TaskLink { project_id, note })
                .collect(),
        },
        Item::Deadline => Action::SaveDeadline {
            id,
            project_id: read(state, "project_id")?,
            label: read(state, "label")?,
            date: read(state, "date")?,
            time: read(state, "time")?,
            zone: read(state, "zone")?,
            verified: read(state, "verified")?,
        },
        Item::Link => Action::SaveLink {
            id,
            project_id: read(state, "project_id")?,
            title: read(state, "title")?,
            url: read(state, "url")?,
        },
    })
}

pub(crate) fn save(
    tx: &Transaction,
    item: Item,
    id: Option<Id>,
    state: &State,
    now: DateTime<Utc>,
) -> Result<Id> {
    let created = apply(tx, action(tx, item, id, state)?, now)?;
    id.or(created).ok_or(Error::NotFound)
}
