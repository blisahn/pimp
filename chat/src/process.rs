use super::*;
use rustix::{
    fs::{OFlags, fcntl_setfl},
    process::{Pid, Signal, WaitId, WaitIdOptions, kill_process_group, waitid},
};
use std::{
    io::{BufRead, BufReader, Read, Write},
    os::unix::process::CommandExt,
    process::{Child, ChildStdout, Command, Stdio},
    sync::atomic::Ordering,
    thread,
    time::{Duration, Instant},
};

const LINE_LIMIT: u64 = 2 * 1024 * 1024;
const STDERR_LIMIT: usize = 8192;

pub(crate) struct Process<'a> {
    child: Child,
    stdout: BufReader<ChildStdout>,
    stderr: Vec<u8>,
    cancel: &'a AtomicBool,
    deadline: Option<Instant>,
}

impl Programs {
    pub(crate) fn command(&self, backend: Backend, cwd: &Path) -> Command {
        let mut cmd = Command::new(match backend {
            Backend::Claude => &self.claude,
            Backend::Codex => &self.codex,
            _ => unreachable!(),
        });
        cmd.current_dir(cwd).env_clear();
        // In particular, no provider keys, auth tokens, API endpoints or debug flags.
        for name in [
            "PATH",
            "HOME",
            "LANG",
            "XDG_RUNTIME_DIR",
            "DBUS_SESSION_BUS_ADDRESS",
            "XDG_CONFIG_HOME",
            "XDG_DATA_HOME",
        ] {
            if let Some(value) = std::env::var_os(name) {
                cmd.env(name, value);
            }
        }
        let home = match backend {
            Backend::Codex => "CODEX_HOME",
            Backend::Claude => "CLAUDE_CONFIG_DIR",
            _ => unreachable!(),
        };
        if let Some(value) = std::env::var_os(home) {
            cmd.env(home, value);
        }
        cmd
    }
}

impl<'a> Process<'a> {
    pub fn spawn(cmd: &mut Command, cancel: &'a AtomicBool) -> Result<Self> {
        if cancel.load(Ordering::Relaxed) {
            return Err(Failure::Cancelled);
        }
        let mut child = cmd
            .process_group(0)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| {
                if e.kind() == io::ErrorKind::NotFound {
                    Failure::Missing
                } else {
                    Failure::Program
                }
            })?;
        let stdout = BufReader::new(child.stdout.take().unwrap());
        let p = Self {
            child,
            stdout,
            stderr: vec![],
            cancel,
            deadline: Some(Instant::now() + Duration::from_secs(30)),
        };
        fcntl_setfl(p.child.stdin.as_ref().unwrap(), OFlags::NONBLOCK)
            .map_err(|_| Failure::Program)?;
        fcntl_setfl(p.stdout.get_ref(), OFlags::NONBLOCK).map_err(|_| Failure::Program)?;
        fcntl_setfl(p.child.stderr.as_ref().unwrap(), OFlags::NONBLOCK)
            .map_err(|_| Failure::Program)?;
        Ok(p)
    }

    pub fn timeout(&mut self, duration: Duration) {
        self.deadline = Some(Instant::now() + duration);
    }

    pub fn begin_turn(&mut self) {
        self.deadline = None;
    }

    fn check(&mut self) -> Result<()> {
        if self.cancel.load(Ordering::Relaxed) {
            return Err(Failure::Cancelled);
        }
        if self.deadline.is_some_and(|d| Instant::now() >= d) {
            return Err(Failure::Timeout);
        }
        let mut buf = [0; 8192];
        if let Ok(n) = self.child.stderr.as_mut().unwrap().read(&mut buf) {
            self.stderr
                .extend_from_slice(&buf[..n.min(STDERR_LIMIT - self.stderr.len())]);
        }
        Ok(())
    }

    pub fn missing_session(&mut self) -> bool {
        let _ = self.check();
        lost(&String::from_utf8_lossy(&self.stderr))
    }

    pub fn write(&mut self, mut input: &[u8]) -> Result<()> {
        while !input.is_empty() {
            self.check()?;
            match self.child.stdin.as_mut().unwrap().write(input) {
                Ok(0) => return Err(Failure::Program),
                Ok(n) => input = &input[n..],
                Err(e) if e.kind() == io::ErrorKind::WouldBlock => self.pause()?,
                Err(_) => return Err(Failure::Program),
            }
        }
        Ok(())
    }
    pub fn close_input(&mut self) {
        self.child.stdin.take();
    }

    // Leave the leader waitable until Drop has signalled its process group.
    // Otherwise the kernel could recycle its pid before we send the signal.
    fn exited(&self) -> Result<Option<bool>> {
        let pid = Pid::from_raw(self.child.id() as i32).ok_or(Failure::Program)?;
        let status = waitid(
            WaitId::Pid(pid),
            WaitIdOptions::EXITED | WaitIdOptions::NOHANG | WaitIdOptions::NOWAIT,
        )
        .map_err(|_| Failure::Program)?;
        Ok(status.map(|s| s.exit_status() == Some(0)))
    }

    fn pause(&self) -> Result<()> {
        if self.exited()?.is_some() {
            return Err(Failure::Program);
        }
        thread::sleep(Duration::from_millis(10));
        Ok(())
    }
    pub fn line(&mut self) -> Result<Option<Vec<u8>>> {
        let mut data = vec![];
        let mut exited = false;
        loop {
            self.check()?;
            let remaining = LINE_LIMIT + 1 - data.len() as u64;
            let read = self
                .stdout
                .by_ref()
                .take(remaining)
                .read_until(b'\n', &mut data);
            if data.len() as u64 > LINE_LIMIT {
                return Err(Failure::Protocol);
            }
            match read {
                Ok(0) if data.is_empty() => return Ok(None),
                Ok(_) => return Ok(Some(data)),
                // Read once more after exit in case data raced with the exit.
                // A hanging descendant may keep the pipe open indefinitely.
                Err(e) if e.kind() == io::ErrorKind::WouldBlock && !exited => {
                    exited = self.exited()?.is_some();
                    if !exited {
                        thread::sleep(Duration::from_millis(10));
                    }
                }
                Err(_) => return Err(Failure::Program),
            }
        }
    }
    pub fn json(&mut self) -> Result<Value> {
        let line = self.line()?.ok_or(Failure::Program)?;
        serde_json::from_slice(&line).map_err(|_| Failure::Protocol)
    }

    pub fn finish(&mut self) -> Result<bool> {
        self.close_input();
        self.deadline = Some(Instant::now() + Duration::from_secs(5));
        loop {
            self.check()?;
            if let Some(success) = self.exited()? {
                return Ok(success);
            }
            thread::sleep(Duration::from_millis(10));
        }
    }
}

impl Drop for Process<'_> {
    fn drop(&mut self) {
        if let Some(pid) = Pid::from_raw(self.child.id() as i32) {
            let _ = kill_process_group(pid, Signal::KILL);
        }
        let _ = self.child.wait();
    }
}

pub(crate) fn lost(s: &str) -> bool {
    let s = s.to_ascii_lowercase();
    [
        "no conversation found with session id",
        "session not found",
        "no rollout found for thread",
        "thread not found",
        "no saved thread found",
    ]
    .iter()
    .any(|v| s.contains(v))
}
