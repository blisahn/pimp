use super::*;
#[cfg(target_os = "linux")]
use rustix::process::set_parent_process_death_signal;
use rustix::{
    fs::{OFlags, fcntl_setfl},
    process::{Pid, Signal, WaitId, WaitIdOptions, kill_process_group, waitid},
};
use std::{
    collections::VecDeque,
    ffi::OsStr,
    io::{BufRead, BufReader, Read, Write},
    os::unix::fs::{DirBuilderExt, PermissionsExt},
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
    pending: VecDeque<u8>,
    extra_line: u64,
    stderr: Vec<u8>,
    cancel: &'a AtomicBool,
    deadline: Option<Instant>,
    idle: Option<Duration>,
}

fn directories(path: &OsStr) -> impl Iterator<Item = PathBuf> + '_ {
    std::env::split_paths(path).filter(|dir| !dir.as_os_str().is_empty())
}

fn locate(name: &str, path: &OsStr, home: Option<&Path>, cwd: &Path) -> PathBuf {
    directories(path)
        .map(|directory| cwd.join(directory))
        .chain(
            home.into_iter().flat_map(|home| {
                [".local/bin", ".npm-global/bin", "bin"].map(|dir| home.join(dir))
            }),
        )
        .chain([PathBuf::from("/usr/local/bin")])
        .map(|directory| directory.join(name))
        .find(|program| {
            program
                .metadata()
                .is_ok_and(|meta| meta.is_file() && meta.permissions().mode() & 0o111 != 0)
        })
        .unwrap_or_else(|| name.into())
}

fn script_path(program: &Path, path: &OsStr) -> Option<std::ffi::OsString> {
    let parent = program.parent().filter(|dir| dir.is_absolute());
    std::env::join_paths(
        parent
            .into_iter()
            .map(Path::to_path_buf)
            .chain(directories(path)),
    )
    .ok()
}

impl Programs {
    pub fn desktop(chat: &Path, database: PathBuf, executable: &Path) -> io::Result<Self> {
        let mut dirs = std::fs::DirBuilder::new();
        dirs.recursive(true).mode(0o700).create(chat)?;
        store::private(chat)?;
        let work = chat.join("work");
        dirs.create(&work)?;
        store::private(&work)?;
        let path = std::env::var_os("PATH").unwrap_or_default();
        let home = std::env::var_os("HOME").map(PathBuf::from);
        let cwd = std::env::current_dir()?;
        Ok(Self {
            work,
            database,
            mcp: executable.with_file_name("pimp-mcp"),
            codex: locate("codex", &path, home.as_deref(), &cwd),
            claude: locate("claude", &path, home.as_deref(), &cwd),
        })
    }

    pub(crate) fn command(&self, backend: Backend, cwd: &Path) -> Command {
        let program = match backend {
            Backend::Claude => &self.claude,
            Backend::Codex => &self.codex,
            _ => unreachable!(),
        };
        let mut cmd = Command::new(program);
        cmd.current_dir(cwd).env_clear();
        if let Some(path) = script_path(program, &std::env::var_os("PATH").unwrap_or_default()) {
            cmd.env("PATH", path);
        }
        // In particular, no provider keys, auth tokens, API endpoints or debug flags.
        for name in [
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
        // Drop cannot run when the app itself is killed, for example at logout. The kernel
        // then ends the program. The signal follows this thread, which outlives the process.
        // SAFETY: between fork and exec this makes one prctl call and allocates nothing.
        #[cfg(target_os = "linux")]
        unsafe {
            cmd.pre_exec(|| Ok(set_parent_process_death_signal(Some(Signal::KILL))?));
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
            pending: VecDeque::new(),
            extra_line: 0,
            stderr: vec![],
            cancel,
            deadline: Some(Instant::now() + Duration::from_secs(30)),
            idle: None,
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

    pub fn begin_turn(&mut self, idle: Duration) {
        self.idle = Some(idle);
        self.timeout(idle);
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

    pub fn refused_model(&mut self) -> bool {
        let _ = self.check();
        refused_model(&String::from_utf8_lossy(&self.stderr))
    }

    pub fn write(&mut self, input: &[u8]) -> Result<()> {
        self.write_until(input, false)
    }

    pub fn write_turn_input(&mut self, input: &[u8], echoes_input: bool) -> Result<()> {
        if echoes_input {
            self.extra_line = input.len() as u64;
        }
        self.timeout(Duration::from_secs(30));
        self.write_until(input, true)
    }

    fn write_until(&mut self, mut input: &[u8], reset_on_progress: bool) -> Result<()> {
        while !input.is_empty() {
            self.check()?;
            match self.child.stdin.as_mut().unwrap().write(input) {
                Ok(0) => return Err(Failure::Program),
                Ok(n) => {
                    input = &input[n..];
                    if reset_on_progress {
                        self.timeout(Duration::from_secs(30));
                    }
                }
                Err(e) if e.kind() == io::ErrorKind::WouldBlock => {
                    // Some programs write startup output while reading their input.
                    // Drain the pipe without losing any events needed by the reader.
                    let mut buf = [0; 8192];
                    match self.stdout.read(&mut buf) {
                        Ok(n) if n > 0 => {
                            if self.pending.len() as u64 + n as u64 > LINE_LIMIT + self.extra_line {
                                return Err(Failure::Protocol);
                            }
                            self.pending.extend(&buf[..n]);
                        }
                        Ok(_) => self.pause()?,
                        Err(e) if e.kind() == io::ErrorKind::WouldBlock => self.pause()?,
                        Err(_) => return Err(Failure::Program),
                    }
                }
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
        let limit = LINE_LIMIT + self.extra_line;
        Read::by_ref(&mut self.pending)
            .take(limit + 1)
            .read_until(b'\n', &mut data)
            .map_err(|_| Failure::Program)?;
        loop {
            self.check()?;
            if data.len() as u64 > limit {
                return Err(Failure::Protocol);
            }
            if data.ends_with(b"\n") {
                if let Some(idle) = self.idle {
                    self.timeout(idle);
                }
                return Ok(Some(data));
            }
            let remaining = limit + 1 - data.len() as u64;
            let read = self
                .stdout
                .by_ref()
                .take(remaining)
                .read_until(b'\n', &mut data);
            if data.len() as u64 > limit {
                return Err(Failure::Protocol);
            }
            match read {
                Ok(0) if data.is_empty() => return Ok(None),
                Ok(_) => {
                    if let Some(idle) = self.idle {
                        self.timeout(idle);
                    }
                    return Ok(Some(data));
                }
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

/// The wording with which a program or its provider turns down a model.
pub(crate) fn refused_model(s: &str) -> bool {
    let s = s.to_ascii_lowercase();
    [
        "model is not supported",
        "model_not_found",
        "issue with the selected model",
    ]
    .iter()
    .any(|v| s.contains(v))
        || s.split_once("does not exist or you do not have access")
            .is_some_and(|(subject, _)| mentions_model(subject))
}

pub(crate) fn mentions_model(s: &str) -> bool {
    s.split(|c: char| !c.is_alphanumeric())
        .any(|word| word.eq_ignore_ascii_case("model"))
}

#[cfg(test)]
mod lookup_tests {
    use super::*;
    use std::fs;

    #[test]
    fn turn_deadline_resets_after_each_line_and_times_out_in_silence() {
        let mut command = Command::new("/bin/sh");
        command.args(["-c", "printf 'partial\\nnext\\n'; read line"]);
        let mut process = Process::spawn(&mut command, &NEVER).unwrap();
        let idle = Duration::from_secs(2);
        process.begin_turn(idle);
        for expected in [b"partial\n".as_slice(), b"next\n"] {
            let before = process.deadline.unwrap();
            process.deadline = Some(before - Duration::from_secs(1));
            assert_eq!(process.line().unwrap().unwrap(), expected);
            assert!(process.deadline.unwrap() >= before);
        }
        process.timeout(Duration::ZERO);
        assert_eq!(process.line(), Err(Failure::Timeout));
    }

    #[test]
    fn desktop_location_prefers_path_and_keeps_script_interpreters_reachable() {
        let root = tempfile::tempdir().unwrap();
        let root = root.path();
        let fallback = root.join(".npm-global/bin");
        fs::create_dir_all(&fallback).unwrap();
        let executable = |path: &Path, script| {
            fs::write(path, script).unwrap();
            fs::set_permissions(path, fs::Permissions::from_mode(0o700)).unwrap();
        };
        let program = fallback.join("claude");
        executable(&program, "#!/usr/bin/env node\n");
        executable(
            &fallback.join("node"),
            "#!/bin/sh\nprintf 'fictional node\n'\n",
        );

        let system = root.join("path");
        fs::create_dir(&system).unwrap();
        let path = system.as_os_str();
        fs::write(system.join("claude"), "not executable").unwrap();
        let found = locate("claude", path, Some(root), root);
        assert_eq!(found, program);
        let programs = Programs {
            work: root.into(),
            mcp: root.into(),
            database: root.into(),
            codex: root.into(),
            claude: found,
        };
        let output = programs.command(Backend::Claude, root).output().unwrap();
        assert!(output.status.success());
        assert_eq!(output.stdout, b"fictional node\n");
        executable(&system.join("claude"), "#!/bin/sh\n");
        assert_eq!(
            locate("claude", path, Some(root), root),
            system.join("claude")
        );
    }
}
