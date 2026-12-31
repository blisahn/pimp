mod proposal;
mod request;

pub use proposal::*;
pub use request::requests_memory;

use crate::{
    Error, Result, Store,
    model::{Id, Memory, MemoryFields, MemoryKind},
    store::checked_date,
};
use chrono::{DateTime, Utc};
use rusqlite::{Connection, Row, Transaction, params};
use std::str::FromStr;

const ENTRY_LIMIT: usize = 500;
const LIST_LIMIT: usize = 4000;

impl Store {
    /// Desktop memory, General first, then by project id and entry id.
    pub fn memories(&self) -> Result<Vec<Memory>> {
        let mut stmt = self
            .db
            .prepare("SELECT * FROM memories ORDER BY project_id,id")?;
        stmt.query_and_then([], read)?.collect()
    }
}

pub(crate) fn enabled(db: &Connection, project: Option<Id>) -> Result<Vec<Memory>> {
    let mut stmt = db.prepare(
        "SELECT * FROM memories WHERE enabled AND (project_id IS NULL OR project_id=?)
         ORDER BY project_id,id",
    )?;
    stmt.query_and_then([project], read)?.collect()
}

fn parse<T: FromStr>(value: String) -> Result<T> {
    value
        .parse()
        .map_err(|_| Error::Storage(rusqlite::Error::InvalidQuery))
}

fn read(row: &Row<'_>) -> Result<Memory> {
    Ok(Memory {
        id: row.get(0)?,
        fields: MemoryFields {
            project_id: row.get(1)?,
            kind: match row.get::<_, String>(2)?.as_str() {
                "note" => MemoryKind::Note,
                "decision" => MemoryKind::Decision,
                _ => return Err(Error::Storage(rusqlite::Error::InvalidQuery)),
            },
            text: row.get(3)?,
            reason: row.get(4)?,
            decided_on: row.get::<_, Option<String>>(5)?.map(parse).transpose()?,
        },
        enabled: row.get(6)?,
        proposal_id: row.get(7)?,
        created_at: parse(row.get(8)?)?,
        updated_at: parse(row.get(9)?)?,
    })
}

fn find(tx: &Transaction, id: Id) -> Result<Memory> {
    tx.query_row("SELECT * FROM memories WHERE id=?", [id], |row| {
        Ok(read(row))
    })?
}

fn char_count(text: &str, reason: Option<&str>) -> usize {
    text.chars().count() + reason.map_or(0, |reason| reason.chars().count())
}

fn check_capacity(
    tx: &Transaction,
    project_id: Option<Id>,
    id: Option<Id>,
    mut length: usize,
) -> Result<()> {
    let mut stmt = tx.prepare(
        "SELECT text,reason FROM memories WHERE project_id IS ? AND enabled=1 AND id IS NOT ?",
    )?;
    let mut rows = stmt.query(params![project_id, id])?;
    while let Some(row) = rows.next()? {
        let text: String = row.get(0)?;
        let reason: Option<String> = row.get(1)?;
        length += char_count(&text, reason.as_deref());
    }
    if length > LIST_LIMIT {
        return Err(Error::MemoryListFull);
    }
    Ok(())
}

pub(crate) fn save(
    tx: &Transaction,
    id: Option<Id>,
    mut fields: MemoryFields,
    now: DateTime<Utc>,
) -> Result<Option<Id>> {
    let current = id.map(|id| find(tx, id)).transpose()?;
    normalize(&mut fields)?;
    if current.as_ref().is_some_and(|entry| entry.fields == fields) {
        return Ok(None);
    }
    let length = char_count(&fields.text, fields.reason.as_deref());
    let shorter = current.as_ref().is_some_and(|entry| {
        length < char_count(&entry.fields.text, entry.fields.reason.as_deref())
    });
    if length > ENTRY_LIMIT && !shorter {
        return Err(Error::MemoryTooLong);
    }
    // An edit that reduces the size in place can repair a list made overfull by undo.
    if current.as_ref().is_none_or(|entry| {
        entry.enabled && !(shorter && entry.fields.project_id == fields.project_id)
    }) {
        check_capacity(tx, fields.project_id, id, length)?;
    }
    if let Some(id) = id {
        update(tx, id, &fields, now)?;
        Ok(None)
    } else {
        tx.execute(
            "INSERT INTO memories(project_id,kind,text,reason,decided_on,created_at,updated_at)
             VALUES (?,?,?,?,?,?6,?6)",
            params![
                fields.project_id,
                kind_name(fields.kind),
                fields.text,
                fields.reason,
                fields.decided_on.map(|date| date.to_string()),
                now.to_rfc3339()
            ],
        )?;
        Ok(Some(tx.last_insert_rowid()))
    }
}

pub(crate) fn set_enabled(tx: &Transaction, id: Id, enabled: bool) -> Result<()> {
    let entry = find(tx, id)?;
    if enabled == entry.enabled {
        return Ok(());
    }
    if enabled {
        let length = char_count(&entry.fields.text, entry.fields.reason.as_deref());
        if length > ENTRY_LIMIT {
            return Err(Error::MemoryTooLong);
        }
        check_capacity(tx, entry.fields.project_id, Some(id), length)?;
    }
    tx.execute(
        "UPDATE memories SET enabled=? WHERE id=?",
        params![enabled, id],
    )?;
    Ok(())
}

fn normalize(fields: &mut MemoryFields) -> Result<()> {
    fields.text = fields.text.trim().into();
    if fields.text.is_empty() {
        return Err(Error::Invalid("Memory text is required."));
    }
    fields.reason = fields
        .reason
        .take()
        .map(|reason| reason.trim().to_owned())
        .filter(|reason| !reason.is_empty());
    match fields.kind {
        MemoryKind::Note if fields.reason.is_some() || fields.decided_on.is_some() => {
            return Err(Error::Invalid("A note cannot have a reason or a date."));
        }
        MemoryKind::Decision if fields.decided_on.is_none() => {
            return Err(Error::Invalid("A decision needs a date."));
        }
        _ => {}
    };
    fields.decided_on.map(checked_date).transpose()?;
    Ok(())
}

fn kind_name(kind: MemoryKind) -> &'static str {
    match kind {
        MemoryKind::Note => "note",
        MemoryKind::Decision => "decision",
    }
}

fn update(tx: &Transaction, id: Id, fields: &MemoryFields, now: DateTime<Utc>) -> Result<()> {
    tx.execute(
        "UPDATE memories SET project_id=?,kind=?,text=?,reason=?,decided_on=?,updated_at=?
             WHERE id=?",
        params![
            fields.project_id,
            kind_name(fields.kind),
            fields.text,
            fields.reason,
            fields.decided_on.map(|date| date.to_string()),
            now.to_rfc3339(),
            id
        ],
    )?;
    Ok(())
}
