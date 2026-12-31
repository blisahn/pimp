use crate::{Error, Result, lock, model::Id, store::insert_field};
use rusqlite::{Connection, OpenFlags, Transaction, TransactionBehavior, params};
use std::{collections::BTreeMap, path::Path};

pub(crate) const VERSION: i64 = 6;
pub(crate) const INSTITUTION_FIELD: &str = "Üniversite";
pub(crate) const COUNTRY_FIELD: &str = "Ülke";

pub(crate) fn version(db: &Connection) -> Result<i64> {
    let version = db.pragma_query_value(None, "user_version", |r| r.get(0))?;
    if version > VERSION {
        return Err(Error::NewerVersion);
    }
    Ok(version)
}

pub(crate) fn initialize(db: &mut Connection, path: Option<&Path>) -> Result<()> {
    if version(db)? == VERSION {
        return Ok(());
    }
    let _lock = path.map(|path| lock::acquire(path, true)).transpose()?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let old = version(&tx)?;
    match old {
        0 => {
            tx.execute_batch(include_str!("schema.sql"))?;
            tx.execute_batch(include_str!("fields.sql"))?;
        }
        1..VERSION => {
            if let Some(path) = path {
                backup(path, old)?;
            }
            if old == 1 {
                upgrade(&tx)?;
            }
        }
        VERSION => return Ok(()),
        _ => return Err(Error::NewerVersion),
    }
    if old < 3 {
        tx.execute_batch(
            "ALTER TABLE tasks ADD COLUMN starred INTEGER NOT NULL DEFAULT 0 CHECK(starred IN (0,1))",
        )?;
    }
    if old < 4 {
        tx.execute_batch(include_str!("changes.sql"))?;
    }
    if old < 5 {
        tx.execute_batch(
            "ALTER TABLE changes ADD COLUMN chat_turn TEXT;
             CREATE INDEX changes_chat_turn ON changes(chat_turn) WHERE chat_turn IS NOT NULL;",
        )?;
    }
    if old < 6 {
        tx.execute_batch(include_str!("memory.sql"))?;
    }
    if crate::backup::application_id(&tx)? == 0 {
        crate::backup::assign_application_id(&tx, None)?;
    }
    tx.pragma_update(None, "user_version", VERSION)?;
    tx.commit()?;
    Ok(())
}

fn backup(path: &Path, version: i64) -> Result<()> {
    // VACUUM cannot run in a transaction. The main connection's write lock
    // prevents changes while this read-only connection takes the copy.
    let source = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    let mut number = 0;
    loop {
        let mut name = path.as_os_str().to_os_string();
        if number == 0 {
            name.push(format!(".v{version}.bak"));
        } else {
            name.push(format!(".v{version}.bak.{number}"));
        }
        let target = Path::new(&name);
        let destination = target
            .to_str()
            .ok_or(Error::Invalid("Invalid backup path."))?;
        match crate::backup::create_private(target) {
            Ok(file) => drop(file),
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
                number += 1;
                continue;
            }
            Err(error) => return Err(Error::Backup(error)),
        }
        if let Err(error) = vacuum_into(&source, destination) {
            let _ = std::fs::remove_file(target);
            return Err(error.into());
        }
        return Ok(());
    }
}

pub(crate) fn vacuum_into(source: &Connection, destination: &str) -> rusqlite::Result<()> {
    source.execute("VACUUM INTO ?", [destination])?;
    Ok(())
}

fn upgrade(tx: &Transaction) -> Result<()> {
    tx.execute_batch(include_str!("fields.sql"))?;
    for (column, name, colored) in [
        ("institution", INSTITUTION_FIELD, false),
        ("country", COUNTRY_FIELD, true),
    ] {
        let mut values = BTreeMap::<Id, Vec<(Id, String)>>::new();
        let mut stmt = tx.prepare(&format!(
            "SELECT s.area_id,p.id,p.{column} FROM projects p JOIN stages s ON s.id=p.stage_id",
        ))?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let value: String = row.get(2)?;
            let value = value.trim();
            if !value.is_empty() {
                values
                    .entry(row.get(0)?)
                    .or_default()
                    .push((row.get(1)?, value.into()));
            }
        }
        for (area, projects) in values {
            let field = insert_field(tx, area, name, colored)?;
            for (project, value) in projects {
                tx.execute(
                    "INSERT INTO project_values(project_id,field_id,value) VALUES (?,?,?)",
                    params![project, field, value],
                )?;
            }
        }
    }
    tx.execute_batch(
        "ALTER TABLE projects DROP COLUMN institution; ALTER TABLE projects DROP COLUMN country;",
    )?;
    Ok(())
}
