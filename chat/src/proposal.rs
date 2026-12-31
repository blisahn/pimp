use super::*;
use pimp_core::memory::{Outcome, requests_memory};

pub(super) fn proposing(name: &str) -> bool {
    matches!(name, "propose_memory" | "mcp__pimp__propose_memory")
}

fn internal(backend: Option<Backend>, step: &Step) -> bool {
    let name = if backend == Some(Backend::Claude) {
        step.tool.strip_prefix("mcp__pimp__").unwrap_or_default()
    } else {
        &step.tool
    };
    matches!(
        name,
        "overview"
            | "get_project"
            | "list_tasks"
            | "search"
            | "create_area"
            | "save_project"
            | "save_task"
            | "save_deadline"
            | "save_link"
            | "ask_user"
            | "propose_memory"
    )
}

impl Conversation {
    pub(super) fn prepare_proposal(
        &mut self,
        database: &ChatStore,
        sent: &[Memory],
        mut calls: Vec<(usize, ProposeMemory)>,
    ) -> bool {
        let (answer, past) = self.messages.split_last_mut().unwrap();
        if answer.error.is_some() {
            return false;
        }
        calls.sort_by_key(|(index, _)| *index);
        answer.proposal = calls.into_iter().find_map(|(_, input)| {
            database
                .proposal(input, Uuid::new_v4().to_string(), self.project_id, sent)
                .ok()
                .flatten()
        });
        let (user, earlier) = past.split_last().unwrap();
        // Selected options were written by the assistant. They cannot grant approval.
        let selected = user.text.starts_with("> ")
            && earlier.last().is_some_and(|reply| {
                reply
                    .questions
                    .iter()
                    .flat_map(|q| &q.options)
                    .any(|option| {
                        user.text
                            .lines()
                            .any(|line| !line.starts_with("> ") && line.contains(option))
                    })
            });
        answer.proposal.is_some()
            && user.attachments.is_empty()
            && answer
                .steps
                .iter()
                .all(|step| internal(answer.backend, step))
            && !selected
            && requests_memory(&user.text)
    }

    pub(super) fn recover_proposals(&mut self, database: &ChatStore) -> io::Result<()> {
        for message in &mut self.messages {
            if message.error.is_some() {
                message.proposal = None;
            }
            if let Some(proposal) = &mut message.proposal {
                database
                    .recover_proposal(proposal)
                    .map_err(io::Error::other)?;
            }
        }
        Ok(())
    }

    pub(super) fn act(
        &mut self,
        file: &mut Snapshot,
        db: &mut ChatStore,
        index: usize,
        action: ProposalAction,
    ) -> io::Result<Proposal> {
        let original = self.messages[index].proposal.clone().unwrap();
        let skip = matches!(action, ProposalAction::Skip);
        let result = db.act_on_proposal(original.clone(), action, |pending| {
            // Raw provider transcripts contain tool arguments. After a skip,
            // continue from quoted history instead of replaying those arguments.
            if skip {
                self.api = None;
                if let Some(last) = self.sessions.last_mut() {
                    last.seen = 0;
                }
            }
            self.messages[index].proposal = Some(pending.clone());
            file.save(self)
        });
        let proposal = match result {
            Ok(p) => p,
            Err(error) => {
                self.messages[index].proposal = Some(original);
                return Err(io::Error::other(error));
            }
        };
        if proposal == original {
            return Ok(proposal);
        }
        self.messages[index].proposal = Some(proposal.clone());
        // A committed operation already has a durable checkpoint. The next
        // open can recover it even if publishing the final outcome fails.
        if let Err(error) = file.save(self)
            && proposal.outcome == Outcome::Open
        {
            return Err(error);
        }
        Ok(proposal)
    }
}

impl Conversations {
    pub fn chat_proposal(
        &self,
        id: Uuid,
        proposal_id: Uuid,
        action: ProposalAction,
    ) -> io::Result<Proposal> {
        let _lock = self.lock()?;
        let (mut c, mut file) = self.load(id)?;
        let mut database = ChatStore::open(&self.programs.database).map_err(io::Error::other)?;
        let key = proposal_id.to_string();
        let index = c
            .messages
            .iter()
            .position(|message| {
                message.role == Role::Assistant
                    && message.error.is_none()
                    && message.proposal.as_ref().is_some_and(|p| p.id == key)
            })
            .ok_or(io::ErrorKind::NotFound)?;
        c.act(&mut file, &mut database, index, action)
    }
}
