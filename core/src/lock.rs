//! Keeps assistants out while the database file is replaced or upgraded (ADR 0019).

use crate::{Error, Result};
use std::{
    fs::{File, OpenOptions, TryLockError},
    path::Path,
    thread::sleep,
    time::{Duration, Instant},
};

const WAIT: Duration = Duration::from_secs(5);

/// Held until the file is dropped. The system releases it when a process dies.
pub(crate) fn acquire(database: &Path, exclusive: bool) -> Result<File> {
    let mut name = database.as_os_str().to_os_string();
    name.push(".lock");
    let file = OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(name)?;
    let deadline = Instant::now() + WAIT;
    loop {
        let result = if exclusive {
            file.try_lock()
        } else {
            file.try_lock_shared()
        };
        match result {
            Ok(()) => return Ok(file),
            Err(TryLockError::Error(error)) => return Err(error.into()),
            Err(TryLockError::WouldBlock) if Instant::now() >= deadline => {
                return Err(Error::Busy);
            }
            Err(TryLockError::WouldBlock) => sleep(Duration::from_millis(20)),
        }
    }
}
