#![doc = include_str!("../README.md")]

mod commands;
mod databases;
mod error;
mod models;
mod value;

use std::path::PathBuf;
use std::sync::Arc;

use tauri::plugin::{Builder as PluginBuilder, TauriPlugin};
use tauri::{Manager, Runtime};

use databases::Databases;
pub use error::Error;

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
            .invoke_handler(tauri::generate_handler![
                commands::open,
                commands::exec,
                commands::close,
                commands::destroy
            ])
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
