//! Timers, tasks, the clock and ids, on tokio's current thread.

use std::rc::Rc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use ezsync_core::engine::{Host, LocalFuture};
use ezsync_core::host::HostError;

use crate::database::host_error;
use crate::sqlite::Sqlite;

/// Runs the engine's tasks with `tokio::task::spawn_local`, so a client lives inside a
/// `tokio::task::LocalSet` (or a local runtime).
pub(crate) struct TokioHost(pub(crate) Rc<Ids>);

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
        self.0.next()
    }
}

/// Milliseconds since the epoch.
pub(crate) fn now() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0.0, |elapsed| elapsed.as_secs_f64() * 1000.0)
        .floor()
}

/// Makes ids from SQLite's random source, in an empty database of its own: the app's may only
/// be reachable by waiting.
pub(crate) struct Ids(Sqlite);

impl Ids {
    pub(crate) fn new() -> Result<Ids, HostError> {
        let connection = rusqlite::Connection::open_in_memory().map_err(host_error)?;
        Ok(Ids(Sqlite::new(connection)))
    }

    /// A version 4 UUID.
    pub(crate) fn next(&self) -> String {
        let hex = self.0.random_hex();
        let hex = hex.unwrap_or_else(|_| format!("{:032x}", now() as u128));
        let variant =
            ["8", "9", "a", "b"][usize::from_str_radix(&hex[16..17], 16).unwrap_or(0) % 4];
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
}
