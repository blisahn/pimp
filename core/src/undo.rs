use crate::{
    Error, Result,
    model::{Action, Id},
};
use rusqlite::{Transaction, params_from_iter, types::Value};

// Only the removed rows are kept. Replaying a full snapshot would lose later edits.
#[derive(Default)]
pub(crate) struct Deletion {
    rows: Vec<(&'static str, Vec<Value>)>,
    location: Option<(Id, i64, Id)>,
}

impl Deletion {
    pub fn capture(tx: &Transaction, action: &Action) -> Result<Option<Self>> {
        let mut saved = Self::default();
        let mut save = |table: &'static str, condition: &str, id: Id| -> Result<()> {
            let mut stmt = tx.prepare(&format!("SELECT * FROM {table} WHERE {condition}"))?;
            let columns = stmt.column_count();
            let mut rows = stmt.query([id])?;
            while let Some(row) = rows.next()? {
                saved.rows.push((
                    table,
                    (0..columns)
                        .map(|i| row.get(i))
                        .collect::<rusqlite::Result<_>>()?,
                ));
            }
            Ok(())
        };
        match *action {
            Action::DeleteProject { id } => {
                saved.location = Some(tx.query_row(
                    "SELECT stage_id,position FROM projects WHERE id=?",
                    [id],
                    |r| Ok((r.get(0)?, r.get(1)?, id)),
                )?);
                save("projects", "id=?", id)?;
                save(
                    "tasks",
                    "NOT EXISTS (SELECT 1 FROM task_links WHERE task_id=tasks.id AND project_id<>?)",
                    id,
                )?;
                for table in [
                    "task_links",
                    "project_values",
                    "deadlines",
                    "links",
                    "memories",
                    "memory_skips",
                ] {
                    save(table, "project_id=?", id)?;
                }
            }
            Action::DeleteTask { id } => {
                save("tasks", "id=?", id)?;
                save("task_links", "task_id=?", id)?;
            }
            Action::DeleteLink { id } => save("links", "id=?", id)?,
            Action::DeleteDeadline { id } => save("deadlines", "id=?", id)?,
            Action::DeleteMemory { id } => save("memories", "id=?", id)?,
            _ => return Ok(None),
        }
        Ok(Some(saved))
    }

    pub fn restore(&self, tx: &Transaction) -> Result<()> {
        // Foreign keys reject a missing parent and roll back the entire restore.
        // Restore memories even over the limit so undo never loses data.
        for (table, values) in &self.rows {
            let slots = vec!["?"; values.len()].join(",");
            tx.execute(
                &format!("INSERT INTO {table} VALUES ({slots})"),
                params_from_iter(values),
            )
            .map_err(|error| match error {
                rusqlite::Error::SqliteFailure(ref failure, _)
                    if failure.extended_code.get()
                        == rusqlite::ffi::SQLITE_CONSTRAINT_FOREIGNKEY =>
                {
                    Error::NotFound
                }
                _ => error.into(),
            })?;
        }
        if let Some((stage, pos, id)) = self.location {
            crate::memory::trim_skips(tx)?;
            // Other projects may have moved out of the stage in the meantime.
            let end: i64 = tx.query_row(
                "SELECT count(*) FROM projects WHERE stage_id=? AND id<>?",
                [stage, id],
                |row| row.get(0),
            )?;
            if pos > end {
                tx.execute("UPDATE projects SET position=? WHERE id=?", [end, id])?;
            } else {
                tx.execute(
                    "UPDATE projects SET position=position+1 WHERE stage_id=? AND position>=? AND id<>?",
                    [stage, pos, id],
                )?;
            }
        }
        Ok(())
    }
}
