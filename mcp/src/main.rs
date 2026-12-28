mod server;

use std::{ffi::OsString, path::PathBuf, process};

use chrono_tz::Tz;
use rmcp::{
    ServiceExt,
    service::{QuitReason, ServerInitializeError},
    transport::io::stdio_pipes,
};
use server::PimpServer;

enum CliAction {
    Run(PathBuf, Option<String>),
    Help,
}

fn parse_args<I>(args: I) -> Result<CliAction, String>
where
    I: IntoIterator<Item = OsString>,
{
    let mut args = args.into_iter();
    let _program = args.next();
    let mut db_path: Option<PathBuf> = None;

    let mut chat_turn = None;

    while let Some(arg) = args.next() {
        if arg == "--help" || arg == "-h" {
            return Ok(CliAction::Help);
        } else if arg == "--chat-turn" {
            let value = args
                .next()
                .and_then(|arg| arg.into_string().ok())
                .filter(|arg| arg.len() == 32 && arg.bytes().all(|byte| byte.is_ascii_hexdigit()))
                .ok_or_else(|| "invalid chat turn identifier".to_owned())?;
            chat_turn = Some(value);
        } else if arg == "--db" {
            let value = args
                .next()
                .ok_or_else(|| "missing path after --db".to_owned())?;
            if value.is_empty() {
                return Err("database path cannot be empty".to_owned());
            }
            db_path = Some(PathBuf::from(value));
        } else if let Some(rest) = arg.to_str().and_then(|s| s.strip_prefix("--db=")) {
            if rest.is_empty() {
                return Err("database path cannot be empty".to_owned());
            }
            db_path = Some(PathBuf::from(rest));
        } else {
            return Err(format!("unknown argument: {}", arg.to_string_lossy()));
        }
    }

    match db_path {
        Some(path) => Ok(CliAction::Run(path, chat_turn)),
        None => default_db_path().map(|path| CliAction::Run(path, chat_turn)),
    }
}

fn default_db_path() -> Result<PathBuf, String> {
    let data_dir =
        dirs::data_dir().ok_or_else(|| "cannot determine the app data directory".to_owned())?;
    Ok(data_dir.join("dev.amos.pimp").join("pimp.db"))
}

pub(crate) fn local_zone() -> Tz {
    iana_time_zone::get_timezone()
        .ok()
        .and_then(|name| name.parse().ok())
        .unwrap_or(Tz::UTC)
}

#[tokio::main]
async fn main() {
    let (db_path, chat_turn) = match parse_args(std::env::args_os()) {
        Ok(CliAction::Run(path, chat_turn)) => (path, chat_turn),
        Ok(CliAction::Help) => {
            eprintln!("Usage: pimp-mcp [--db <path>] [--chat-turn <id>]");
            return;
        }
        Err(err) => {
            eprintln!("pimp-mcp: {err}");
            process::exit(2);
        }
    };

    let server = PimpServer::new(db_path, chat_turn);
    match server.serve(stdio_pipes()).await {
        Ok(running) => match running.waiting().await {
            Ok(QuitReason::Closed | QuitReason::Cancelled) => {}
            Ok(reason) => {
                eprintln!("pimp-mcp: stopped unexpectedly: {reason:?}");
                process::exit(1);
            }
            Err(err) => {
                eprintln!("pimp-mcp: task error: {err}");
                process::exit(1);
            }
        },
        Err(ServerInitializeError::ConnectionClosed(_)) => {}
        Err(err) => {
            eprintln!("pimp-mcp: initialization error: {err}");
            process::exit(1);
        }
    }
}
