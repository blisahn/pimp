use super::{Provider, *};
use reqwest::{Client, Response, header::HeaderValue};
use std::{future::Future, time::Duration};
use tokio::runtime::Runtime;

const IDLE: Duration = Duration::from_secs(120);
const MAX_EVENT: usize = 16 * 1024 * 1024;

pub(super) struct Http {
    runtime: Option<Runtime>,
    client: Client,
    base: String,
    provider: Provider,
    key: zeroize::Zeroizing<String>,
}

pub(super) struct RequestError {
    pub failure: Failure,
    pub retry: Option<Duration>,
    pub rejected_history: bool,
}

impl From<Failure> for RequestError {
    fn from(failure: Failure) -> Self {
        Self {
            failure,
            retry: None,
            rejected_history: false,
        }
    }
}

impl Http {
    pub fn new(provider: Provider) -> Result<Self> {
        #[cfg(test)]
        let test = super::tests::connection_override();
        #[cfg(test)]
        let (base, key) = match test {
            Some((base, key)) => (base, key.map(zeroize::Zeroizing::new)),
            None => (provider.base().into(), keys::read(provider)?),
        };
        #[cfg(not(test))]
        let (base, key) = (provider.base().into(), keys::read(provider)?);
        let key = key.ok_or(Failure::NoKey)?;
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .map_err(|_| Failure::ProviderUnreachable)?;
        let client = Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .retry(reqwest::retry::never())
            .connect_timeout(Duration::from_secs(10))
            .read_timeout(IDLE)
            .build()
            .map_err(|_| Failure::ProviderUnreachable)?;
        Ok(Self {
            runtime: Some(runtime),
            client,
            base,
            provider,
            key,
        })
    }

    fn wait<T>(&self, future: impl Future<Output = T>, cancel: &AtomicBool) -> Result<T> {
        self.runtime.as_ref().unwrap().block_on(async {
            tokio::select! {
                biased;
                () = cancelled(cancel) => Err(Failure::Cancelled),
                value = future => Ok(value),
            }
        })
    }

    pub fn delay(&self, duration: Duration, cancel: &AtomicBool) -> Result<()> {
        self.wait(async { tokio::time::sleep(duration).await }, cancel)
    }

    pub fn open(
        &self,
        body: Option<&Value>,
        cancel: &AtomicBool,
    ) -> std::result::Result<Response, RequestError> {
        // reqwest starts its timers while the request is built, outside `wait`.
        let _runtime = self.runtime.as_ref().unwrap().enter();
        let url = format!(
            "{}/{}",
            self.base,
            body.map_or("models", |_| self.provider.endpoint())
        );
        let mut request = if let Some(body) = body {
            self.client
                .post(url)
                .header("accept", "text/event-stream")
                .json(body)
        } else {
            self.client.get(url)
        };
        let mut secret = match self.provider {
            Provider::OpenAi => {
                let bearer = zeroize::Zeroizing::new(format!("Bearer {}", *self.key));
                HeaderValue::from_str(&bearer)
            }
            Provider::Anthropic => HeaderValue::from_str(&self.key),
        }
        .map_err(|_| Failure::InvalidKey)?;
        secret.set_sensitive(true);
        request = match self.provider {
            Provider::OpenAi => request.header("authorization", secret),
            Provider::Anthropic => {
                let request = request
                    .header("x-api-key", secret)
                    .header("anthropic-version", "2026-10-21");
                if body.is_some() {
                    request.header(
                        "anthropic-beta",
                        "compact-2026-01-12,thinking-binding-controls-2026-08-01",
                    )
                } else {
                    request
                }
            }
        };
        let mut response = self
            .wait(request.send(), cancel)?
            .map_err(|error| RequestError {
                failure: Failure::ProviderUnreachable,
                retry: (body.is_none() || error.is_connect()).then_some(Duration::ZERO),
                rejected_history: false,
            })?;
        if response.status().is_success() {
            return Ok(response);
        }
        let status = response.status().as_u16();
        let retry_after = retry_after(&response);
        let mut bytes = Vec::new();
        // Error bodies are only used to classify failures. Never pass them to events or disk.
        while let Ok(Some(chunk)) = self.wait(response.chunk(), cancel)? {
            if bytes.len() + chunk.len() > 64 * 1024 {
                break;
            }
            bytes.extend_from_slice(&chunk);
        }
        let error: Value = serde_json::from_slice(&bytes).unwrap_or_default();
        Err(classify(
            self.provider,
            status,
            &error["error"],
            retry_after,
        ))
    }

    pub fn receive(
        &self,
        response: Response,
        turn: &mut Turn<'_>,
    ) -> std::result::Result<Reply, RequestError> {
        let mut stream = Stream::new(self.provider);
        let mut response = response;
        let mut buffer = Vec::new();
        let mut data = Vec::new();
        let mut received = false;
        loop {
            let chunk = self.wait(response.chunk(), turn.cancel)?;
            let Some(chunk) = chunk.map_err(|_| Failure::ProviderUnreachable)? else {
                return Err(Failure::Protocol.into());
            };
            buffer.extend_from_slice(&chunk);
            let mut consumed = 0;
            for line in buffer.split_inclusive(|&b| b == b'\n') {
                if !line.ends_with(b"\n") {
                    break;
                }
                consumed += line.len();
                let line = line.strip_suffix(b"\n").unwrap();
                let line = line.strip_suffix(b"\r").unwrap_or(line);
                if let Some(field) = line.strip_prefix(b"data:") {
                    if !data.is_empty() {
                        data.push(b'\n');
                    }
                    data.extend_from_slice(field.strip_prefix(b" ").unwrap_or(field));
                    if data.len() > MAX_EVENT {
                        return Err(Failure::Protocol.into());
                    }
                } else if line.is_empty() && !data.is_empty() {
                    let value: Value =
                        serde_json::from_slice(&data).map_err(|_| Failure::Protocol)?;
                    data.clear();
                    let event = string(&value["type"])?;
                    if matches!(event, "error" | "response.failed") {
                        let detail = if event == "error" && self.provider == Provider::OpenAi {
                            &value
                        } else if event == "error" {
                            &value["error"]
                        } else {
                            &value["response"]["error"]
                        };
                        let mut error = classify(self.provider, 0, detail, None);
                        if received {
                            error.retry = None;
                            if error.failure == Failure::EncryptedReasoningRejected {
                                error.failure = Failure::Protocol;
                            }
                        }
                        return Err(error);
                    }
                    received |= !matches!(
                        event,
                        "ping" | "message_start" | "response.created" | "response.in_progress"
                    );
                    if let Some(reply) = stream.event(event, &value, turn)? {
                        return Ok(reply);
                    }
                }
            }
            buffer.drain(..consumed);
            if buffer.len() + data.len() > MAX_EVENT {
                return Err(Failure::Protocol.into());
            }
        }
    }
}

impl Drop for Http {
    fn drop(&mut self) {
        // DNS resolution may still be exiting on a blocking Tokio thread.
        self.runtime.take().unwrap().shutdown_background();
    }
}

async fn cancelled(cancel: &AtomicBool) {
    while !cancel.load(std::sync::atomic::Ordering::Relaxed) {
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

fn retry_after(response: &Response) -> Option<Duration> {
    let value = response.headers().get("retry-after")?.to_str().ok()?;
    let seconds = value.parse::<u64>().ok().or_else(|| {
        let at = chrono::DateTime::parse_from_rfc2822(value)
            .ok()?
            .timestamp();
        Some(at.saturating_sub(chrono::Utc::now().timestamp()).max(0) as u64)
    })?;
    Some(Duration::from_secs(seconds.min(30)))
}

fn classify(
    provider: Provider,
    status: u16,
    error: &Value,
    delay: Option<Duration>,
) -> RequestError {
    let kind = error["type"].as_str().unwrap_or_default();
    let code = error["code"].as_str().unwrap_or_default();
    let message = error["message"].as_str().unwrap_or_default();
    let failure = match (status, code, kind) {
        (_, "model_not_found", _) => Failure::ModelUnavailable,
        (413, _, _) => Failure::FileRejected,
        (_, _, _) if attachments::file_error(error) => Failure::FileRejected,
        (404, _, "not_found_error")
            if provider == Provider::Anthropic && process::mentions_model(message) =>
        {
            Failure::ModelUnavailable
        }
        (404, _, _) => Failure::Protocol,
        (_, "invalid_encrypted_content", _) => Failure::EncryptedReasoningRejected,
        (401 | 403, _, _) | (_, _, "authentication_error" | "permission_error") => {
            Failure::KeyRejected
        }
        (402, _, _)
        | (
            _,
            "insufficient_quota"
            | "billing_hard_limit_reached"
            | "organization_usage_limit_exceeded",
            _,
        ) => Failure::NoCredit,
        (400, _, _) if message.starts_with("Your credit balance is too low") => Failure::NoCredit,
        (429, _, _) | (_, "rate_limit_exceeded", _) | (_, _, "rate_limit_error") => {
            Failure::RateLimited
        }
        (500..=599, _, _) | (_, "server_error", _) | (_, _, "overloaded_error" | "api_error") => {
            Failure::ProviderOverloaded
        }
        (_, "context_length_exceeded", _) => Failure::ContextWindowExceeded,
        _ => Failure::Protocol,
    };
    let retry = matches!(failure, Failure::RateLimited | Failure::ProviderOverloaded)
        .then_some(delay.unwrap_or(Duration::ZERO));
    RequestError {
        failure,
        retry,
        rejected_history: status == 400 && failure == Failure::Protocol,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn file_rejections_need_a_code_or_status_and_do_not_restart_history() {
        for (status, error, failure) in [
            (413, json!({}), Failure::FileRejected),
            (400, json!({"code":"invalid_image"}), Failure::FileRejected),
            (
                400,
                json!({"type":"request_too_large"}),
                Failure::FileRejected,
            ),
            (
                400,
                json!({"message":"This image was invalid"}),
                Failure::Protocol,
            ),
        ] {
            let error = classify(Provider::Anthropic, status, &error, Some(Duration::ZERO));
            assert_eq!(error.failure, failure);
            assert_eq!(error.retry, None);
            assert_eq!(error.rejected_history, failure == Failure::Protocol);
        }
    }

    #[test]
    fn model_refusals_never_retry_or_reject_history() {
        for status in [0, 400, 403, 404, 429, 503] {
            let error = classify(
                Provider::OpenAi,
                status,
                &json!({"code":"model_not_found"}),
                Some(Duration::ZERO),
            );
            assert_eq!(error.failure, Failure::ModelUnavailable);
            assert_eq!(error.retry, None);
            assert!(!error.rejected_history);
        }
        for (provider, message, expected) in [
            (
                Provider::Anthropic,
                "model: fictional",
                Failure::ModelUnavailable,
            ),
            (Provider::Anthropic, "resource not found", Failure::Protocol),
            (Provider::OpenAi, "model: fictional", Failure::Protocol),
        ] {
            let error = classify(
                provider,
                404,
                &json!({"type":"not_found_error","message":message}),
                None,
            );
            assert_eq!(error.failure, expected);
            assert_eq!(error.retry, None);
            assert!(!error.rejected_history);
        }
    }
}
