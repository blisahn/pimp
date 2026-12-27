//! JSON import uses a top-level area name, stages, projects and tasks.
//! Project keys are local to the file and never persisted.
use crate::{
    Error, Result, Store,
    migration::{COUNTRY_FIELD, INSTITUTION_FIELD},
    model::{Action, FieldValue, Id, NewStage, Priority, TaskLink},
    store::{apply, required},
};
use chrono::{DateTime, NaiveDate, NaiveTime, Utc};
use chrono_tz::Tz;
use rusqlite::TransactionBehavior;
use serde::Deserialize;
use std::{collections::HashMap, path::Path};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ImportFile {
    pub area: String,
    pub stages: Vec<ImportStage>,
    pub projects: Vec<ImportProject>,
    #[serde(default)]
    pub tasks: Vec<ImportTask>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ImportStage {
    pub name: String,
    #[serde(default)]
    pub closed: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ImportProject {
    pub key: String,
    pub stage: String,
    pub name: String,
    #[serde(default)]
    pub institution: String,
    #[serde(default)]
    pub country: String,
    #[serde(default)]
    pub notes: String,
    #[serde(default)]
    pub waiting: String,
    #[serde(default)]
    pub deadlines: Vec<ImportDeadline>,
    #[serde(default)]
    pub links: Vec<ImportLink>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ImportDeadline {
    pub label: String,
    pub date: NaiveDate,
    pub time: Option<NaiveTime>,
    pub zone: Option<Tz>,
    #[serde(default)]
    pub verified: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ImportLink {
    pub title: String,
    pub url: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ImportTask {
    pub title: String,
    #[serde(default)]
    pub notes: String,
    pub priority: Priority,
    pub due: Option<NaiveDate>,
    #[serde(default)]
    pub done: bool,
    pub projects: Vec<ImportTaskLink>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ImportTaskLink {
    pub key: String,
    #[serde(default)]
    pub note: String,
}

impl Store {
    pub fn import(&mut self, file: impl AsRef<Path>, now: DateTime<Utc>) -> Result<Id> {
        let input: ImportFile = serde_json::from_slice(&std::fs::read(file)?)?;
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let name = required(&input.area)?;
        if tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM areas WHERE name=?)",
            [name],
            |r| r.get(0),
        )? {
            return Err(Error::Invalid("Area already exists."));
        }
        let create =
            |action| apply(&tx, action, now)?.ok_or(Error::Invalid("Expected a creation action."));
        let area_id = create(Action::CreateArea {
            name: name.into(),
            stages: input
                .stages
                .into_iter()
                .map(|s| NewStage {
                    name: s.name,
                    closed: s.closed,
                })
                .collect(),
        })?;
        let mut stages = HashMap::new();
        {
            let mut stmt = tx.prepare("SELECT name,id FROM stages WHERE area_id=?")?;
            let mut rows = stmt.query([area_id])?;
            while let Some(row) = rows.next()? {
                if stages
                    .insert(row.get::<_, String>(0)?, row.get::<_, Id>(1)?)
                    .is_some()
                {
                    return Err(Error::Invalid("Duplicate stage name."));
                }
            }
        }
        let map_field = |name: &str, colored, value: fn(&ImportProject) -> &str| {
            if input.projects.iter().any(|p| !value(p).trim().is_empty()) {
                create(Action::SaveField {
                    id: None,
                    area_id,
                    name: name.into(),
                    colored,
                })
                .map(Some)
            } else {
                Ok(None)
            }
        };
        let institution = map_field(INSTITUTION_FIELD, false, |p| &p.institution)?;
        let country = map_field(COUNTRY_FIELD, true, |p| &p.country)?;
        let mut keys = HashMap::new();
        for p in input.projects {
            let stage_id = *stages
                .get(p.stage.trim())
                .ok_or(Error::Invalid("Unknown stage name."))?;
            let values = [(institution, p.institution), (country, p.country)]
                .into_iter()
                .filter_map(|(id, value)| id.map(|field_id| FieldValue { field_id, value }))
                .collect();
            let project_id = create(Action::SaveProject {
                id: None,
                area_id,
                stage_id,
                name: p.name,
                values,
                notes: p.notes,
                waiting: p.waiting,
            })?;
            if keys
                .insert(required(&p.key)?.to_owned(), project_id)
                .is_some()
            {
                return Err(Error::Invalid("Duplicate project key."));
            }
            for d in p.deadlines {
                create(Action::SaveDeadline {
                    id: None,
                    project_id,
                    label: d.label,
                    date: d.date,
                    time: d.time,
                    zone: d.zone,
                    verified: d.verified,
                })?;
            }
            for l in p.links {
                create(Action::SaveLink {
                    id: None,
                    project_id,
                    title: l.title,
                    url: l.url,
                })?;
            }
        }
        for t in input.tasks {
            let mut projects = Vec::new();
            for link in t.projects {
                let project_id = *keys
                    .get(link.key.trim())
                    .ok_or(Error::Invalid("Unknown project key."))?;
                projects.push(TaskLink {
                    project_id,
                    note: link.note,
                });
            }
            let id = create(Action::SaveTask {
                id: None,
                title: t.title,
                notes: t.notes,
                priority: t.priority,
                due: t.due,
                projects,
            })?;
            if t.done {
                apply(&tx, Action::SetTaskDone { id, done: true }, now)?;
            }
        }
        tx.commit()?;
        Ok(area_id)
    }
}
