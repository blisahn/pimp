use super::*;
use crate::{agent::fold_turkish, backup::application_id, chat::ChatStore};
use chrono::NaiveDate;
use rusqlite::{OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};

#[derive(Debug, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum Scope {
    General,
    Project,
}

#[derive(Debug, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct ProposeMemory {
    scope: Scope,
    #[serde(rename = "type")]
    kind: MemoryKind,
    /// Up to 500 characters including the reason.
    text: String,
    /// Required for decisions only.
    date: Option<NaiveDate>,
    reason: Option<String>,
    /// ID from the current memory list.
    replaces: Option<Id>,
}

impl ProposeMemory {
    pub fn validate(self) -> Result<Self> {
        if self.replaces.is_some_and(|id| id <= 0) {
            return Err(Error::Invalid("Use a positive entry ID."));
        }
        let mut fields = MemoryFields {
            project_id: None,
            kind: self.kind,
            text: self.text,
            decided_on: self.date,
            reason: self.reason,
        };
        normalize(&mut fields)?;
        if char_count(&fields.text, fields.reason.as_deref()) > ENTRY_LIMIT {
            return Err(Error::MemoryTooLong);
        }
        Ok(Self {
            text: fields.text,
            reason: fields.reason,
            ..self
        })
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Outcome {
    Open,
    Saved,
    Skipped,
    Undone,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Issue {
    Changed,
    Full,
    Restored,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub enum ProposalAction {
    Save {
        fields: Option<MemoryFields>,
        #[serde(default)]
        as_new: bool,
    },
    Skip,
    Undo,
}

// A snapshot written before commit carries both sides of the operation.
// No provider receives this record, including after a session reset.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
enum Pending {
    Save { entry: Memory, as_new: bool },
    Skip(Id, String),
    Undo,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Proposal {
    pub id: String,
    database: i32,
    pub fields: MemoryFields,
    pub project_name: Option<String>,
    pub before: Option<Memory>,
    pub saved: Option<Memory>,
    pub outcome: Outcome,
    pub issue: Option<Issue>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pending: Option<Pending>,
}

fn key(text: &str) -> String {
    fold_turkish(&text.split_whitespace().collect::<Vec<_>>().join(" "))
}

fn duplicate(db: &Connection, fields: &MemoryFields) -> Result<bool> {
    let mut stmt = db.prepare(
        "SELECT text FROM memories WHERE enabled AND project_id IS ?1
         UNION ALL SELECT text FROM memory_skips WHERE project_id IS ?1",
    )?;
    let text = key(&fields.text);
    let mut rows = stmt.query([fields.project_id])?;
    while let Some(row) = rows.next()? {
        if key(&row.get::<_, String>(0)?) == text {
            return Ok(true);
        }
    }
    Ok(false)
}

pub(crate) fn trim_skips(tx: &Transaction) -> Result<()> {
    tx.execute("DELETE FROM memory_skips WHERE id IN (SELECT id FROM memory_skips ORDER BY id DESC LIMIT -1 OFFSET 100)", [])?;
    Ok(())
}

impl Store {
    pub fn memory_skip_count(&self) -> Result<i64> {
        Ok(self
            .db
            .query_row("SELECT count(*) FROM memory_skips", [], |row| row.get(0))?)
    }

    pub fn clear_memory_skips(&self) -> Result<()> {
        self.db.execute("DELETE FROM memory_skips", [])?;
        Ok(())
    }
}

impl ChatStore {
    pub fn proposal(
        &self,
        input: ProposeMemory,
        id: String,
        project: Option<Id>,
        sent: &[Memory],
    ) -> Result<Option<Proposal>> {
        let input = input.validate()?;
        let db = &self.0.store.db;
        let project_id = match input.scope {
            Scope::General => None,
            Scope::Project => Some(project.ok_or(Error::NotFound)?),
        };
        let project_name = project_id
            .map(|id| db.query_row("SELECT name FROM projects WHERE id=?", [id], |r| r.get(0)))
            .transpose()?;
        let fields = MemoryFields {
            project_id,
            kind: input.kind,
            text: input.text,
            decided_on: input.date,
            reason: input.reason,
        };
        if duplicate(db, &fields)? {
            return Ok(None);
        }
        let before = if let Some(old) = input.replaces {
            let visible = |entry: &&Memory| {
                entry.id == old
                    && entry.enabled
                    && (entry.fields.project_id.is_none() || entry.fields.project_id == project)
            };
            let current = enabled(db, project)?;
            if !current.iter().any(|e| e.id == old) {
                return Ok(None);
            }
            Some(sent.iter().find(visible).ok_or(Error::NotFound)?.clone())
        } else {
            None
        };
        Ok(Some(Proposal {
            id,
            database: application_id(db)?,
            fields,
            project_name,
            before,
            saved: None,
            outcome: Outcome::Open,
            issue: None,
            pending: None,
        }))
    }

    pub fn recover_proposal(&self, proposal: &mut Proposal) -> Result<()> {
        let db = &self.0.store.db;
        if proposal.pending.is_none()
            && proposal.outcome == Outcome::Open
            && let Some(saved) = db
                .query_row(
                    "SELECT * FROM memories WHERE proposal_id=?",
                    [&proposal.id],
                    |row| Ok(read(row)),
                )
                .optional()?
                .transpose()?
        {
            // Even an older, pre-checkpoint copy must not reapply the edit.
            let as_new = proposal
                .before
                .as_ref()
                .is_some_and(|old| old.id != saved.id);
            let changed = saved.fields != proposal.fields;
            proposal.complete(Pending::Save {
                entry: saved,
                as_new,
            });
            if changed {
                proposal.issue = Some(Issue::Changed);
            }
        }
        if let Some(pending) = proposal.pending.take() {
            let committed = match &pending {
                Pending::Skip(id, at) => db.query_row(
                    "SELECT EXISTS(SELECT 1 FROM memory_skips WHERE id=? AND skipped_at=?)",
                    params![id, at],
                    |r| r.get(0),
                )?,
                Pending::Save { .. } | Pending::Undo => {
                    let saved: bool = db.query_row(
                        "SELECT EXISTS(SELECT 1 FROM memories WHERE proposal_id=?)",
                        [&proposal.id],
                        |r| r.get(0),
                    )?;
                    saved != matches!(pending, Pending::Undo)
                }
            };
            if committed {
                proposal.complete(pending);
            }
        }
        if matches!(proposal.outcome, Outcome::Open | Outcome::Saved)
            && proposal.database != application_id(db)?
        {
            proposal.issue = Some(Issue::Restored);
        } else if proposal.outcome == Outcome::Open
            && proposal.issue.is_none()
            && let Some(before) = &proposal.before
            && !unchanged(db, before)?
        {
            proposal.issue = Some(Issue::Changed);
        }
        Ok(())
    }

    pub fn act_on_proposal(
        &mut self,
        mut proposal: Proposal,
        action: ProposalAction,
        checkpoint: impl FnOnce(&Proposal) -> std::io::Result<()>,
    ) -> Result<Proposal> {
        self.recover_proposal(&mut proposal)?;
        if proposal.issue == Some(Issue::Restored) {
            return Err(Error::Restored);
        }
        let tx = self
            .0
            .store
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let now = Utc::now();
        let pending = match (proposal.outcome, action) {
            (Outcome::Open, ProposalAction::Save { fields, as_new }) => {
                if as_new && proposal.issue != Some(Issue::Changed) {
                    return Err(Error::Invalid("The proposal does not require a new entry."));
                }
                let fields = fields.unwrap_or_else(|| proposal.fields.clone());
                let old = proposal.before.as_ref().filter(|_| !as_new);
                if let Some(old) = old
                    && !unchanged(&tx, old)?
                {
                    proposal.issue = Some(Issue::Changed);
                    return Ok(proposal);
                }
                if let Some(project) = fields.project_id {
                    crate::store::location(&tx, project)?;
                }
                let target = old.map(|entry| entry.id);
                let id = match save(&tx, target, fields, now) {
                    Ok(created) => created.or(target).ok_or(Error::NotFound)?,
                    Err(Error::MemoryListFull) => {
                        proposal.issue = Some(Issue::Full);
                        return Ok(proposal);
                    }
                    Err(error) => return Err(error),
                };
                tx.execute(
                    "UPDATE memories SET proposal_id=? WHERE id=?",
                    params![proposal.id, id],
                )?;
                Pending::Save {
                    entry: find(&tx, id)?,
                    as_new,
                }
            }
            (Outcome::Open, ProposalAction::Skip) => {
                let at = now.to_rfc3339();
                tx.execute(
                    "INSERT INTO memory_skips(project_id,text,skipped_at) VALUES (?,?,?)",
                    params![proposal.fields.project_id, proposal.fields.text, at],
                )?;
                trim_skips(&tx)?;
                Pending::Skip(tx.last_insert_rowid(), at)
            }
            (Outcome::Saved, ProposalAction::Undo) => {
                let entry = proposal.saved.as_ref().ok_or(Error::NotFound)?;
                if proposal.issue == Some(Issue::Changed) || !unchanged(&tx, entry)? {
                    proposal.issue = Some(Issue::Changed);
                    return Ok(proposal);
                }
                if let Some(before) = &proposal.before {
                    // Like deletion undo, restore the original entry even if
                    // other entries have since filled the list.
                    update(&tx, entry.id, &before.fields, now)?;
                    tx.execute(
                        "UPDATE memories SET proposal_id=? WHERE id=?",
                        params![before.proposal_id, entry.id],
                    )?;
                } else {
                    tx.execute("DELETE FROM memories WHERE id=?", [entry.id])?;
                }
                Pending::Undo
            }
            _ => return Ok(proposal),
        };
        proposal.pending = Some(pending);
        checkpoint(&proposal)?;
        tx.commit()?;
        let pending = proposal.pending.take().unwrap();
        proposal.complete(pending);
        Ok(proposal)
    }
}

fn unchanged(tx: &Connection, expected: &Memory) -> Result<bool> {
    Ok(tx
        .query_row("SELECT * FROM memories WHERE id=?", [expected.id], |row| {
            Ok(read(row))
        })
        .optional()?
        .transpose()?
        .as_ref()
        == Some(expected))
}

impl Proposal {
    fn complete(&mut self, pending: Pending) {
        self.issue = None;
        self.outcome = match pending {
            Pending::Save { entry, as_new } => {
                if as_new {
                    self.before = None;
                }
                self.saved = Some(entry);
                Outcome::Saved
            }
            Pending::Skip(..) => Outcome::Skipped,
            Pending::Undo => Outcome::Undone,
        };
    }
}
