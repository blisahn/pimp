//! The history of assistant changes and their undo (ADR 0019).
//!
//! An item is compared and stored as a flat map of values. A project's position is left
//! out: it shifts for unrelated reasons.

use crate::{
    Error, Result, Store, agent,
    model::{Action, Id},
    store::apply,
};
use chrono::{DateTime, Utc};
use rusqlite::{OptionalExtension, Transaction, params};
use serde::Serialize;
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};

const MOMENT: [&str; 4] = ["date", "time", "zone", "verified"];

/// An absent value is represented by a missing key in live state and by null
/// when the history needs to distinguish it from a value it never recorded.
pub(crate) type State = BTreeMap<String, Value>;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Item {
    Area,
    Project,
    Task,
    Deadline,
    Link,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Change {
    pub id: Id,
    pub at: DateTime<Utc>,
    pub agent: String,
    pub item: Item,
    pub item_id: Id,
    /// The current title, or the last known one.
    pub title: String,
    /// Names of the projects it belongs to; empty for a project.
    pub projects: Vec<String>,
    pub created: bool,
    pub fields: Vec<FieldChange>,
    pub undone: bool,
    /// False when the item was changed since.
    pub can_undo: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct FieldChange {
    /// A code such as `notes`, `stage`, `value` or `project`.
    pub field: String,
    /// The field's or project's name, for `value` and `project`.
    pub name: Option<String>,
    pub old: Value,
    pub new: Value,
}

impl Item {
    fn code(self) -> &'static str {
        match self {
            Self::Area => "area",
            Self::Project => "project",
            Self::Task => "task",
            Self::Deadline => "deadline",
            Self::Link => "link",
        }
    }

    fn parse(code: &str) -> Result<Self> {
        [
            Self::Area,
            Self::Project,
            Self::Task,
            Self::Deadline,
            Self::Link,
        ]
        .into_iter()
        .find(|item| item.code() == code)
        .ok_or(Error::Storage(rusqlite::Error::InvalidQuery))
    }

    fn title_key(self) -> &'static str {
        match self {
            Self::Area | Self::Project => "name",
            Self::Deadline => "label",
            Self::Task | Self::Link => "title",
        }
    }

    /// The defaults of a new item.
    pub(crate) fn blank(self) -> State {
        let value = match self {
            Self::Project => json!({"notes": "", "waiting": ""}),
            Self::Task => json!({"notes": "", "priority": "normal", "starred": false}),
            Self::Deadline => json!({"verified": false}),
            Self::Area | Self::Link => json!({}),
        };
        serde_json::from_value(value).expect("the defaults are an object")
    }
}

pub(crate) fn get<'a>(state: &'a State, key: &str) -> &'a Value {
    state.get(key).unwrap_or(&Value::Null)
}

pub(crate) fn put(state: &mut State, key: &str, value: Value) {
    if value.is_null() {
        state.remove(key);
    } else {
        state.insert(key.into(), value);
    }
}

fn keyed(tx: &Transaction, state: &mut State, prefix: &str, sql: &str, id: Id) -> Result<()> {
    let mut stmt = tx.prepare(sql)?;
    let mut rows = stmt.query([id])?;
    while let Some(row) = rows.next()? {
        let key: Id = row.get(0)?;
        put(
            state,
            &format!("{prefix}{key}"),
            row.get::<_, String>(1)?.into(),
        );
    }
    Ok(())
}

pub(crate) fn state(tx: &Transaction, item: Item, id: Id) -> Result<Option<State>> {
    let sql = match item {
        Item::Area => {
            "SELECT json_object('name',name,
                'stages',json((SELECT json_group_array(json_object('id',id,'name',name,'closed',closed) ORDER BY position)
                          FROM stages WHERE area_id=areas.id)),
                'fields',json((SELECT json_group_array(json_object('id',id,'name',name,'colored',colored) ORDER BY position)
                          FROM fields WHERE area_id=areas.id)))
             FROM areas WHERE id=?"
        }
        Item::Project => {
            "SELECT json_object('stage',stage_id,'name',name,'notes',notes,'waiting',waiting)
             FROM projects WHERE id=?"
        }
        Item::Task => {
            "SELECT json_object('title',title,'notes',notes,'priority',priority,'due',due,
             'done',done_at,'starred',json(iif(starred,'true','false'))) FROM tasks WHERE id=?"
        }
        Item::Deadline => {
            "SELECT json_object('project_id',project_id,'label',label,'date',date,'time',time,
             'zone',zone,'verified',json(iif(verified,'true','false'))) FROM deadlines WHERE id=?"
        }
        Item::Link => {
            "SELECT json_object('project_id',project_id,'title',title,'url',url)
             FROM links WHERE id=?"
        }
    };
    let Some(text) = tx
        .query_row(sql, [id], |r| r.get::<_, String>(0))
        .optional()?
    else {
        return Ok(None);
    };
    let mut state: State = serde_json::from_str(&text)?;
    state.retain(|_, value| !value.is_null());
    match item {
        Item::Project => keyed(
            tx,
            &mut state,
            "value:",
            "SELECT field_id,value FROM project_values WHERE project_id=?",
            id,
        )?,
        Item::Task => keyed(
            tx,
            &mut state,
            "project:",
            "SELECT project_id,note FROM task_links WHERE task_id=?",
            id,
        )?,
        _ => {}
    }
    Ok(Some(state))
}

/// Saves a full state through the normal write and keeps an exact completion time.
pub(crate) fn write(
    tx: &Transaction,
    item: Item,
    id: Option<Id>,
    state: &State,
    now: DateTime<Utc>,
) -> Result<Id> {
    let id = agent::save(tx, item, id, state, now)?;
    if item == Item::Task {
        tx.execute(
            "UPDATE tasks SET done_at=?,starred=? WHERE id=?",
            params![
                get(state, "done").as_str(),
                get(state, "starred").as_bool().unwrap_or(false),
                id
            ],
        )?;
    }
    Ok(id)
}

pub(crate) struct Origin<'a> {
    pub agent: &'a str,
    pub chat_turn: Option<&'a str>,
}

/// Compares with what was really stored, so trimmed or ignored input leaves no entry.
pub(crate) fn record(
    tx: &Transaction,
    origin: Origin<'_>,
    item: Item,
    id: Id,
    before: Option<State>,
    now: DateTime<Utc>,
) -> Result<()> {
    let mut after = state(tx, item, id)?.ok_or(Error::NotFound)?;
    let title = title(item, &after);
    let before = match before {
        None => None,
        Some(mut before) => {
            let moment_changed = item == Item::Deadline
                && MOMENT
                    .iter()
                    .any(|key| get(&before, key) != get(&after, key));
            let same: Vec<_> = before
                .iter()
                .filter(|(key, value)| {
                    after.get(*key) == Some(*value)
                        && !(moment_changed && MOMENT.contains(&key.as_str()))
                })
                .map(|(key, _)| key.clone())
                .collect();
            for key in same {
                before.remove(&key);
                after.remove(&key);
            }
            if before.is_empty() && after.is_empty() {
                return Ok(());
            }
            if moment_changed {
                // Record the whole moment, including absent time or zone.
                for key in MOMENT {
                    before.entry(key.into()).or_insert(Value::Null);
                    after.entry(key.into()).or_insert(Value::Null);
                }
            }
            Some(serde_json::to_string(&before)?)
        }
    };
    let agent: String = origin.agent.trim().chars().take(100).collect();
    tx.execute(
        "INSERT INTO changes(at,agent,item,item_id,title,before,after,chat_turn) VALUES (?,?,?,?,?,?,?,?)",
        params![
            now.to_rfc3339(),
            agent,
            item.code(),
            id,
            title,
            before,
            serde_json::to_string(&after)?,
            origin.chat_turn
        ],
    )?;
    Ok(())
}

fn title(item: Item, state: &State) -> String {
    get(state, item.title_key())
        .as_str()
        .unwrap_or_default()
        .to_owned()
}

struct Entry {
    id: Id,
    at: String,
    agent: String,
    item: Item,
    item_id: Id,
    title: String,
    before: Option<State>,
    after: State,
    undone: bool,
}

impl Entry {
    const COLUMNS: &str = "id,at,agent,item,item_id,title,before,after,undone_at IS NOT NULL";

    fn by_id(tx: &Transaction, id: Id) -> Result<Option<Self>> {
        let mut stmt =
            tx.prepare_cached(&format!("SELECT {} FROM changes WHERE id=?", Self::COLUMNS))?;
        let mut rows = stmt.query([id])?;
        rows.next()?.map(Self::read).transpose()
    }

    fn read(row: &rusqlite::Row) -> Result<Self> {
        Ok(Self {
            id: row.get(0)?,
            at: row.get(1)?,
            agent: row.get(2)?,
            item: Item::parse(&row.get::<_, String>(3)?)?,
            item_id: row.get(4)?,
            title: row.get(5)?,
            before: row
                .get::<_, Option<String>>(6)?
                .map(|text| serde_json::from_str(&text))
                .transpose()?,
            after: serde_json::from_str(&row.get::<_, String>(7)?)?,
            undone: row.get(8)?,
        })
    }

    fn keys(&self) -> BTreeSet<&String> {
        self.before
            .iter()
            .flat_map(State::keys)
            .chain(self.after.keys())
            .collect()
    }

    /// The current state, unless this change is undone or something changed since.
    fn undoable(&self, tx: &Transaction) -> Result<Option<State>> {
        if self.undone {
            return Ok(None);
        }
        let Some(current) = state(tx, self.item, self.item_id)? else {
            return Ok(None);
        };
        let intact = match &self.before {
            Some(before) => {
                self.keys()
                    .into_iter()
                    .all(|key| get(&current, key) == get(&self.after, key))
                    && restorable(tx, before)?
                    // Undoing a new link must not leave the task without a project.
                    && (self.item != Item::Task
                        || current.keys().any(|key| {
                            key.starts_with("project:")
                                && (before.contains_key(key) || !self.after.contains_key(key))
                        }))
            }
            None => {
                current == self.after
                    && (self.item != Item::Area
                        || !tx.query_row(
                            "SELECT EXISTS(SELECT 1 FROM projects p JOIN stages s ON s.id=p.stage_id WHERE s.area_id=?)",
                            [self.item_id], |r| r.get::<_, bool>(0),
                        )?)
                    && (self.item != Item::Project
                        || !tx.query_row(
                            "SELECT EXISTS(SELECT 1 FROM deadlines WHERE project_id=?1)
                             OR EXISTS(SELECT 1 FROM links WHERE project_id=?1)
                             OR EXISTS(SELECT 1 FROM task_links WHERE project_id=?1)
                             OR EXISTS(SELECT 1 FROM memories WHERE project_id=?1)
                             OR EXISTS(SELECT 1 FROM memory_skips WHERE project_id=?1)",
                            [self.item_id],
                            |r| r.get::<_, bool>(0),
                        )?)
            }
        };
        Ok(intact.then_some(current))
    }
}

/// Whether the stage and fields that the old values refer to still exist.
fn restorable(tx: &Transaction, before: &State) -> Result<bool> {
    for (key, value) in before {
        let found = if key == "stage" {
            name(tx, "stages", value.as_i64().unwrap_or_default())?
        } else if let Some(field) = key.strip_prefix("value:") {
            name(tx, "fields", field.parse().unwrap_or_default())?
        } else {
            continue;
        };
        if found.is_none() {
            return Ok(false);
        }
    }
    Ok(true)
}

/// Returns whether this undo deleted an item.
pub(crate) fn undo(tx: &Transaction, id: Id, now: DateTime<Utc>) -> Result<bool> {
    let entry = Entry::by_id(tx, id)?.ok_or(Error::NotFound)?;
    let mut current = entry.undoable(tx)?.ok_or(Error::ChangedSince)?;
    let id = entry.item_id;
    if let Some(before) = &entry.before {
        for key in entry.keys() {
            put(&mut current, key, get(before, key).clone());
        }
        if entry.item == Item::Deadline
            && MOMENT
                .iter()
                .any(|key| before.contains_key(*key) || entry.after.contains_key(*key))
            && !MOMENT
                .iter()
                .all(|key| before.contains_key(*key) && entry.after.contains_key(*key))
        {
            put(&mut current, "verified", Value::Bool(false));
        }
        write(tx, entry.item, Some(id), &current, now)?;
    } else {
        let delete = match entry.item {
            Item::Area => Action::DeleteArea { id },
            Item::Project => Action::DeleteProject { id },
            Item::Task => Action::DeleteTask { id },
            Item::Deadline => Action::DeleteDeadline { id },
            Item::Link => Action::DeleteLink { id },
        };
        apply(tx, delete, now)?;
    }
    tx.execute(
        "UPDATE changes SET undone_at=? WHERE id=?",
        params![now.to_rfc3339(), entry.id],
    )?;
    Ok(entry.before.is_none())
}

fn name(tx: &Transaction, table: &str, id: Id) -> Result<Option<String>> {
    Ok(tx
        .query_row(&format!("SELECT name FROM {table} WHERE id=?"), [id], |r| {
            r.get(0)
        })
        .optional()?)
}

impl Store {
    /// Describe the requested changes in input order, omitting missing ids.
    pub fn changes(&self, ids: &[Id]) -> Result<Vec<Change>> {
        let tx = self.db.unchecked_transaction()?;
        let mut changes = Vec::new();
        for &id in ids {
            if let Some(entry) = Entry::by_id(&tx, id)? {
                changes.push(describe(&tx, entry)?);
            }
        }
        Ok(changes)
    }

    /// Newest first; `before` continues after the last entry of an earlier page.
    pub fn history(&self, limit: usize, before: Option<Id>) -> Result<Vec<Change>> {
        let tx = self.db.unchecked_transaction()?;
        let mut stmt = tx.prepare(&format!(
            "SELECT {} FROM changes WHERE ?1 IS NULL OR id<?1 ORDER BY id DESC LIMIT ?2",
            Entry::COLUMNS
        ))?;
        let mut rows = stmt.query(params![before, i64::try_from(limit).unwrap_or(i64::MAX)])?;
        let mut changes = Vec::new();
        while let Some(row) = rows.next()? {
            changes.push(describe(&tx, Entry::read(row)?)?);
        }
        Ok(changes)
    }
}

pub(crate) fn turn_change_ids(db: &rusqlite::Connection, turn: &str) -> Result<Vec<Id>> {
    let mut stmt = db.prepare_cached("SELECT id FROM changes WHERE chat_turn=? ORDER BY id")?;
    Ok(stmt
        .query_map([turn], |row| row.get(0))?
        .collect::<rusqlite::Result<_>>()?)
}

fn describe(tx: &Transaction, entry: Entry) -> Result<Change> {
    let current = state(tx, entry.item, entry.item_id)?;
    let known = current.as_ref().unwrap_or(&entry.after);
    let mut projects = Vec::new();
    for (key, value) in known {
        let id = match key.strip_prefix("project:") {
            Some(id) => id.parse().ok(),
            None if key == "project_id" => value.as_i64(),
            None => None,
        };
        if let Some(id) = id {
            projects.extend(name(tx, "projects", id)?);
        }
    }
    let mut fields = Vec::new();
    let blank = State::new();
    let old = entry.before.as_ref().unwrap_or(&blank);
    for key in entry.keys() {
        if key == "project_id" || get(old, key) == get(&entry.after, key) {
            continue;
        }
        let (field, id) = match key.split_once(':') {
            Some((field, id)) => (field, id.parse().ok()),
            None => (key.as_str(), None),
        };
        let value = |state: &State| -> Result<Value> {
            let value = get(state, key);
            if entry.item == Item::Area
                && let Some(rows) = value.as_array()
            {
                return Ok(rows
                    .iter()
                    .filter_map(|row| row["name"].as_str())
                    .collect::<Vec<_>>()
                    .join(" · ")
                    .into());
            }
            Ok(match value.as_i64() {
                Some(stage) if field == "stage" => name(tx, "stages", stage)?.into(),
                _ => value.clone(),
            })
        };
        fields.push(FieldChange {
            field: field.into(),
            name: match (field, id) {
                ("value", Some(id)) => name(tx, "fields", id)?,
                ("project", Some(id)) => name(tx, "projects", id)?,
                _ => None,
            },
            old: value(old)?,
            new: value(&entry.after)?,
        });
    }
    Ok(Change {
        can_undo: entry.undoable(tx)?.is_some(),
        title: current
            .as_ref()
            .map_or(entry.title, |state| title(entry.item, state)),
        id: entry.id,
        at: entry
            .at
            .parse()
            .map_err(|_| Error::Storage(rusqlite::Error::InvalidQuery))?,
        agent: entry.agent,
        item: entry.item,
        item_id: entry.item_id,
        projects,
        created: entry.before.is_none(),
        fields,
        undone: entry.undone,
    })
}
