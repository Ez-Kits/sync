use serde::{Serialize, Serializer};

/// Why a command failed. The page receives the message.
#[derive(Debug, thiserror::Error)]
#[non_exhaustive]
pub enum Error {
    /// SQLite refused a statement or could not open the file.
    #[error(transparent)]
    Sqlite(#[from] rusqlite::Error),
    /// The data folder or a database file could not be created or deleted.
    #[error(transparent)]
    Io(#[from] std::io::Error),
    /// The app's data folder is unknown.
    #[error(transparent)]
    Tauri(#[from] tauri::Error),
    /// The page asked for something other than a plain file name.
    #[error("`{0}` is not a file name: a database must be directly in the app's data folder")]
    InvalidFilename(String),
    /// The session was closed, or another window opened the database since.
    #[error("the database was closed, or another window opened it")]
    Closed,
    /// A parameter that SQLite cannot store.
    #[error("parameter {0} has a type that SQLite cannot store")]
    InvalidParameter(usize),
}

impl Serialize for Error {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.to_string())
    }
}
