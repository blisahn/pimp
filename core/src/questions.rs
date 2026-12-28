//! Shared input contract for the chat-only MCP tool.
use crate::{Error, Result};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct Question {
    #[cfg_attr(feature = "schema", schemars(length(min = 1, max = 200)))]
    pub title: String,
    /// Distinct answers, up to 80 characters each.
    #[cfg_attr(feature = "schema", schemars(length(min = 2, max = 5)))]
    pub options: Vec<String>,
    #[serde(default)]
    pub multiple: bool,
}

#[derive(Debug, Deserialize)]
#[cfg_attr(feature = "schema", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct AskUser {
    #[cfg_attr(feature = "schema", schemars(length(min = 1, max = 4)))]
    pub questions: Vec<Question>,
}

impl AskUser {
    pub fn validate(mut self) -> Result<Vec<Question>> {
        if !(1..=4).contains(&self.questions.len()) {
            return Err(Error::Invalid("Ask one to four questions."));
        }
        for question in &mut self.questions {
            question.title = clean(&question.title, 200)?;
            if !(2..=5).contains(&question.options.len()) {
                return Err(Error::Invalid("Provide two to five options per question."));
            }
            let mut seen = std::collections::HashSet::new();
            for option in &mut question.options {
                *option = clean(option, 80)?;
                if !seen.insert(option.as_str()) {
                    return Err(Error::Invalid("Options must be distinct."));
                }
            }
        }
        Ok(self.questions)
    }
}

fn clean(text: &str, limit: usize) -> Result<String> {
    if text.trim().is_empty() || text.chars().count() > limit {
        return Err(Error::Invalid(
            "Use nonblank titles up to 200 characters and options up to 80.",
        ));
    }
    Ok(text.split_whitespace().collect::<Vec<_>>().join(" "))
}
