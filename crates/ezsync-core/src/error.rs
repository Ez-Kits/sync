use std::fmt;

#[derive(Debug, Clone, PartialEq)]
pub enum Error {
    /// The database failed a statement or a transaction.
    Storage(String),
    /// The server could not be reached or answered something unreadable. Retriable.
    Transport(String),
    /// The server refused an event for good (security rules, validation). The event stays
    /// in the outbox; the full engine parks it (ADR-10), the proof of concept stops here.
    Rejected {
        event_id: String,
        code: String,
    },
    /// The token expired. Retriable with a fresh token.
    Unauthenticated,
    UnknownCollection(String),
    /// The app passed something the engine cannot use, such as a row without its key.
    Invalid(String),
}

pub type Result<T, E = Error> = std::result::Result<T, E>;

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Error::Storage(m) => write!(f, "storage error: {m}"),
            Error::Transport(m) => write!(f, "transport error: {m}"),
            Error::Rejected { event_id, code } => write!(f, "event {event_id} rejected: {code}"),
            Error::Unauthenticated => write!(f, "unauthenticated"),
            Error::UnknownCollection(c) => write!(f, "unknown collection: {c}"),
            Error::Invalid(m) => write!(f, "invalid input: {m}"),
        }
    }
}

impl std::error::Error for Error {}
