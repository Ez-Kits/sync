//! A Tauri app that opens real windows on one database and checks what they see. Started by
//! `run.ts`, which builds the page.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tauri::{AppHandle, Manager, State, Webview, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

const TIMEOUT: Duration = Duration::from_secs(20);

/// Who waits for a page to load, by window label, and for a script's result, by id.
#[derive(Default)]
struct Waiting {
    pages: Mutex<HashMap<String, Sender<()>>>,
    answers: Mutex<HashMap<u32, Sender<Value>>>,
}

#[tauri::command]
fn page_ready(webview: Webview, waiting: State<'_, Waiting>) {
    if let Some(page) = waiting.pages.lock().unwrap().remove(webview.label()) {
        page.send(()).unwrap();
    }
}

#[tauri::command]
fn answer(id: u32, value: Value, waiting: State<'_, Waiting>) {
    if let Some(answer) = waiting.answers.lock().unwrap().remove(&id) {
        // Nobody listens any more when the test timed out.
        let _ = answer.send(value);
    }
}

struct Window(WebviewWindow);

impl Window {
    fn open(app: &AppHandle, label: &str) -> Window {
        Window::open_page(app, label, "index.html")
    }

    fn open_page(app: &AppHandle, label: &str, page: &str) -> Window {
        let ready = Window::expect_page(app, label);
        let window = WebviewWindowBuilder::new(app, label, WebviewUrl::App(page.into()))
            .title(label)
            .build()
            .unwrap();
        ready.recv_timeout(TIMEOUT).expect("the page did not load");
        Window(window)
    }

    fn expect_page(app: &AppHandle, label: &str) -> Receiver<()> {
        let (sender, receiver) = channel();
        let waiting = app.state::<Waiting>();
        waiting.pages.lock().unwrap().insert(label.into(), sender);
        receiver
    }

    fn reload(&self) {
        let ready = Window::expect_page(self.0.app_handle(), self.0.label());
        self.0.eval("location.reload()").unwrap();
        ready
            .recv_timeout(TIMEOUT)
            .expect("the page did not reload");
    }

    /// Call a method of the page's `TestPage` and return its result.
    fn call(&self, call: &str) -> Value {
        static LAST_ID: AtomicU32 = AtomicU32::new(0);
        let id = LAST_ID.fetch_add(1, Ordering::Relaxed);
        let (sender, receiver) = channel();
        let waiting = self.0.state::<Waiting>();
        waiting.answers.lock().unwrap().insert(id, sender);
        self.0
            .eval(format!("answer({id}, (page) => page.{call})"))
            .unwrap();
        let result = receiver
            .recv_timeout(TIMEOUT)
            .unwrap_or_else(|_| panic!("{}: no answer to {call}", self.0.label()));
        assert_eq!(result["error"], Value::Null, "{}: {call}", self.0.label());
        result["ok"].clone()
    }

    /// Wait until the page's state has these values.
    fn expect(&self, expected: Value) {
        let deadline = Instant::now() + TIMEOUT;
        loop {
            let state = self.call("state()");
            let expected = expected.as_object().unwrap();
            if expected.iter().all(|(key, value)| state[key] == *value) {
                return;
            }
            assert!(
                Instant::now() < deadline,
                "{}: expected {expected:?}, got {state}",
                self.0.label()
            );
            thread::sleep(Duration::from_millis(50));
        }
    }

    fn close(self) {
        self.0.destroy().unwrap();
    }
}

fn run_tests(app: &AppHandle, database: PathBuf) {
    let first = Window::open(app, "first");
    first.expect(json!({ "role": "leader" }));
    let second = Window::open(app, "second");
    second.expect(json!({ "role": "follower" }));

    second.call("add('a')");
    first.expect(json!({ "titles": ["a"], "pushed": ["a"], "pending": 0 }));
    second.expect(json!({ "titles": ["a"], "pushed": [], "pending": 0 }));
    println!("✓ windows share the database and the leading one pushes");

    first.reload();
    second.expect(json!({ "role": "leader" }));
    second.call("add('b')");
    first.expect(json!({ "role": "follower", "titles": ["a", "b"] }));
    second.expect(json!({ "pushed": ["b"], "pending": 0 }));
    println!("✓ reloading the leading window hands the lead over");

    first.call("leaveTransactionOpen()");
    first.close();
    second.call("add('c')");
    second.expect(json!({ "titles": ["a", "b", "c"], "pending": 0 }));
    println!("✓ a transaction is rolled back when its window goes away");

    let third = Window::open(app, "third");
    third.expect(json!({ "role": "follower", "titles": ["a", "b", "c"] }));
    second.call("leaveTransactionOpen()");
    second.close();
    third.expect(json!({ "role": "leader" }));
    third.call("add('d')");
    third.expect(json!({ "titles": ["a", "b", "c", "d"], "pushed": ["d"], "pending": 0 }));
    println!("✓ closing the leading window in a transaction hands the lead over");

    let mut titles = vec!["a", "b", "c", "d"];
    for framework in ["solid", "svelte", "vue"] {
        let page = format!("index.html?framework={framework}");
        let window = Window::open_page(app, framework, &page);
        window.expect(json!({ "role": "follower", "titles": titles }));
        titles.push(framework);
        third.call(&format!("add('{framework}')"));
        window.expect(json!({ "titles": titles }));
        window.close();
        println!("✓ a live query of {framework} follows the writes of every window");
    }

    assert!(database.exists());
    third.call("destroy()");
    assert!(!database.exists());
    third.close();
    println!("✓ a window can delete the database");
}

fn main() {
    let data = tempfile::tempdir().unwrap();
    let directory = data.path().to_owned();
    tauri::Builder::default()
        .plugin(
            tauri_plugin_ezsync::Builder::new()
                .directory(&directory)
                .build(),
        )
        .manage(Waiting::default())
        .invoke_handler(tauri::generate_handler![page_ready, answer])
        .setup(move |app| {
            let app = app.handle().clone();
            thread::spawn(move || {
                let tests = thread::spawn({
                    let app = app.clone();
                    move || run_tests(&app, directory.join("todos.db"))
                });
                app.exit(tests.join().is_err().into());
            });
            Ok(())
        })
        .build(tauri::generate_context!())
        .unwrap()
        .run(|_, event| {
            // The tests close every window; only they end the app.
            if let tauri::RunEvent::ExitRequested {
                code: None, api, ..
            } = event
            {
                api.prevent_exit();
            }
        });
}
