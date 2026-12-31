//! The contract between the core and its entry points.
//!
//! Shared reads return a [`Snapshot`] with every derived value already computed.
//! Desktop writes go through one [`Action`].

use chrono::{DateTime, NaiveDate, NaiveTime, Utc};
use chrono_tz::Tz;
use serde::{Deserialize, Serialize};

pub type Id = i64;

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Snapshot {
    /// SQLite's data version on the connection that read this snapshot.
    pub data_version: i64,
    /// Today's date in the user's zone.
    pub local_date: NaiveDate,
    pub areas: Vec<Area>,
    /// Most urgent first: late, at risk, on track, done; then by days left, missing last.
    pub projects: Vec<Project>,
    pub tasks: Vec<Task>,
    pub today: Today,
    pub starred_done_today: usize,
    pub next_deadline: Option<NextDeadline>,
    /// Most recent completion first.
    pub done_today: Vec<Id>,
    /// Local calendar days, ending today.
    pub done_by_day: [usize; 7],
}

#[derive(Debug, Clone, PartialEq, Serialize, Default)]
pub struct Today {
    pub starred: Vec<Id>,
    pub overdue: Vec<Id>,
    pub due_today: Vec<Id>,
    pub upcoming: Vec<Id>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct NextDeadline {
    pub project_id: Id,
    pub deadline_id: Id,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Area {
    pub id: Id,
    pub name: String,
    /// In display order.
    pub stages: Vec<Stage>,
    /// In display order.
    pub fields: Vec<Field>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Stage {
    pub id: Id,
    pub name: String,
    /// Projects here need no more work before their deadlines.
    pub closed: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Field {
    pub id: Id,
    pub name: String,
    pub colored: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub struct FieldValue {
    pub field_id: Id,
    pub value: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Health {
    Late,
    AtRisk,
    OnTrack,
    Done,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Project {
    pub id: Id,
    pub area_id: Id,
    pub stage_id: Id,
    /// Order inside its stage on the board.
    pub position: i64,
    pub name: String,
    /// Non-empty values in field order.
    pub values: Vec<FieldValue>,
    pub notes: String,
    /// What reply is awaited; empty when none.
    pub waiting: String,
    /// Earliest first.
    pub deadlines: Vec<Deadline>,
    pub links: Vec<Link>,
    /// Open first, then by priority, due date (missing last) and id.
    pub tasks: Vec<ProjectTask>,
    pub health: Health,
    pub tasks_done: usize,
    pub tasks_total: usize,
    /// First open task in `tasks`.
    pub next_task: Option<Id>,
    pub completion_stage: Option<Id>,
    /// Days until the earliest deadline that has not passed, or else the latest passed one.
    pub days_left: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProjectTask {
    pub task_id: Id,
    /// What this program asks for in particular; may be empty.
    #[serde(default)]
    pub note: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Deadline {
    pub id: Id,
    pub label: String,
    pub date: NaiveDate,
    pub time: Option<NaiveTime>,
    pub zone: Option<Tz>,
    pub verified: bool,
    /// The same instant in the user's zone; only when both time and zone are known.
    pub local: Option<DateTime<Tz>>,
    /// Calendar days from today, using the local date when known.
    pub days_left: i64,
    /// Exact when `local` is known; otherwise true only after the whole day is over.
    pub passed: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Link {
    pub id: Id,
    pub title: String,
    pub url: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum Priority {
    High,
    Normal,
    Low,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Task {
    pub id: Id,
    pub title: String,
    pub notes: String,
    pub priority: Priority,
    pub due: Option<NaiveDate>,
    pub done_at: Option<DateTime<Utc>>,
    pub starred: bool,
    pub overdue: bool,
    pub project_ids: Vec<Id>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
pub enum MemoryKind {
    Note,
    Decision,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MemoryFields {
    /// None is General.
    pub project_id: Option<Id>,
    pub kind: MemoryKind,
    pub text: String,
    pub reason: Option<String>,
    pub decided_on: Option<NaiveDate>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Memory {
    pub id: Id,
    #[serde(flatten)]
    pub fields: MemoryFields,
    pub enabled: bool,
    pub proposal_id: Option<String>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

/// One change, applied in a single transaction. `id: None` creates, `Some` updates.
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Action {
    CreateArea {
        name: String,
        stages: Vec<NewStage>,
    },
    RenameArea {
        id: Id,
        name: String,
    },
    DeleteArea {
        id: Id,
    },
    SaveStage {
        id: Option<Id>,
        area_id: Id,
        name: String,
        closed: bool,
    },
    /// `stage_ids` must hold exactly the area's stages.
    ReorderStages {
        area_id: Id,
        stage_ids: Vec<Id>,
    },
    /// Refused while projects are in the stage or when it is the area's last one.
    DeleteStage {
        id: Id,
    },
    SaveField {
        id: Option<Id>,
        area_id: Id,
        name: String,
        colored: bool,
    },
    /// `field_ids` must hold exactly the area's fields.
    ReorderFields {
        area_id: Id,
        field_ids: Vec<Id>,
    },
    DeleteField {
        id: Id,
    },
    /// New projects go to the end of the stage. The stage must belong to the area.
    SaveProject {
        id: Option<Id>,
        area_id: Id,
        stage_id: Id,
        name: String,
        values: Vec<FieldValue>,
        notes: String,
        waiting: String,
    },
    /// Move to a zero-based index within a stage of the same area.
    MoveProject {
        id: Id,
        stage_id: Id,
        index: usize,
    },
    /// Also deletes tasks linked to no other project.
    DeleteProject {
        id: Id,
    },
    /// Needs at least one project.
    SaveTask {
        id: Option<Id>,
        title: String,
        notes: String,
        priority: Priority,
        due: Option<NaiveDate>,
        projects: Vec<TaskLink>,
    },
    UndoDelete {
        token: Id,
    },
    /// Takes back one assistant change from the history (ADR 0019).
    UndoChange {
        id: Id,
    },
    SetTaskStarred {
        id: Id,
        starred: bool,
    },
    SetTaskDone {
        id: Id,
        done: bool,
    },
    DeleteTask {
        id: Id,
    },
    SaveDeadline {
        id: Option<Id>,
        project_id: Id,
        label: String,
        date: NaiveDate,
        time: Option<NaiveTime>,
        zone: Option<Tz>,
        verified: bool,
    },
    DeleteDeadline {
        id: Id,
    },
    /// Only http, https and mailto URLs.
    SaveLink {
        id: Option<Id>,
        project_id: Id,
        title: String,
        url: String,
    },
    DeleteLink {
        id: Id,
    },
    SaveMemory {
        id: Option<Id>,
        #[serde(flatten)]
        fields: MemoryFields,
    },
    SetMemoryEnabled {
        id: Id,
        enabled: bool,
    },
    DeleteMemory {
        id: Id,
    },
}

#[derive(Debug, Clone, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct NewStage {
    pub name: String,
    #[serde(default)]
    pub closed: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct TaskLink {
    pub project_id: Id,
    #[serde(default)]
    pub note: String,
}
