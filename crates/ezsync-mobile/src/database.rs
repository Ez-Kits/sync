//! The app's own database, through a library of its language.
//!
//! A transaction there is a closure that has to run from start to end, often on a thread of the
//! library's. So the engine does not call into it: the closure asks for one statement after the
//! other until the engine says commit.

use std::pin::pin;
use std::rc::Rc;
use std::sync::{Arc, Mutex, PoisonError};

use ezsync::core::host::{HostError, HostFuture};
use tokio::sync::{mpsc, oneshot};

use crate::types::SyncError;

/// A value in SQLite.
#[derive(Clone, Debug, PartialEq, uniffi::Enum)]
pub enum SqlValue {
    /// `NULL`.
    Null,
    /// A whole number.
    Integer {
        /// The number.
        value: i64,
    },
    /// Any other number.
    Real {
        /// The number.
        value: f64,
    },
    /// Text.
    Text {
        /// The text.
        value: String,
    },
}

impl From<&ezsync::SqlValue> for SqlValue {
    fn from(value: &ezsync::SqlValue) -> SqlValue {
        match value.clone() {
            ezsync::SqlValue::Null => SqlValue::Null,
            ezsync::SqlValue::Integer(value) => SqlValue::Integer { value },
            ezsync::SqlValue::Real(value) => SqlValue::Real { value },
            ezsync::SqlValue::Text(value) => SqlValue::Text { value },
        }
    }
}

impl From<SqlValue> for ezsync::SqlValue {
    fn from(value: SqlValue) -> ezsync::SqlValue {
        match value {
            SqlValue::Null => ezsync::SqlValue::Null,
            SqlValue::Integer { value } => ezsync::SqlValue::Integer(value),
            SqlValue::Real { value } => ezsync::SqlValue::Real(value),
            SqlValue::Text { value } => ezsync::SqlValue::Text(value),
        }
    }
}

/// A statement to run.
#[derive(Clone, Debug, PartialEq, uniffi::Record)]
pub struct SqlStep {
    /// The statement, with placeholders `?1`, `?2`…
    pub sql: String,
    /// Their values.
    pub arguments: Vec<SqlValue>,
    /// Whether to answer with rows.
    pub returns_rows: bool,
}

type Rows = Vec<Vec<SqlValue>>;
type Answer = oneshot::Sender<Result<Rows, HostError>>;

enum Step {
    Run(SqlStep, Answer),
    Commit,
}

#[derive(Default)]
struct Progress {
    /// Where the answer to the current step goes.
    answer: Option<Answer>,
    committed: bool,
}

/// The statements of one transaction, one after the other. Ask for the next one, run it, and
/// answer it, until there is none.
#[derive(uniffi::Object)]
pub struct DatabaseSteps {
    steps: tokio::sync::Mutex<mpsc::UnboundedReceiver<Step>>,
    progress: Mutex<Progress>,
}

impl DatabaseSteps {
    fn progress(&self) -> std::sync::MutexGuard<'_, Progress> {
        self.progress.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn take(&self, step: Option<Step>) -> Result<Option<SqlStep>, SyncError> {
        let mut progress = self.progress();
        match step {
            Some(Step::Run(step, answer)) => {
                progress.answer = Some(answer);
                Ok(Some(step))
            }
            Some(Step::Commit) => {
                progress.committed = true;
                Ok(None)
            }
            None => Err(SyncError::new("ez_sync: the transaction was rolled back")),
        }
    }

    fn answer_with(&self, result: Result<Rows, HostError>) {
        if let Some(answer) = self.progress().answer.take() {
            let _ = answer.send(result);
        }
    }
}

#[uniffi::export]
impl DatabaseSteps {
    /// The next statement. None: commit. An error: roll back.
    pub async fn next(&self) -> Result<Option<SqlStep>, SyncError> {
        let step = self.steps.lock().await.recv().await;
        self.take(step)
    }

    /// [`DatabaseSteps::next`] for a closure that cannot suspend: blocks its thread.
    pub fn wait_next(&self) -> Result<Option<SqlStep>, SyncError> {
        let step = self.steps.blocking_lock().blocking_recv();
        self.take(step)
    }

    /// The statement ran, with these rows if it returns some.
    pub fn answer(&self, rows: Vec<Vec<SqlValue>>) {
        self.answer_with(Ok(rows));
    }

    /// The statement failed.
    pub fn fail(&self, reason: String) {
        self.answer_with(Err(HostError(reason)));
    }
}

/// The app's database. The engine asks for one transaction at a time.
#[uniffi::export(with_foreign)]
#[async_trait::async_trait]
pub trait DatabaseAdapter: Send + Sync {
    /// Run the steps in one transaction and commit it, or fail after rolling it back.
    async fn transaction(&self, steps: Arc<DatabaseSteps>) -> Result<(), SyncError>;
}

struct StepTransaction(mpsc::UnboundedSender<Step>);

impl StepTransaction {
    async fn run(
        &self,
        sql: &str,
        arguments: &[ezsync::SqlValue],
        returns_rows: bool,
    ) -> Result<Vec<Vec<ezsync::SqlValue>>, HostError> {
        let (answer, rows) = oneshot::channel();
        let step = SqlStep {
            sql: sql.into(),
            arguments: arguments.iter().map(SqlValue::from).collect(),
            returns_rows,
        };
        let ended = || HostError("ez_sync: the database ended the transaction early".into());
        self.0.send(Step::Run(step, answer)).map_err(|_| ended())?;
        let rows = rows.await.map_err(|_| ended())??;
        let row = |row: Vec<SqlValue>| row.into_iter().map(Into::into).collect();
        Ok(rows.into_iter().map(row).collect())
    }
}

impl ezsync::DatabaseTransaction for StepTransaction {
    fn execute<'a>(
        &'a self,
        sql: &'a str,
        arguments: &'a [ezsync::SqlValue],
    ) -> HostFuture<'a, ()> {
        Box::pin(async move { self.run(sql, arguments, false).await.map(drop) })
    }

    fn query<'a>(
        &'a self,
        sql: &'a str,
        arguments: &'a [ezsync::SqlValue],
    ) -> HostFuture<'a, Vec<Vec<ezsync::SqlValue>>> {
        Box::pin(self.run(sql, arguments, true))
    }
}

/// [`DatabaseAdapter`] as the client takes it.
pub(crate) struct AppDatabase(pub(crate) Arc<dyn DatabaseAdapter>);

impl ezsync::DatabaseAdapter for AppDatabase {
    fn transaction<'a>(&'a self, mut body: ezsync::TransactionBody<'a>) -> HostFuture<'a, ()> {
        Box::pin(async move {
            let (sender, receiver) = mpsc::unbounded_channel();
            let steps = Arc::new(DatabaseSteps {
                steps: tokio::sync::Mutex::new(receiver),
                progress: Mutex::default(),
            });
            let transaction = self.0.transaction(steps.clone());
            let mut transaction = pin!(transaction);
            // Dropping `sender`, by failing here or by being dropped, rolls back.
            let work = async {
                body(Rc::new(StepTransaction(sender.clone()))).await?;
                let _ = sender.send(Step::Commit);
                drop(sender);
                Ok::<_, HostError>(())
            };
            let early = tokio::select! {
                biased;
                worked = work => match worked {
                    Ok(()) => None,
                    // Its own error says more than the rollback's.
                    Err(error) => {
                        let _ = transaction.as_mut().await;
                        return Err(error);
                    }
                },
                ended = &mut transaction => Some(ended),
            };
            let ended = match early {
                Some(ended) => ended,
                None => transaction.await,
            };
            ended.map_err(|error| HostError(error.to_string()))?;
            let committed = steps.progress().committed;
            match committed {
                true => Ok(()),
                false => Err("ez_sync: the database adapter ended the transaction before every statement ran".into()),
            }
        })
    }
}
