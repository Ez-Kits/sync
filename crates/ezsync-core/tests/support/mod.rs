//! A host for engine tests: a single-threaded executor on virtual time, and an in-memory SQLite
//! database with one app table kept as rows in memory.

#![allow(dead_code)]

use std::cell::{Cell, RefCell};
use std::collections::{BTreeMap, VecDeque};
use std::future::Future;
use std::pin::Pin;
use std::rc::Rc;
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll, Wake, Waker};

use ezsync_core::engine::{Database, Host, LocalFuture, Transaction, TxBody};
use ezsync_core::host::{Executor, HostError, HostFuture, Param, Row};
use ezsync_core::{Event, Op, Value};

struct TaskWaker {
    id: usize,
    ready: Arc<Mutex<VecDeque<usize>>>,
}

impl Wake for TaskWaker {
    fn wake(self: Arc<Self>) {
        self.ready.lock().unwrap().push_back(self.id);
    }
}

#[derive(Default)]
struct Timer {
    fired: bool,
    waker: Option<Waker>,
}

/// Tasks and timers on virtual time: time only moves when nothing else can run.
#[derive(Default)]
pub struct Runtime {
    now: Cell<f64>,
    ids: Cell<u64>,
    tasks: RefCell<Vec<Option<LocalFuture<'static, ()>>>>,
    ready: Arc<Mutex<VecDeque<usize>>>,
    timers: RefCell<Vec<(f64, Rc<RefCell<Timer>>)>>,
}

struct Sleep(Rc<RefCell<Timer>>);

/// Pending once, then ready: lets other tasks run.
#[derive(Default)]
pub struct YieldNow(bool);

impl Future for YieldNow {
    type Output = ();
    fn poll(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<()> {
        if self.0 {
            return Poll::Ready(());
        }
        self.0 = true;
        cx.waker().wake_by_ref();
        Poll::Pending
    }
}

impl Future for Sleep {
    type Output = ();
    fn poll(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<()> {
        let mut timer = self.0.borrow_mut();
        if timer.fired {
            return Poll::Ready(());
        }
        timer.waker = Some(cx.waker().clone());
        Poll::Pending
    }
}

impl Runtime {
    pub fn new() -> Rc<Runtime> {
        let runtime = Runtime::default();
        runtime.now.set(1_000_000.0);
        Rc::new(runtime)
    }

    pub fn now(&self) -> f64 {
        self.now.get()
    }

    fn poll_ready(&self) -> bool {
        let mut ran = false;
        loop {
            let next = self.ready.lock().unwrap().pop_front();
            let Some(id) = next else { return ran };
            let task = self.tasks.borrow_mut()[id].take();
            let Some(mut task) = task else { continue };
            ran = true;
            let waker = Waker::from(Arc::new(TaskWaker {
                id,
                ready: self.ready.clone(),
            }));
            if task
                .as_mut()
                .poll(&mut Context::from_waker(&waker))
                .is_pending()
            {
                self.tasks.borrow_mut()[id] = Some(task);
            }
        }
    }

    /// Poll the tasks ready now once, without moving time.
    pub fn step(&self) {
        let ready: Vec<usize> = self.ready.lock().unwrap().drain(..).collect();
        for id in ready {
            let task = self.tasks.borrow_mut()[id].take();
            let Some(mut task) = task else { continue };
            let waker = Waker::from(Arc::new(TaskWaker {
                id,
                ready: self.ready.clone(),
            }));
            if task
                .as_mut()
                .poll(&mut Context::from_waker(&waker))
                .is_pending()
            {
                self.tasks.borrow_mut()[id] = Some(task);
            }
        }
    }

    /// Run until nothing is ready and no timer is due within `budget_ms` of now.
    pub fn idle(&self, budget_ms: f64) {
        let until = self.now.get() + budget_ms;
        loop {
            self.poll_ready();
            let next = {
                let mut timers = self.timers.borrow_mut();
                let due = timers
                    .iter()
                    .enumerate()
                    .filter(|(_, (deadline, _))| *deadline <= until)
                    .min_by(|a, b| a.1 .0.total_cmp(&b.1 .0))
                    .map(|(index, _)| index);
                due.map(|index| timers.remove(index))
            };
            let Some((deadline, timer)) = next else {
                return;
            };
            self.now.set(self.now.get().max(deadline));
            let mut timer = timer.borrow_mut();
            timer.fired = true;
            if let Some(waker) = timer.waker.take() {
                waker.wake();
            }
        }
    }

    /// Run `future` with everything else until it resolves.
    pub fn block_on<T: 'static>(self: &Rc<Self>, future: impl Future<Output = T> + 'static) -> T {
        let out = Rc::new(RefCell::new(None));
        let slot = out.clone();
        self.spawn(Box::pin(async move {
            let value = future.await;
            slot.replace(Some(value));
        }));
        self.idle(0.0);
        let value = out.borrow_mut().take();
        value.expect("the future did not resolve")
    }
}

impl Host for Runtime {
    fn spawn(&self, task: LocalFuture<'static, ()>) {
        let mut tasks = self.tasks.borrow_mut();
        tasks.push(Some(task));
        self.ready.lock().unwrap().push_back(tasks.len() - 1);
    }

    fn sleep(&self, ms: u32) -> LocalFuture<'static, ()> {
        let timer = Rc::new(RefCell::new(Timer::default()));
        self.timers
            .borrow_mut()
            .push((self.now.get() + f64::from(ms), timer.clone()));
        Box::pin(Sleep(timer))
    }

    fn now(&self) -> f64 {
        self.now.get()
    }

    fn random_id(&self) -> String {
        self.ids.set(self.ids.get() + 1);
        format!("generated-{}", self.ids.get())
    }
}

/// SQLite in memory for the `ez_sync_*` tables; the app's rows (one table) in memory, by
/// `String(id)`. A failed transaction rolls both back.
pub struct Db {
    pub conn: rusqlite::Connection,
    pub rows: RefCell<BTreeMap<String, Value>>,
    /// Make the next transactions fail, for error paths.
    pub fail_transactions: Cell<u32>,
    /// Host calls (queries, row reads and writes, transactions) made so far.
    pub calls: Cell<u64>,
    /// The host call that fails, counted from 0, for fault sweeps.
    pub fail_at: Cell<Option<u64>>,
    /// Queries yield once before answering, so other tasks run in between.
    pub yielding: Cell<bool>,
}

fn sqlite_value(value: rusqlite::types::ValueRef<'_>) -> Value {
    match value {
        rusqlite::types::ValueRef::Integer(number) => Value::Number(number as f64),
        rusqlite::types::ValueRef::Real(number) => Value::Number(number),
        rusqlite::types::ValueRef::Text(text) => {
            Value::String(String::from_utf8_lossy(text).into_owned())
        }
        _ => Value::Null,
    }
}

impl Db {
    pub fn new() -> Rc<Db> {
        Rc::new(Db {
            conn: rusqlite::Connection::open_in_memory().unwrap(),
            rows: RefCell::default(),
            fail_transactions: Cell::new(0),
            calls: Cell::new(0),
            fail_at: Cell::new(None),
            yielding: Cell::new(false),
        })
    }

    /// Count a host call; fails the one `fail_at` names.
    pub fn call(&self) -> Result<(), HostError> {
        let call = self.calls.get();
        self.calls.set(call + 1);
        if self.fail_at.get() == Some(call) {
            return Err(HostError(format!("injected failure at call {call}")));
        }
        Ok(())
    }

    fn run(&self, sql: &str, params: &[Param]) -> Result<Vec<Row>, HostError> {
        self.call()?;
        let fail = |error: rusqlite::Error| HostError(error.to_string());
        let mut statement = self.conn.prepare(sql).map_err(fail)?;
        let columns = statement.column_count();
        let params: Vec<rusqlite::types::Value> = params
            .iter()
            .map(|param| match param {
                Param::Null => rusqlite::types::Value::Null,
                Param::Int(number) => rusqlite::types::Value::Integer(*number),
                Param::Text(text) => rusqlite::types::Value::Text(text.clone()),
            })
            .collect();
        let mut rows = statement
            .query(rusqlite::params_from_iter(params))
            .map_err(fail)?;
        let mut out = Vec::new();
        while let Some(row) = rows.next().map_err(fail)? {
            out.push(
                (0..columns)
                    .map(|index| sqlite_value(row.get_ref_unwrap(index)))
                    .collect(),
            );
        }
        Ok(out)
    }

    pub fn key_string(key: &Value) -> String {
        match key {
            Value::String(text) => text.clone(),
            other => other.to_json(),
        }
    }
}

impl Executor for Db {
    fn query<'a>(&'a self, sql: &'a str, params: &'a [Param]) -> HostFuture<'a, Vec<Row>> {
        Box::pin(async move {
            if self.yielding.get() {
                YieldNow::default().await;
            }
            self.run(sql, params)
        })
    }
}

struct Tx(Rc<Db>);

impl Transaction for Tx {
    fn sql(&self) -> &dyn Executor {
        &*self.0
    }

    fn apply<'a>(&'a self, event: &'a Event) -> HostFuture<'a, ()> {
        Box::pin(async move {
            self.0.call()?;
            let mut rows = self.0.rows.borrow_mut();
            match &event.op {
                Op::Delete(id) => {
                    rows.remove(&Db::key_string(id));
                }
                Op::Create(data) | Op::Update(data) => {
                    let id = Db::key_string(data.get("id").unwrap_or(&Value::Null));
                    let row = match (rows.get(&id), data) {
                        (Some(Value::Object(current)), Value::Object(fields)) => {
                            Value::Object(current.spread(fields))
                        }
                        _ => data.clone(),
                    };
                    rows.insert(id, row);
                }
            }
            Ok(())
        })
    }

    fn get<'a>(&'a self, _collection: &'a str, key: &'a Value) -> HostFuture<'a, Option<Value>> {
        Box::pin(async move {
            self.0.call()?;
            Ok(self.0.rows.borrow().get(&Db::key_string(key)).cloned())
        })
    }
}

/// The database handle the engine gets.
pub struct DbHandle(pub Rc<Db>);

impl Database for DbHandle {
    fn sql(&self) -> &dyn Executor {
        &*self.0
    }

    fn transaction<'a>(&'a self, mut body: TxBody<'a>) -> HostFuture<'a, ()> {
        Box::pin(async move {
            self.0.call()?;
            if self.0.fail_transactions.get() > 0 {
                self.0
                    .fail_transactions
                    .set(self.0.fail_transactions.get() - 1);
                return Err("transaction failed".into());
            }
            let snapshot = self.0.rows.borrow().clone();
            self.0.conn.execute_batch("BEGIN").unwrap();
            let result = body(Rc::new(Tx(self.0.clone()))).await;
            if result.is_ok() {
                self.0.conn.execute_batch("COMMIT").unwrap();
            } else {
                self.0.conn.execute_batch("ROLLBACK").unwrap();
                self.0.rows.replace(snapshot);
            }
            result
        })
    }
}
