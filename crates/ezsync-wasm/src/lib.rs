//! The core compiled to WebAssembly. The JavaScript side passes one host object that runs SQL
//! on the app's `DBStorage`, talks to the server, and supplies the clock and ids. Types the app
//! sees are written by hand in the TypeScript wrapper, not generated here.

use std::rc::Rc;

use ezsync_core::protocol::{PullReply, PullRequest, PushReply, PushRequest};
use ezsync_core::{
    CollectionConfig, Dialect, Engine, Error, Executor, Host, Mutation, QueryResult, Result,
    Transaction, Transport,
};
use js_sys::Promise;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use wasm_bindgen::prelude::*;
use wasm_bindgen_futures::{future_to_promise, JsFuture};

#[wasm_bindgen]
extern "C" {
    /// See `EngineHost` in the TypeScript wrapper.
    pub type JsHost;
    #[wasm_bindgen(method, getter)]
    fn dialect(this: &JsHost) -> String;
    #[wasm_bindgen(method, catch)]
    fn begin(this: &JsHost) -> std::result::Result<Promise, JsValue>;
    #[wasm_bindgen(method, catch)]
    fn push(this: &JsHost, request: JsValue) -> std::result::Result<Promise, JsValue>;
    #[wasm_bindgen(method, catch)]
    fn pull(this: &JsHost, request: JsValue) -> std::result::Result<Promise, JsValue>;
    #[wasm_bindgen(method)]
    fn now(this: &JsHost) -> f64;
    #[wasm_bindgen(method, js_name = randomId)]
    fn random_id(this: &JsHost) -> String;

    pub type JsTx;
    #[wasm_bindgen(method, catch)]
    fn exec(this: &JsTx, sql: &str, params: JsValue) -> std::result::Result<Promise, JsValue>;
    #[wasm_bindgen(method, catch)]
    fn commit(this: &JsTx) -> std::result::Result<Promise, JsValue>;
    #[wasm_bindgen(method, catch)]
    fn rollback(this: &JsTx) -> std::result::Result<Promise, JsValue>;
}

fn js_error(e: JsValue) -> String {
    e.as_string()
        .or_else(|| {
            js_sys::Reflect::get(&e, &"message".into())
                .ok()
                .and_then(|m| m.as_string())
        })
        .unwrap_or_else(|| "unknown JavaScript error".into())
}

async fn await_js(
    p: std::result::Result<Promise, JsValue>,
    wrap: fn(String) -> Error,
) -> Result<JsValue> {
    JsFuture::from(p.map_err(|e| wrap(js_error(e)))?)
        .await
        .map_err(|e| wrap(js_error(e)))
}

fn to_js<T: Serialize>(value: &T) -> JsValue {
    value
        .serialize(&serde_wasm_bindgen::Serializer::json_compatible())
        .unwrap_or(JsValue::NULL)
}

fn from_js<T: DeserializeOwned>(value: JsValue, wrap: fn(String) -> Error) -> Result<T> {
    serde_wasm_bindgen::from_value(value).map_err(|e| wrap(e.to_string()))
}

#[derive(Clone)]
struct Shared(Rc<JsHost>);

struct WasmTx(JsTx);

#[derive(Deserialize)]
struct JsQueryResult {
    columns: Vec<String>,
    rows: Vec<Vec<Value>>,
}

impl Executor for Shared {
    type Tx = WasmTx;
    fn dialect(&self) -> Dialect {
        if self.0.dialect() == "postgres" {
            Dialect::Postgres
        } else {
            Dialect::Sqlite
        }
    }
    async fn begin(&self) -> Result<WasmTx> {
        Ok(WasmTx(
            await_js(self.0.begin(), Error::Storage)
                .await?
                .unchecked_into(),
        ))
    }
}

impl Transaction for WasmTx {
    async fn exec(&mut self, sql: &str, params: &[Value]) -> Result<QueryResult> {
        let r: JsQueryResult = from_js(
            await_js(self.0.exec(sql, to_js(&params)), Error::Storage).await?,
            Error::Storage,
        )?;
        Ok(QueryResult {
            columns: r.columns,
            rows: r.rows,
        })
    }
    async fn commit(self) -> Result<()> {
        await_js(self.0.commit(), Error::Storage).await.map(drop)
    }
    async fn rollback(self) -> Result<()> {
        await_js(self.0.rollback(), Error::Storage).await.map(drop)
    }
}

impl Transport for Shared {
    async fn push(&self, request: PushRequest) -> Result<PushReply> {
        from_js(
            await_js(self.0.push(to_js(&request)), Error::Transport).await?,
            Error::Transport,
        )
    }
    async fn pull(&self, request: PullRequest) -> Result<PullReply> {
        from_js(
            await_js(self.0.pull(to_js(&request)), Error::Transport).await?,
            Error::Transport,
        )
    }
}

impl Host for Shared {
    fn now_ms(&self) -> u64 {
        self.0.now() as u64
    }
    fn random_id(&self) -> String {
        self.0.random_id()
    }
}

type Inner = Engine<Shared, Shared, Shared>;

/// Errors reach JavaScript as `Error`s with a `code` the wrapper maps to its error classes.
fn reject(e: Error) -> JsValue {
    let code = match &e {
        Error::Storage(_) => "storage",
        Error::Transport(_) => "transport",
        Error::Rejected { .. } => "rejected",
        Error::Unauthenticated => "unauthenticated",
        Error::UnknownCollection(_) => "unknown-collection",
        Error::Invalid(_) => "invalid",
    };
    let error = js_sys::Error::new(&e.to_string());
    let _ = js_sys::Reflect::set(&error, &"code".into(), &code.into());
    error.into()
}

fn run<T: Serialize, F: std::future::Future<Output = Result<T>> + 'static>(f: F) -> Promise {
    future_to_promise(async move { f.await.map(|v| to_js(&v)).map_err(reject) })
}

#[wasm_bindgen]
pub struct WasmSyncEngine {
    inner: Rc<Inner>,
}

#[wasm_bindgen]
impl WasmSyncEngine {
    #[wasm_bindgen(constructor)]
    pub fn new(host: JsHost, collections: JsValue) -> std::result::Result<WasmSyncEngine, JsValue> {
        let collections: Vec<CollectionConfig> =
            from_js(collections, Error::Invalid).map_err(reject)?;
        let shared = Shared(Rc::new(host));
        Ok(WasmSyncEngine {
            inner: Rc::new(Engine::new(
                shared.clone(),
                shared.clone(),
                shared,
                collections,
            )),
        })
    }

    pub fn initialize(&self) -> Promise {
        let e = self.inner.clone();
        run(async move { e.initialize().await })
    }

    /// `mutations`: `[collection, { type: "create" | "update" | "delete", ... }][]`.
    pub fn write(&self, mutations: JsValue) -> Promise {
        let e = self.inner.clone();
        run(async move {
            e.write(from_js::<Vec<(String, Mutation)>>(
                mutations,
                Error::Invalid,
            )?)
            .await
        })
    }

    pub fn query(&self, sql: String, params: JsValue) -> Promise {
        let e = self.inner.clone();
        run(async move {
            e.query(&sql, &from_js::<Vec<Value>>(params, Error::Invalid)?)
                .await
        })
    }

    #[wasm_bindgen(js_name = pendingCount)]
    pub fn pending_count(&self) -> Promise {
        let e = self.inner.clone();
        run(async move { e.pending_count().await })
    }

    pub fn sync(&self) -> Promise {
        let e = self.inner.clone();
        run(async move { e.sync().await })
    }
}
