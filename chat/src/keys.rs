use super::*;
use keyring::v1::{Entry, Error};
use zeroize::Zeroizing;

const SERVICE: &str = "com.pimp.chat";

impl Backend {
    /// Save a direct API credential in the system credential store.
    pub fn set_key(self, key: &str) -> Result<()> {
        let provider = api::Provider::from_backend(self).ok_or(Failure::Unsafe)?;
        if key.is_empty() || !key.bytes().all(|b| b.is_ascii_graphic()) {
            return Err(Failure::InvalidKey);
        }
        entry(SERVICE, provider)?
            .set_password(key)
            .map_err(|_| Failure::KeyringUnavailable)
    }

    /// Remove a direct API credential. An absent entry is already clear.
    pub fn clear_key(self) -> Result<()> {
        let provider = api::Provider::from_backend(self).ok_or(Failure::Unsafe)?;
        match entry(SERVICE, provider)?.delete_credential() {
            Ok(()) | Err(Error::NoEntry) => Ok(()),
            Err(_) => Err(Failure::KeyringUnavailable),
        }
    }

    pub fn key_exists(self) -> Result<bool> {
        let provider = api::Provider::from_backend(self).ok_or(Failure::Unsafe)?;
        read(provider).map(|key| key.is_some())
    }
}

fn entry(service: &str, provider: api::Provider) -> Result<Entry> {
    Entry::new(service, provider.name()).map_err(|_| Failure::KeyringUnavailable)
}

pub(super) fn read(provider: api::Provider) -> Result<Option<Zeroizing<String>>> {
    match entry(SERVICE, provider)?.get_password() {
        Ok(key) => Ok(Some(Zeroizing::new(key))),
        Err(Error::NoEntry) => Ok(None),
        Err(_) => Err(Failure::KeyringUnavailable),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::process::with_process_spawn_lock;
    use std::process::Command;

    #[test]
    #[ignore = "requires an unlocked system credential store"]
    fn credential_store_across_processes() {
        const MARKER: &str = "PIMP_CHAT_KEYRING_TEST_SERVICE";
        const FIXTURE: &str = "fictional-cross-process-credential";
        if let Ok(service) = std::env::var(MARKER) {
            let item = entry(&service, api::Provider::OpenAi).unwrap();
            let value = Zeroizing::new(
                item.get_password()
                    .map_err(|_| Failure::KeyringUnavailable)
                    .unwrap(),
            );
            assert!(*value == FIXTURE);
            return;
        }
        let service = format!("{SERVICE}.test.{}", Uuid::new_v4());
        let item = entry(&service, api::Provider::OpenAi).unwrap();
        item.set_password(FIXTURE)
            .map_err(|_| Failure::KeyringUnavailable)
            .unwrap();
        let child = with_process_spawn_lock(|| {
            Command::new(std::env::current_exe().unwrap())
                .args([
                    "--ignored",
                    "--exact",
                    "keys::tests::credential_store_across_processes",
                ])
                .env(MARKER, service)
                .spawn()
        })
        .and_then(|mut child| child.wait());
        let cleanup = item.delete_credential();
        assert!(child.unwrap().success());
        assert!(cleanup.is_ok());
    }
}
