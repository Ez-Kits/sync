#![doc = include_str!("../README.md")]

mod databases;
mod error;
mod value;

use std::path::PathBuf;
use std::sync::Arc;

use tauri::async_runtime::spawn_blocking;
use tauri::plugin::{Builder as PluginBuilder, TauriPlugin};
use tauri::{Manager, Runtime, State};

use databases::{Databases, Query, QueryResult};
pub use error::Error;

type Shared<'a> = State<'a, Arc<Databases>>;

/// The plugin, with databases in the app's data folder.
pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new().build()
}

/// Sets the plugin up.
#[derive(Debug, Default)]
pub struct Builder {
    directory: Option<PathBuf>,
}

impl Builder {
    /// A plugin with the default settings, as [`init`].
    pub fn new() -> Builder {
        Builder::default()
    }

    /// The folder the databases are kept in, created when missing. Defaults to the app's data
    /// folder ([`app_data_dir`](tauri::path::PathResolver::app_data_dir)).
    pub fn directory(mut self, directory: impl Into<PathBuf>) -> Builder {
        self.directory = Some(directory.into());
        self
    }

    /// The plugin, for [`tauri::Builder::plugin`].
    pub fn build<R: Runtime>(self) -> TauriPlugin<R> {
        PluginBuilder::new("ezsync")
            .invoke_handler(tauri::generate_handler![open, exec, close, destroy])
            .setup(move |app, _| {
                let directory = match self.directory {
                    Some(directory) => directory,
                    None => app.path().app_data_dir()?,
                };
                app.manage(Arc::new(Databases::new(directory)));
                Ok(())
            })
            .build()
    }
}

/// Runs `task` where it may block, off the threads that serve the app.
async fn blocking<T: Send + 'static>(
    databases: Shared<'_>,
    task: impl FnOnce(&Databases) -> Result<T, Error> + Send + 'static,
) -> Result<T, Error> {
    let databases = databases.inner().clone();
    spawn_blocking(move || task(&databases)).await?
}

#[tauri::command]
async fn open(databases: Shared<'_>, filename: String) -> Result<u32, Error> {
    blocking(databases, move |databases| databases.open(&filename)).await
}

#[tauri::command]
async fn exec(databases: Shared<'_>, session: u32, query: Query) -> Result<QueryResult, Error> {
    blocking(databases, move |databases| databases.exec(session, &query)).await
}

#[tauri::command]
async fn close(databases: Shared<'_>, session: u32) -> Result<(), Error> {
    blocking(databases, move |databases| {
        databases.close(session);
        Ok(())
    })
    .await
}

#[tauri::command]
async fn destroy(databases: Shared<'_>, filename: String) -> Result<(), Error> {
    blocking(databases, move |databases| databases.destroy(&filename)).await
}
