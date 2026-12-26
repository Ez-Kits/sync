use std::sync::Arc;

use tauri::async_runtime::spawn_blocking;
use tauri::State;

use crate::databases::Databases;
use crate::models::{Query, QueryResult};
use crate::Error;

type Shared<'a> = State<'a, Arc<Databases>>;

/// Runs `task` where it may block, off the threads that serve the app.
async fn blocking<T: Send + 'static>(
    databases: Shared<'_>,
    task: impl FnOnce(&Databases) -> Result<T, Error> + Send + 'static,
) -> Result<T, Error> {
    let databases = databases.inner().clone();
    spawn_blocking(move || task(&databases)).await?
}

#[tauri::command]
pub(crate) async fn open(databases: Shared<'_>, filename: String) -> Result<u32, Error> {
    blocking(databases, move |databases| databases.open(&filename)).await
}

#[tauri::command]
pub(crate) async fn exec(
    databases: Shared<'_>,
    session: u32,
    query: Query,
) -> Result<QueryResult, Error> {
    blocking(databases, move |databases| databases.exec(session, &query)).await
}

#[tauri::command]
pub(crate) async fn close(databases: Shared<'_>, session: u32) -> Result<(), Error> {
    blocking(databases, move |databases| {
        databases.close(session);
        Ok(())
    })
    .await
}

#[tauri::command]
pub(crate) async fn destroy(databases: Shared<'_>, filename: String) -> Result<(), Error> {
    blocking(databases, move |databases| databases.destroy(&filename)).await
}
