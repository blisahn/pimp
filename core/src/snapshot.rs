use crate::{Error, Result, Store, model::*, rules};
use chrono::{DateTime, Utc};
use chrono_tz::Tz;
use std::{collections::BTreeMap, str::FromStr};

fn parse<T: FromStr>(value: String) -> Result<T> {
    value
        .parse()
        .map_err(|_| Error::Storage(rusqlite::Error::InvalidQuery))
}

impl Store {
    pub fn snapshot(&self, now: DateTime<Utc>, zone: Tz) -> Result<Snapshot> {
        let tx = self.db.unchecked_transaction()?;
        // Reading the pragma starts the SQLite read transaction for this snapshot.
        let data_version = crate::store::data_version(&tx)?;
        let mut areas = BTreeMap::new();
        let mut projects = BTreeMap::new();
        let mut tasks = BTreeMap::new();
        {
            let mut stmt = tx.prepare("SELECT id,name FROM areas ORDER BY id")?;
            let mut rows = stmt.query([])?;
            while let Some(r) = rows.next()? {
                let id = r.get(0)?;
                areas.insert(
                    id,
                    Area {
                        id,
                        name: r.get(1)?,
                        stages: vec![],
                        fields: vec![],
                    },
                );
            }
        }
        {
            let mut stmt =
                tx.prepare("SELECT area_id,id,name,closed FROM stages ORDER BY area_id,position")?;
            let mut rows = stmt.query([])?;
            while let Some(r) = rows.next()? {
                let area = r.get::<_, Id>(0)?;
                areas
                    .get_mut(&area)
                    .ok_or(Error::NotFound)?
                    .stages
                    .push(Stage {
                        id: r.get(1)?,
                        name: r.get(2)?,
                        closed: r.get(3)?,
                    });
            }
        }
        {
            let mut stmt =
                tx.prepare("SELECT area_id,id,name,colored FROM fields ORDER BY area_id,position")?;
            let mut rows = stmt.query([])?;
            while let Some(r) = rows.next()? {
                let area = r.get::<_, Id>(0)?;
                areas
                    .get_mut(&area)
                    .ok_or(Error::NotFound)?
                    .fields
                    .push(Field {
                        id: r.get(1)?,
                        name: r.get(2)?,
                        colored: r.get(3)?,
                    });
            }
        }
        {
            let mut stmt = tx.prepare(
                "SELECT p.id,s.area_id,p.stage_id,p.position,p.name,p.notes,p.waiting
                FROM projects p JOIN stages s ON s.id=p.stage_id",
            )?;
            let mut rows = stmt.query([])?;
            while let Some(r) = rows.next()? {
                let id = r.get(0)?;
                projects.insert(
                    id,
                    Project {
                        id,
                        area_id: r.get(1)?,
                        stage_id: r.get(2)?,
                        position: r.get(3)?,
                        name: r.get(4)?,
                        values: vec![],
                        notes: r.get(5)?,
                        waiting: r.get(6)?,
                        deadlines: vec![],
                        links: vec![],
                        tasks: vec![],
                        health: Health::OnTrack,
                        tasks_done: 0,
                        tasks_total: 0,
                        next_task: None,
                        completion_stage: None,
                        days_left: None,
                    },
                );
            }
        }
        {
            let mut stmt = tx.prepare(
                "SELECT v.project_id,v.field_id,v.value FROM project_values v
                 JOIN fields f ON f.id=v.field_id ORDER BY v.project_id,f.position",
            )?;
            let mut rows = stmt.query([])?;
            while let Some(r) = rows.next()? {
                let project_id: Id = r.get(0)?;
                projects
                    .get_mut(&project_id)
                    .ok_or(Error::NotFound)?
                    .values
                    .push(FieldValue {
                        field_id: r.get(1)?,
                        value: r.get(2)?,
                    });
            }
        }
        {
            let mut stmt =
                tx.prepare("SELECT id,title,notes,priority,due,done_at,starred FROM tasks")?;
            let mut rows = stmt.query([])?;
            while let Some(r) = rows.next()? {
                let id = r.get(0)?;
                let priority = match r.get::<_, String>(3)?.as_str() {
                    "high" => Priority::High,
                    "normal" => Priority::Normal,
                    "low" => Priority::Low,
                    _ => return Err(Error::Storage(rusqlite::Error::InvalidQuery)),
                };
                tasks.insert(
                    id,
                    Task {
                        id,
                        title: r.get(1)?,
                        notes: r.get(2)?,
                        priority,
                        due: r.get::<_, Option<String>>(4)?.map(parse).transpose()?,
                        done_at: r.get::<_, Option<String>>(5)?.map(parse).transpose()?,
                        starred: r.get(6)?,
                        overdue: false,
                        project_ids: vec![],
                    },
                );
            }
        }
        {
            let mut stmt = tx.prepare(
                "SELECT project_id,task_id,note FROM task_links ORDER BY task_id,project_id",
            )?;
            let mut rows = stmt.query([])?;
            while let Some(r) = rows.next()? {
                let project_id: Id = r.get(0)?;
                let task_id: Id = r.get(1)?;
                tasks
                    .get_mut(&task_id)
                    .ok_or(Error::NotFound)?
                    .project_ids
                    .push(project_id);
                projects
                    .get_mut(&project_id)
                    .ok_or(Error::NotFound)?
                    .tasks
                    .push(ProjectTask {
                        task_id,
                        note: r.get(2)?,
                    });
            }
        }
        {
            let mut stmt = tx.prepare("SELECT project_id,id,title,url FROM links ORDER BY id")?;
            let mut rows = stmt.query([])?;
            while let Some(r) = rows.next()? {
                let project_id: Id = r.get(0)?;
                projects
                    .get_mut(&project_id)
                    .ok_or(Error::NotFound)?
                    .links
                    .push(Link {
                        id: r.get(1)?,
                        title: r.get(2)?,
                        url: r.get(3)?,
                    });
            }
        }
        {
            let mut stmt =
                tx.prepare("SELECT project_id,id,label,date,time,zone,verified FROM deadlines")?;
            let mut rows = stmt.query([])?;
            while let Some(r) = rows.next()? {
                let project_id: Id = r.get(0)?;
                projects
                    .get_mut(&project_id)
                    .ok_or(Error::NotFound)?
                    .deadlines
                    .push(Deadline {
                        id: r.get(1)?,
                        label: r.get(2)?,
                        date: parse(r.get(3)?)?,
                        time: r.get::<_, Option<String>>(4)?.map(parse).transpose()?,
                        zone: r.get::<_, Option<String>>(5)?.map(parse).transpose()?,
                        verified: r.get(6)?,
                        local: None,
                        days_left: 0,
                        passed: false,
                    });
            }
        }
        tx.commit()?;
        let mut snapshot = Snapshot {
            data_version,
            local_date: now.with_timezone(&zone).date_naive(),
            areas: areas.into_values().collect(),
            projects: projects.into_values().collect(),
            tasks: tasks.into_values().collect(),
            today: Today::default(),
            starred_done_today: 0,
            next_deadline: None,
            done_today: vec![],
            done_by_day: [0; 7],
        };
        rules::derive(&mut snapshot, now, zone);
        Ok(snapshot)
    }
}
