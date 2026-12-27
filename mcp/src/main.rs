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
    Run(PathBuf),
    Help,
}

fn parse_args<I>(args: I) -> Result<CliAction, String>
where
    I: IntoIterator<Item = OsString>,
{
    let mut args = args.into_iter();
    let _program = args.next();
    let mut db_path: Option<PathBuf> = None;

    while let Some(arg) = args.next() {
        if arg == "--help" || arg == "-h" {
            return Ok(CliAction::Help);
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
        Some(path) => Ok(CliAction::Run(path)),
        None => default_db_path().map(CliAction::Run),
    }
}

fn default_db_path() -> Result<PathBuf, String> {
    let data_dir = std::env::var_os("XDG_DATA_HOME")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .or_else(|| {
            std::env::var_os("HOME")
                .filter(|v| !v.is_empty())
                .map(|home| PathBuf::from(home).join(".local/share"))
        })
        .ok_or_else(|| {
            "cannot determine data directory: neither XDG_DATA_HOME nor HOME is set".to_owned()
        })?;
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
    let db_path = match parse_args(std::env::args_os()) {
        Ok(CliAction::Run(path)) => path,
        Ok(CliAction::Help) => {
            eprintln!("Usage: pimp-mcp [--db <path>]");
            return;
        }
        Err(err) => {
            eprintln!("pimp-mcp: {err}");
            process::exit(2);
        }
    };

    let server = PimpServer::new(db_path);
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
