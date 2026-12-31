use crate::{Error, Result, model::*};
use chrono::{DateTime, Datelike, NaiveDate, Utc};
use rusqlite::{Connection, OpenFlags, Transaction, TransactionBehavior, params};
use std::{
    collections::HashSet,
    path::Path,
    sync::atomic::{AtomicI64, Ordering},
    time::Duration,
};

// A reopened store must never accept a token from an earlier store.
static NEXT_UNDO_TOKEN: AtomicI64 = AtomicI64::new(1);

const BUSY: Duration = Duration::from_secs(5);

pub struct Store {
    pub(crate) db: Connection,
    deletion: Option<crate::undo::Deletion>,
    token: Id,
}

impl Store {
    pub fn open(path: impl AsRef<Path>) -> Result<Self> {
        let path = path.as_ref();
        Self::init(Connection::open(path)?, Some(path))
    }

    pub fn in_memory() -> Result<Self> {
        Self::init(Connection::open_in_memory()?, None)
    }

    /// For [`crate::agent::AgentStore`]: never creates or upgrades a database.
    pub(crate) fn open_existing(path: &Path) -> Result<Self> {
        let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        db.busy_timeout(BUSY)?;
        db.pragma_update(None, "foreign_keys", true)?;
        match crate::migration::version(&db)? {
            crate::migration::VERSION => {}
            0 => return Err(Error::NoDatabase),
            _ => return Err(Error::OlderVersion),
        }
        Ok(Self {
            db,
            deletion: None,
            token: 0,
        })
    }

    fn init(mut db: Connection, path: Option<&Path>) -> Result<Self> {
        db.busy_timeout(BUSY)?;
        db.pragma_update(None, "foreign_keys", true)?;
        crate::migration::initialize(&mut db, path)?;
        if path.is_some() {
            db.query_row("PRAGMA journal_mode=WAL", [], |_| Ok(()))?;
        }
        Ok(Self {
            db,
            deletion: None,
            token: 0,
        })
    }

    /// Changes only when another connection writes to the database.
    pub fn data_version(&self) -> Result<i64> {
        data_version(&self.db)
    }

    /// Returns the created id, a one-use deletion token, or None for other writes.
    pub fn apply(
        &mut self,
        action: Action,
        now: DateTime<Utc>,
        expected: Option<i64>,
    ) -> Result<Option<Id>> {
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        if let Some(expected) = expected
            && data_version(&tx)? != expected
        {
            return Err(Error::Stale);
        }
        if let Action::UndoChange { id } = action {
            let deleted = crate::history::undo(&tx, id, now)?;
            tx.commit()?;
            if deleted {
                self.deletion = None;
            }
            return Ok(None);
        }
        if let Action::UndoDelete { token } = action {
            self.deletion
                .as_ref()
                .filter(|_| token == self.token)
                .ok_or(Error::NotFound)?
                .restore(&tx)?;
            tx.commit()?;
            self.deletion = None;
            return Ok(None);
        }
        let deletion = crate::undo::Deletion::capture(&tx, &action)?;
        let expires_undo = matches!(
            action,
            Action::DeleteArea { .. } | Action::DeleteStage { .. } | Action::DeleteField { .. }
        );
        let id = apply(&tx, action, now)?;
        tx.commit()?;
        if expires_undo {
            self.deletion = None;
        }
        if deletion.is_some() {
            self.token = NEXT_UNDO_TOKEN.fetch_add(1, Ordering::Relaxed);
            self.deletion = deletion;
            return Ok(Some(self.token));
        }
        Ok(id)
    }
}

pub(crate) fn data_version(db: &Connection) -> Result<i64> {
    Ok(db.pragma_query_value(None, "data_version", |r| r.get(0))?)
}

pub(crate) fn checked_date(date: NaiveDate) -> Result<String> {
    if !(1..=9999).contains(&date.year()) {
        return Err(Error::Invalid("Dates must be in years 0001 through 9999."));
    }
    Ok(date.to_string())
}

pub(crate) fn required(value: &str) -> Result<&str> {
    let value = value.trim();
    if value.is_empty() {
        return Err(Error::Invalid("A name or title is required."));
    }
    Ok(value)
}

fn changed(count: usize) -> Result<()> {
    if count == 0 {
        Err(Error::NotFound)
    } else {
        Ok(())
    }
}

fn check_area(tx: &Transaction, id: Id) -> Result<()> {
    Ok(tx.query_row("SELECT 1 FROM areas WHERE id=?", [id], |_| Ok(()))?)
}

pub(crate) fn stage_area(tx: &Transaction, id: Id) -> Result<Id> {
    Ok(tx.query_row("SELECT area_id FROM stages WHERE id=?", [id], |r| r.get(0))?)
}

pub(crate) fn field_area(tx: &Transaction, id: Id) -> Result<Option<Id>> {
    use rusqlite::OptionalExtension;
    Ok(tx
        .query_row("SELECT area_id FROM fields WHERE id=?", [id], |r| r.get(0))
        .optional()?)
}

pub(crate) fn insert_field(tx: &Transaction, area: Id, name: &str, colored: bool) -> Result<Id> {
    tx.execute(
        "INSERT INTO fields(area_id,name,position,colored)
         SELECT ?1,?2,count(*),?3 FROM fields WHERE area_id=?1",
        params![area, name, colored],
    )?;
    Ok(tx.last_insert_rowid())
}

fn same_area(actual: Id, expected: Id) -> Result<()> {
    if actual != expected {
        return Err(Error::Invalid("Area mismatch."));
    }
    Ok(())
}

pub(crate) fn location(tx: &Transaction, id: Id) -> Result<(Id, i64)> {
    Ok(tx.query_row(
        "SELECT stage_id,position FROM projects WHERE id=?",
        [id],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )?)
}

fn close_gap(tx: &Transaction, stage: Id, pos: i64) -> Result<()> {
    tx.execute(
        "UPDATE projects SET position=position-1 WHERE stage_id=? AND position>?",
        params![stage, pos],
    )?;
    Ok(())
}

fn move_project(tx: &Transaction, id: Id, stage: Id, index: Option<usize>) -> Result<()> {
    let (old, pos) = location(tx, id)?;
    same_area(stage_area(tx, old)?, stage_area(tx, stage)?)?;
    if old == stage && index.is_none() {
        return Ok(());
    }
    let end: i64 = tx.query_row(
        "SELECT count(*) FROM projects WHERE stage_id=? AND id<>?",
        [stage, id],
        |r| r.get(0),
    )?;
    let index = index.map_or(end, |i| i64::try_from(i).unwrap_or(i64::MAX));
    if index > end {
        return Err(Error::Invalid("Position outside stage."));
    }
    close_gap(tx, old, pos)?;
    tx.execute(
        "UPDATE projects SET position=position+1 WHERE stage_id=? AND position>=? AND id<>?",
        params![stage, index, id],
    )?;
    tx.execute(
        "UPDATE projects SET stage_id=?,position=? WHERE id=?",
        params![stage, index, id],
    )?;
    Ok(())
}

fn remove_orphans(tx: &Transaction) -> Result<()> {
    tx.execute(
        "DELETE FROM tasks WHERE NOT EXISTS (SELECT 1 FROM task_links WHERE task_id=tasks.id)",
        [],
    )?;
    Ok(())
}

fn valid_url(url: &str) -> bool {
    if url
        .chars()
        .any(|c| c.is_whitespace() || c.is_control() || c == '\\')
    {
        return false;
    }
    let Some((scheme, rest)) = url.split_once(':') else {
        return false;
    };
    match scheme.to_ascii_lowercase().as_str() {
        "http" | "https" => rest
            .strip_prefix("//")
            .is_some_and(|s| !s.is_empty() && !s.starts_with(['/', '?', '#', ':'])),
        "mailto" => !rest.is_empty() && !rest.starts_with('/'),
        _ => false,
    }
}

fn check_name(tx: &Transaction, id: Option<Id>, name: &str) -> Result<()> {
    let key = |s: &str| s.trim().replace('İ', "i").replace('I', "ı").to_lowercase();
    let target = key(required(name)?);
    let mut stmt = tx.prepare("SELECT id,name FROM areas")?;
    let mut rows = stmt.query([])?;
    let mut duplicate = false;
    while let Some(row) = rows.next()? {
        if key(&row.get::<_, String>(1)?) == target {
            if Some(row.get(0)?) == id {
                return Ok(());
            }
            duplicate = true;
        }
    }
    if duplicate {
        return Err(Error::DuplicateName);
    }
    Ok(())
}

pub(crate) fn apply(tx: &Transaction, action: Action, now: DateTime<Utc>) -> Result<Option<Id>> {
    use Action::*;
    match action {
        CreateArea { name, stages } => {
            check_name(tx, None, &name)?;
            if stages.is_empty() {
                return Err(Error::Invalid("At least one stage is required."));
            }
            tx.execute("INSERT INTO areas(name) VALUES (?)", [required(&name)?])?;
            let area_id = tx.last_insert_rowid();
            for NewStage { name, closed } in stages {
                apply(
                    tx,
                    SaveStage {
                        id: None,
                        area_id,
                        name,
                        closed,
                    },
                    now,
                )?;
            }
            return Ok(Some(area_id));
        }
        RenameArea { id, name } => {
            check_name(tx, Some(id), &name)?;
            changed(tx.execute(
                "UPDATE areas SET name=? WHERE id=?",
                params![required(&name)?, id],
            )?)?
        }
        DeleteArea { id } => {
            changed(tx.execute("DELETE FROM areas WHERE id=?", [id])?)?;
            remove_orphans(tx)?;
        }
        SaveStage {
            id,
            area_id,
            name,
            closed,
        } => {
            check_area(tx, area_id)?;
            let name = required(&name)?;
            if let Some(id) = id {
                same_area(stage_area(tx, id)?, area_id)?;
                tx.execute(
                    "UPDATE stages SET name=?,closed=? WHERE id=?",
                    params![name, closed, id],
                )?;
            } else {
                tx.execute("INSERT INTO stages(area_id,name,closed,position) SELECT ?1,?2,?3,count(*) FROM stages WHERE area_id=?1",params![area_id,name,closed])?;
                return Ok(Some(tx.last_insert_rowid()));
            }
        }
        ReorderStages { area_id, stage_ids } => {
            check_area(tx, area_id)?;
            let mut seen = HashSet::new();
            for (pos, id) in stage_ids.into_iter().enumerate() {
                same_area(stage_area(tx, id)?, area_id)?;
                if !seen.insert(id) {
                    return Err(Error::Invalid("Duplicate stage."));
                }
                tx.execute(
                    "UPDATE stages SET position=? WHERE id=?",
                    params![pos as i64, id],
                )?;
            }
            let count: i64 = tx.query_row(
                "SELECT count(*) FROM stages WHERE area_id=?",
                [area_id],
                |r| r.get(0),
            )?;
            if count != seen.len() as i64 {
                return Err(Error::Invalid("Missing stages."));
            }
        }
        DeleteStage { id } => {
            let area = stage_area(tx, id)?;
            if tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM projects WHERE stage_id=?)",
                [id],
                |r| r.get(0),
            )? {
                return Err(Error::StageNotEmpty);
            }
            let count: i64 =
                tx.query_row("SELECT count(*) FROM stages WHERE area_id=?", [area], |r| {
                    r.get(0)
                })?;
            if count == 1 {
                return Err(Error::LastStage);
            }
            tx.execute("UPDATE stages SET position=position-1 WHERE area_id=? AND position>(SELECT position FROM stages WHERE id=?)",[area,id])?;
            tx.execute("DELETE FROM stages WHERE id=?", [id])?;
        }
        SaveField {
            id,
            area_id,
            name,
            colored,
        } => {
            check_area(tx, area_id)?;
            let name = required(&name)?;
            if colored {
                tx.execute(
                    "UPDATE fields SET colored=0 WHERE area_id=? AND colored",
                    [area_id],
                )?;
            }
            if let Some(id) = id {
                same_area(field_area(tx, id)?.ok_or(Error::NotFound)?, area_id)?;
                tx.execute(
                    "UPDATE fields SET name=?,colored=? WHERE id=?",
                    params![name, colored, id],
                )?;
            } else {
                return Ok(Some(insert_field(tx, area_id, name, colored)?));
            }
        }
        ReorderFields { area_id, field_ids } => {
            check_area(tx, area_id)?;
            let count: i64 = tx.query_row(
                "SELECT count(*) FROM fields WHERE area_id=?",
                [area_id],
                |r| r.get(0),
            )?;
            if count != field_ids.len() as i64 {
                return Err(Error::Invalid("Expected every field in the area."));
            }
            let mut seen = HashSet::new();
            for (pos, id) in field_ids.into_iter().enumerate() {
                if !seen.insert(id) || field_area(tx, id)? != Some(area_id) {
                    return Err(Error::Invalid("Expected every field in the area."));
                }
                tx.execute(
                    "UPDATE fields SET position=? WHERE id=?",
                    params![pos as i64, id],
                )?;
            }
        }
        DeleteField { id } => {
            let area = field_area(tx, id)?.ok_or(Error::NotFound)?;
            tx.execute("UPDATE fields SET position=position-1 WHERE area_id=? AND position>(SELECT position FROM fields WHERE id=?)", [area,id])?;
            tx.execute("DELETE FROM fields WHERE id=?", [id])?;
        }
        SaveProject {
            id,
            area_id,
            stage_id,
            name,
            values,
            notes,
            waiting,
        } => {
            check_area(tx, area_id)?;
            same_area(stage_area(tx, stage_id)?, area_id)?;
            let name = required(&name)?;
            let project = if let Some(id) = id {
                move_project(tx, id, stage_id, None)?;
                tx.execute(
                    "UPDATE projects SET name=?,notes=?,waiting=? WHERE id=?",
                    params![name, notes, waiting, id],
                )?;
                tx.execute("DELETE FROM project_values WHERE project_id=?", [id])?;
                id
            } else {
                tx.execute(
                    "INSERT INTO projects(stage_id,name,notes,waiting,position)
                    SELECT ?1,?2,?3,?4,count(*) FROM projects WHERE stage_id=?1",
                    params![stage_id, name, notes, waiting],
                )?;
                tx.last_insert_rowid()
            };
            let mut seen = HashSet::new();
            for FieldValue { field_id, value } in values {
                if !seen.insert(field_id) {
                    return Err(Error::Invalid("Duplicate field."));
                }
                if field_area(tx, field_id)? != Some(area_id) {
                    return Err(Error::Invalid("Field does not belong to the area."));
                }
                let value = value.trim();
                if !value.is_empty() {
                    tx.execute(
                        "INSERT INTO project_values(project_id,field_id,value) VALUES (?,?,?)",
                        params![project, field_id, value],
                    )?;
                }
            }
            return Ok(id.is_none().then_some(project));
        }
        MoveProject {
            id,
            stage_id,
            index,
        } => move_project(tx, id, stage_id, Some(index))?,
        DeleteProject { id } => {
            let (stage, pos) = location(tx, id)?;
            tx.execute("DELETE FROM projects WHERE id=?", [id])?;
            close_gap(tx, stage, pos)?;
            remove_orphans(tx)?;
        }
        SaveTask {
            id,
            title,
            notes,
            priority,
            due,
            projects,
        } => {
            if projects.is_empty() {
                return Err(Error::Invalid("A task needs a project."));
            }
            let title = required(&title)?;
            let priority = match priority {
                Priority::High => "high",
                Priority::Normal => "normal",
                Priority::Low => "low",
            };
            let due = due.map(checked_date).transpose()?;
            let task = if let Some(id) = id {
                changed(tx.execute(
                    "UPDATE tasks SET title=?,notes=?,priority=?,due=? WHERE id=?",
                    params![title, notes, priority, due, id],
                )?)?;
                tx.execute("DELETE FROM task_links WHERE task_id=?", [id])?;
                id
            } else {
                tx.execute(
                    "INSERT INTO tasks(title,notes,priority,due) VALUES (?,?,?,?)",
                    params![title, notes, priority, due],
                )?;
                tx.last_insert_rowid()
            };
            let mut seen = HashSet::new();
            for TaskLink { project_id, note } in projects {
                if !seen.insert(project_id) {
                    return Err(Error::Invalid("Duplicate project."));
                }
                location(tx, project_id)?;
                tx.execute(
                    "INSERT INTO task_links(task_id,project_id,note) VALUES (?,?,?)",
                    params![task, project_id, note],
                )?;
            }
            return Ok(id.is_none().then_some(task));
        }
        SetTaskDone { id, done } => changed(tx.execute(
            "UPDATE tasks SET done_at=CASE WHEN ? THEN coalesce(done_at,?) END WHERE id=?",
            params![done, now.to_rfc3339(), id],
        )?)?,
        UndoDelete { .. } | UndoChange { .. } => return Err(Error::NotFound),
        SetTaskStarred { id, starred } => changed(tx.execute(
            "UPDATE tasks SET starred=? WHERE id=?",
            params![starred, id],
        )?)?,
        DeleteTask { id } => changed(tx.execute("DELETE FROM tasks WHERE id=?", [id])?)?,
        SaveDeadline {
            id,
            project_id,
            label,
            date,
            time,
            zone,
            verified,
        } => {
            location(tx, project_id)?;
            let label = required(&label)?;
            let date = checked_date(date)?;
            let time = time.map(|t| t.to_string());
            let zone = zone.map(|z| z.name());
            if let Some(id) = id {
                changed(tx.execute("UPDATE deadlines SET project_id=?,label=?,date=?,time=?,zone=?,verified=? WHERE id=?",params![project_id,label,date,time,zone,verified,id])?)?;
            } else {
                tx.execute("INSERT INTO deadlines(project_id,label,date,time,zone,verified) VALUES (?,?,?,?,?,?)",params![project_id,label,date,time,zone,verified])?;
                return Ok(Some(tx.last_insert_rowid()));
            }
        }
        DeleteDeadline { id } => changed(tx.execute("DELETE FROM deadlines WHERE id=?", [id])?)?,
        SaveLink {
            id,
            project_id,
            title,
            url,
        } => {
            location(tx, project_id)?;
            let title = required(&title)?;
            let url = url.trim();
            if !valid_url(url) {
                return Err(Error::Invalid("Invalid link URL."));
            }
            if let Some(id) = id {
                changed(tx.execute(
                    "UPDATE links SET project_id=?,title=?,url=? WHERE id=?",
                    params![project_id, title, url, id],
                )?)?;
            } else {
                tx.execute(
                    "INSERT INTO links(project_id,title,url) VALUES (?,?,?)",
                    params![project_id, title, url],
                )?;
                return Ok(Some(tx.last_insert_rowid()));
            }
        }
        DeleteLink { id } => changed(tx.execute("DELETE FROM links WHERE id=?", [id])?)?,
        SaveMemory { id, fields } => {
            if let Some(project_id) = fields.project_id {
                location(tx, project_id)?;
            }
            return crate::memory::save(tx, id, fields, now);
        }
        SetMemoryEnabled { id, enabled } => crate::memory::set_enabled(tx, id, enabled)?,
        DeleteMemory { id } => changed(tx.execute("DELETE FROM memories WHERE id=?", [id])?)?,
    }
    Ok(None)
}
