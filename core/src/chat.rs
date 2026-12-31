//! Desktop chat storage. The MCP server uses AgentStore, which has no memory access.

use crate::{
    Error, Result,
    agent::AgentStore,
    backup::application_id,
    model::{Id, Memory},
};
use rusqlite::{Connection, OptionalExtension};
use std::path::Path;

pub struct ChatStore(pub(crate) AgentStore);

pub enum ProjectLookup<'a> {
    General,
    Selected(Id),
    Saved {
        name: &'a str,
        id: Option<Id>,
        application_id: Option<i32>,
    },
}

pub struct TurnData {
    pub application_id: i32,
    pub project: Option<(Id, String)>,
    pub memory: Vec<Memory>,
}

impl ChatStore {
    pub fn open(path: &Path) -> Result<Self> {
        AgentStore::open(path).map(Self)
    }

    pub fn turn_change_ids(&self, database: i32, turn: &str) -> Result<Vec<Id>> {
        self.0.turn_change_ids(database, turn)
    }

    pub fn resolve_project(&self, lookup: ProjectLookup<'_>) -> Result<Option<(Id, String)>> {
        let db = &self.0.store.db;
        resolve_project(db, application_id(db)?, lookup)
    }

    /// Use one view of the database for the project's identity and enabled memory.
    pub fn read_turn(&self, lookup: ProjectLookup<'_>) -> Result<TurnData> {
        let tx = self.0.store.db.unchecked_transaction()?;
        let application_id = application_id(&tx)?;
        let project = resolve_project(&tx, application_id, lookup)?;
        let memory = crate::memory::enabled(&tx, project.as_ref().map(|(id, _)| *id))?;
        tx.commit()?;
        Ok(TurnData {
            application_id,
            project,
            memory,
        })
    }
}

fn resolve_project(
    db: &Connection,
    database: i32,
    lookup: ProjectLookup<'_>,
) -> Result<Option<(Id, String)>> {
    let by_id = |id: Id| {
        db.query_row("SELECT name FROM projects WHERE id=?", [id], |row| {
            Ok((id, row.get(0)?))
        })
        .optional()
    };
    match lookup {
        ProjectLookup::General => Ok(None),
        ProjectLookup::Selected(id) => Ok(Some(by_id(id)?.ok_or(Error::NotFound)?)),
        ProjectLookup::Saved {
            id: Some(id),
            application_id: Some(saved),
            ..
        } if saved == database => Ok(by_id(id)?),
        ProjectLookup::Saved { name, .. } => {
            let mut stmt = db.prepare("SELECT id,name FROM projects WHERE name=? LIMIT 2")?;
            let mut rows = stmt.query([name])?;
            let first = rows
                .next()?
                .map(|row| Ok::<_, rusqlite::Error>((row.get(0)?, row.get(1)?)))
                .transpose()?;
            Ok(match rows.next()? {
                Some(_) => None,
                None => first,
            })
        }
    }
}
