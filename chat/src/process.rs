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

#[cfg(any(not(target_os = "linux"), test))]
mod watcher {
    use super::*;
    use std::{
        io::PipeWriter,
        sync::{Mutex, PoisonError},
    };

    // macOS creates pipes before setting close-on-exec on them. Every app
    // spawn takes this lock so no child can inherit the watcher's writer.
    static SPAWN: Mutex<()> = Mutex::new(());

    pub fn with_process_spawn_lock<T>(run: impl FnOnce() -> T) -> T {
        let _lock = SPAWN.lock().unwrap_or_else(PoisonError::into_inner);
        run()
    }

    const SCRIPT: &str = r#"
IFS= read -r pgid || exit 0
case "$pgid" in ''|*[!0123456789]*) exit 0 ;; esac
[ "$pgid" -gt 1 ] && [ "$pgid" -le 2147483647 ] || exit 0
IFS= read -r unused || kill -s KILL -- "-$pgid"
"#;

    pub(super) struct Watcher {
        pub(super) child: Child,
        pub(super) input: Option<PipeWriter>,
    }

    impl Watcher {
        // The caller holds SPAWN across the pipe creation and both spawns.
        pub(super) fn start() -> io::Result<Self> {
            let (read, write) = io::pipe()?;
            let child = Command::new("/bin/sh")
                .args(["-c", SCRIPT])
                .env_clear()
                .process_group(0)
                .stdin(read)
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()?;
            Ok(Self {
                child,
                input: Some(write),
            })
        }

        pub(super) fn arm(&mut self, pgid: u32) -> io::Result<()> {
            self.input
                .as_mut()
                .unwrap()
                .write_all(format!("{pgid}\n").as_bytes())
        }
    }

    impl Drop for Watcher {
        fn drop(&mut self) {
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
    }
}

#[cfg(any(not(target_os = "linux"), test))]
use watcher::Watcher;
#[cfg(any(not(target_os = "linux"), test))]
pub use watcher::with_process_spawn_lock;

pub(crate) struct Process<'a> {
    child: Child,
    #[cfg(any(not(target_os = "linux"), test))]
    watcher: Option<Watcher>,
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

const MAC_SCRIPT_DIRS: [&str; 2] = ["/opt/homebrew/bin", "/usr/local/bin"];

fn node_version(name: &str) -> Option<(u64, u64, u64)> {
    let mut parts = name.strip_prefix('v')?.split('.');
    let major = parts.next()?.parse().ok()?;
    let minor = parts.next()?.parse().ok()?;
    let patch = parts.next()?.parse().ok()?;
    parts.next().is_none().then_some((major, minor, patch))
}

fn newest_node_bin(home: &Path) -> Option<PathBuf> {
    std::fs::read_dir(home.join(".nvm/versions/node"))
        .ok()?
        .filter_map(|entry| {
            let entry = entry.ok()?;
            if !entry.file_type().ok()?.is_dir() {
                return None;
            }
            Some((node_version(entry.file_name().to_str()?)?, entry.path()))
        })
        .max_by_key(|(version, _)| *version)
        .map(|(_, path)| path.join("bin"))
}

fn locate(name: &str, path: &OsStr, home: Option<&Path>, cwd: &Path, macos: bool) -> PathBuf {
    directories(path)
        .map(|directory| cwd.join(directory))
        .chain(
            home.into_iter().flat_map(|home| {
                [".local/bin", ".npm-global/bin", "bin"].map(|dir| home.join(dir))
            }),
        )
        .chain([PathBuf::from("/usr/local/bin")])
        .chain(macos.then(|| PathBuf::from(MAC_SCRIPT_DIRS[0])))
        .chain(
            home.filter(|_| macos)
                .into_iter()
                .flat_map(|home| [".volta/bin", ".bun/bin"].map(|dir| home.join(dir))),
        )
        .chain(
            home.filter(|_| macos)
                .into_iter()
                .filter_map(newest_node_bin),
        )
        .map(|directory| directory.join(name))
        .find(|program| {
            program
                .metadata()
                .is_ok_and(|meta| meta.is_file() && meta.permissions().mode() & 0o111 != 0)
        })
        .unwrap_or_else(|| name.into())
}

fn script_path(program: &Path, path: &OsStr, macos: bool) -> Option<std::ffi::OsString> {
    let parent = program.parent().filter(|dir| dir.is_absolute());
    std::env::join_paths(
        parent
            .into_iter()
            .map(Path::to_path_buf)
            .chain(directories(path))
            .chain(
                MAC_SCRIPT_DIRS
                    .into_iter()
                    .filter(|_| macos)
                    .map(PathBuf::from),
            ),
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
        let macos = cfg!(target_os = "macos");
        Ok(Self {
            work,
            database,
            mcp: executable.with_file_name("pimp-mcp"),
            codex: locate("codex", &path, home.as_deref(), &cwd, macos),
            claude: locate("claude", &path, home.as_deref(), &cwd, macos),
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
        if let Some(path) = script_path(
            program,
            &std::env::var_os("PATH").unwrap_or_default(),
            cfg!(target_os = "macos"),
        ) {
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
        #[cfg(target_os = "macos")]
        for name in ["USER", "TMPDIR"] {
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
        #[cfg(any(not(target_os = "linux"), test))]
        let p = with_process_spawn_lock(|| Self::start(cmd, cancel))?;
        #[cfg(all(target_os = "linux", not(test)))]
        let p = Self::start(cmd, cancel)?;
        fcntl_setfl(p.child.stdin.as_ref().unwrap(), OFlags::NONBLOCK)
            .map_err(|_| Failure::Program)?;
        fcntl_setfl(p.stdout.get_ref(), OFlags::NONBLOCK).map_err(|_| Failure::Program)?;
        fcntl_setfl(p.child.stderr.as_ref().unwrap(), OFlags::NONBLOCK)
            .map_err(|_| Failure::Program)?;
        Ok(p)
    }

    fn start(cmd: &mut Command, cancel: &'a AtomicBool) -> Result<Self> {
        #[cfg(any(not(target_os = "linux"), test))]
        let watcher = Watcher::start().map_err(|_| Failure::Program)?;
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
            #[cfg(any(not(target_os = "linux"), test))]
            watcher: Some(watcher),
            stdout,
            pending: VecDeque::new(),
            extra_line: 0,
            stderr: vec![],
            cancel,
            deadline: Some(Instant::now() + Duration::from_secs(30)),
            idle: None,
        };
        #[cfg(any(not(target_os = "linux"), test))]
        let p = {
            let mut p = p;
            p.watcher
                .as_mut()
                .unwrap()
                .arm(p.child.id())
                .map_err(|_| Failure::Program)?;
            p
        };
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
        // Reap the watcher while the assistant still reserves the group ID.
        #[cfg(any(not(target_os = "linux"), test))]
        drop(self.watcher.take());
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
mod tests {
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
        let found = locate("claude", path, Some(root), root, false);
        assert_eq!(found, program);
        let programs = Programs {
            work: root.into(),
            mcp: root.into(),
            database: root.into(),
            codex: root.into(),
            claude: found,
        };
        let output =
            with_process_spawn_lock(|| programs.command(Backend::Claude, root).output()).unwrap();
        assert!(output.status.success());
        assert_eq!(output.stdout, b"fictional node\n");
        executable(&system.join("claude"), "#!/bin/sh\n");
        assert_eq!(
            locate("claude", path, Some(root), root, false),
            system.join("claude")
        );
    }

    #[test]
    fn dock_lookup_follows_path_and_existing_fallbacks_then_node_managers() {
        let home = tempfile::tempdir().unwrap();
        let home = home.path();
        let path = OsStr::new("path");
        let name = "pimp-fictional-assistant";
        let bins = [
            "path",
            ".local/bin",
            ".volta/bin",
            ".bun/bin",
            ".nvm/versions/node/v22.10.12/bin",
            ".nvm/versions/node/v22.10.9/bin",
            ".nvm/versions/node/v22.9.99/bin",
            ".nvm/versions/node/v9.99.99/bin",
            ".nvm/versions/node/v99.invalid/bin",
        ];
        for bin in bins {
            let dir = home.join(bin);
            fs::create_dir_all(&dir).unwrap();
            let program = dir.join(name);
            fs::write(&program, "").unwrap();
            fs::set_permissions(program, fs::Permissions::from_mode(0o700)).unwrap();
        }
        for bin in &bins[..4] {
            let expected = home.join(bin).join(name);
            assert_eq!(locate(name, path, Some(home), home, true), expected);
            fs::remove_file(expected).unwrap();
        }
        assert_eq!(
            locate(name, path, Some(home), home, true),
            home.join(bins[4]).join(name)
        );
        assert_eq!(locate(name, path, Some(home), home, false), Path::new(name));

        let program = home.join(bins[4]).join(name);
        let search = script_path(&program, OsStr::new("/bin"), true).unwrap();
        assert_eq!(
            std::env::split_paths(&search).collect::<Vec<_>>(),
            [
                program.parent().unwrap(),
                Path::new("/bin"),
                Path::new("/opt/homebrew/bin"),
                Path::new("/usr/local/bin"),
            ]
        );
    }

    fn shell(script: &str) -> Process<'static> {
        Process::spawn(Command::new("/bin/sh").args(["-c", script]), &NEVER).unwrap()
    }

    fn ended(pid: u32) -> bool {
        let output = with_process_spawn_lock(|| {
            Command::new("/bin/ps")
                .args(["-o", "stat=", "-p", &pid.to_string()])
                .output()
        })
        .unwrap();
        assert!(output.stderr.is_empty(), "{:?}", output.stderr);
        let state = String::from_utf8(output.stdout).unwrap();
        state.trim().is_empty() || state.trim_start().starts_with('Z')
    }

    #[test]
    fn closing_the_watcher_pipe_kills_the_group_including_a_grandchild() {
        let mut process = shell("sleep 60 & printf '%s\\n' \"$!\"; wait");
        let grandchild: u32 = String::from_utf8(process.line().unwrap().unwrap())
            .unwrap()
            .trim()
            .parse()
            .unwrap();
        assert!(!ended(grandchild));
        process.watcher.as_mut().unwrap().input.take();
        for _ in 0..100 {
            if process.exited().unwrap().is_some() && ended(grandchild) {
                return;
            }
            thread::sleep(Duration::from_millis(10));
        }
        panic!("the process group survived watcher EOF");
    }

    #[test]
    fn normal_exit_reaps_the_watcher_and_leaves_other_groups_alive() {
        let unrelated = shell("read unused");
        let mut process = shell("exit 0");
        let watcher = Pid::from_raw(process.watcher.as_ref().unwrap().child.id() as i32).unwrap();
        assert!(process.finish().unwrap());
        drop(process);
        assert!(matches!(
            waitid(
                WaitId::Pid(watcher),
                WaitIdOptions::EXITED | WaitIdOptions::NOHANG
            ),
            Err(rustix::io::Errno::CHILD)
        ));
        assert_eq!(unrelated.exited().unwrap(), None);
    }

    #[test]
    fn watcher_ignores_empty_incomplete_and_malformed_ids() {
        let unrelated = shell("read unused");
        let pid = unrelated.child.id();
        for input in [
            String::new(),
            pid.to_string(),
            format!("{pid}x\n"),
            format!(" {pid}\n"),
            format!("{}\n", u64::from(pid) + (1 << 32)),
        ] {
            let mut watcher = with_process_spawn_lock(Watcher::start).unwrap();
            let mut writer = watcher.input.take().unwrap();
            writer.write_all(input.as_bytes()).unwrap();
            drop(writer);
            assert!(watcher.child.wait().unwrap().success());
            assert_eq!(unrelated.exited().unwrap(), None);
        }
    }
}
