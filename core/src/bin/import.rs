use chrono::Utc;
use pimp_core::Store;
fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    let [file, database] = args.as_slice() else {
        return Err("Usage: import <file.json> <database>".into());
    };
    Store::open(database)?.import(file, Utc::now())?;
    Ok(())
}
