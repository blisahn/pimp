use crate::Backend;
use serde::{Deserialize, Serialize};
use std::sync::LazyLock;

/// A model of an installed program: what to pass to it and what to show.
#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct Choice {
    pub id: String,
    pub name: String,
}

#[derive(Deserialize, Serialize)]
pub struct Pricing {
    pub input_usd_per_million: f64,
    pub output_usd_per_million: f64,
}

#[derive(Deserialize, Serialize)]
pub struct Model {
    pub id: String,
    pub pricing: Pricing,
    pub long_prompt: Option<LongPromptPricing>,
}

#[derive(Deserialize, Serialize)]
pub struct LongPromptPricing {
    pub above_input_tokens: u32,
    pub pricing: Pricing,
}

#[derive(Deserialize, Serialize)]
pub struct ApiModels {
    pub backend: Backend,
    pub default: String,
    pub choices: Vec<Model>,
    pub prices_checked: String,
}

pub fn models() -> &'static [ApiModels; 2] {
    static MODELS: LazyLock<[ApiModels; 2]> = LazyLock::new(|| {
        serde_json::from_str(include_str!("../model-catalog.json")).expect("valid model catalog")
    });
    &MODELS
}

pub(crate) fn default_model(backend: Backend) -> &'static str {
    &models()
        .iter()
        .find(|group| group.backend == backend)
        .unwrap()
        .default
}
