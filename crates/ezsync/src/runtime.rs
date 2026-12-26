//! Timers, tasks, the clock and ids, on tokio's current thread.

use std::rc::Rc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use ezsync_core::engine::{Host, LocalFuture};

use crate::sqlite::Sqlite;

/// Runs the engine's tasks with `tokio::task::spawn_local`, so a client lives inside a
/// `tokio::task::LocalSet` (or a local runtime).
pub(crate) struct TokioHost(pub(crate) Rc<Sqlite>);

impl Host for TokioHost {
    fn spawn(&self, task: LocalFuture<'static, ()>) {
        tokio::task::spawn_local(task);
    }

    fn sleep(&self, ms: u32) -> LocalFuture<'static, ()> {
        Box::pin(tokio::time::sleep(Duration::from_millis(ms.into())))
    }

    fn now(&self) -> f64 {
        now()
    }

    fn random_id(&self) -> String {
        random_id(&self.0)
    }
}

/// Milliseconds since the epoch.
pub(crate) fn now() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0.0, |elapsed| elapsed.as_secs_f64() * 1000.0)
        .floor()
}

/// A version 4 UUID from SQLite's random source.
pub(crate) fn random_id(db: &Sqlite) -> String {
    let hex = db
        .run("SELECT lower(hex(randomblob(16)))", &[])
        .ok()
        .and_then(|rows| rows.first()?.first()?.as_str().map(String::from))
        .unwrap_or_else(|| format!("{:032x}", now() as u128));
    let variant = ["8", "9", "a", "b"][usize::from_str_radix(&hex[16..17], 16).unwrap_or(0) % 4];
    format!(
        "{}-{}-4{}-{}{}-{}",
        &hex[0..8],
        &hex[8..12],
        &hex[13..16],
        variant,
        &hex[17..20],
        &hex[20..32]
    )
}
