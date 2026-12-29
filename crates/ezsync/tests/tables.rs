//! Rows in the app's tables: migrations, column kinds, queries, and the move from documents.

use std::path::PathBuf;

use ezsync::core::host::HostFuture;
use ezsync::core::Op;
use ezsync::{to_core, Client, Collection, DatabaseAdapter, Error, Table, TransactionBody};
use serde::{Deserialize, Serialize};
use serde_json::json;

#[derive(Collection, Serialize, Deserialize, Debug, Clone, PartialEq)]
#[ezsync(name = "todos")]
struct Todo {
    id: String,
    title: String,
    done: bool,
    tags: Vec<String>,
    weight: Option<f64>,
}

#[derive(Collection, Serialize, Deserialize, Debug, Clone, PartialEq)]
#[ezsync(name = "members", key("groupId", "user"))]
struct Member {
    #[serde(rename = "groupId")]
    group_id: String,
    user: i64,
    admin: bool,
}

const TODOS: &str = "CREATE TABLE todos (
    id TEXT PRIMARY KEY, title TEXT NOT NULL, done BOOLEAN NOT NULL, tags JSON NOT NULL, weight REAL
)";
const MEMBERS: &str = "CREATE TABLE group_members (
    \"groupId\" TEXT, user INTEGER, admin INTEGER NOT NULL, PRIMARY KEY (\"groupId\", user)
)";

fn todo(id: &str, title: &str, done: bool) -> Todo {
    Todo {
        id: id.into(),
        title: title.into(),
        done,
        tags: vec!["a".into(), "\"b\"".into()],
        weight: Some(2.0),
    }
}

fn local<F: std::future::Future<Output = ()>>(test: F) {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_time()
        .build()
        .unwrap();
    tokio::task::LocalSet::new().block_on(&runtime, test);
}

struct Folder(PathBuf);

impl Folder {
    fn new(name: &str) -> Folder {
        let path = std::env::temp_dir().join(format!("ezsync-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&path);
        std::fs::create_dir_all(&path).unwrap();
        Folder(path)
    }

    fn file(&self) -> PathBuf {
        self.0.join("app.db")
    }
}

impl Drop for Folder {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

async fn open() -> Client {
    Client::builder()
        .migrations([TODOS, MEMBERS])
        .collection::<Todo>()
        .collection::<Member>()
        .table("todos", "todos")
        .table("members", Table::new("group_members").boolean("admin"))
        .build()
        .await
        .unwrap()
}

fn message<T>(result: Result<T, Error>) -> String {
    result.err().expect("an error").0
}

#[test]
fn rows_live_in_columns() {
    local(async {
        let client = open().await;
        let first = todo("1", "Milk", false);
        client.insert(&first).await.unwrap();
        client.insert(&todo("2", "Bread", true)).await.unwrap();
        assert_eq!(client.get::<Todo>("1").unwrap(), Some(first.clone()));
        assert_eq!(client.all::<Todo>().unwrap().len(), 2);

        // Some fields of a row, although the others cannot be null.
        let fields = to_core(&json!({"id": "1", "done": true, "weight": null, "unknown": 1}));
        client.write("todos", Op::Update(fields)).await.unwrap();
        let changed = Todo {
            done: true,
            weight: None,
            ..first
        };
        assert_eq!(client.get::<Todo>("1").unwrap(), Some(changed.clone()));
        let row = client
            .fetch_row("todos", &to_core(&json!("1")))
            .await
            .unwrap();
        assert_eq!(
            serde_json::from_value::<Todo>(row.unwrap()).unwrap(),
            changed
        );

        // The write to the outbox goes with the row: neither is kept when the table refuses it.
        let bad = to_core(&json!({"id": "3", "title": null}));
        assert!(client.write("todos", Op::Create(bad)).await.is_err());
        assert_eq!(client.pending_count().await.unwrap(), 3);

        client.delete(&changed).await.unwrap();
        assert_eq!(client.get::<Todo>("1").unwrap(), None);

        let member = Member {
            group_id: "g".into(),
            user: 7,
            admin: true,
        };
        client.insert(&member).await.unwrap();
        let key = json!({"groupId": "g", "user": 7});
        assert_eq!(client.get::<Member>(&key).unwrap(), Some(member.clone()));
        client
            .update(&Member {
                admin: false,
                ..member.clone()
            })
            .await
            .unwrap();
        assert!(!client.all::<Member>().unwrap()[0].admin);
        client.delete(&member).await.unwrap();
        assert_eq!(client.all::<Member>().unwrap(), []);
    });
}

#[test]
fn queries() {
    local(async {
        let client = open().await;
        client.insert(&todo("1", "Milk", false)).await.unwrap();
        client.insert(&todo("2", "Bread", true)).await.unwrap();

        let open: Vec<Todo> = client
            .query("SELECT * FROM todos WHERE done = ?", &[json!(false)])
            .unwrap();
        assert_eq!(open, [todo("1", "Milk", false)]);

        let found = client
            .query_rows(
                "SELECT a.id, b.id, a.done, 9007199254740993, 1.5, NULL, count(*) AS n
                 FROM todos a JOIN todos b ON a.id < b.id WHERE a.tags = ? OR a.weight > ? OR a.title = ?",
                &[json!(["a", "\"b\""]), json!(1.5), json!(null)],
            )
            .unwrap();
        assert_eq!(found.columns[..2], ["id", "id"]);
        assert_eq!(found.columns[6], "n");
        assert_eq!(
            found.rows,
            [[
                json!("1"),
                json!("2"),
                json!(false),
                json!(9007199254740993_i64),
                json!(1.5),
                json!(null),
                json!(1)
            ]]
        );

        let query = |sql: &str| message(client.query_rows(sql, &[]));
        assert!(query("DELETE FROM todos").contains("can only read"));
        assert!(query("SELECT x'00' AS file").contains("\"file\" has a BLOB"));
        assert!(query("SELECT * FROM absent").contains("no such table"));
        assert!(message(client.query::<Todo>("SELECT id FROM todos", &[])).contains("title"));
        assert_eq!(client.all::<Todo>().unwrap().len(), 2);
    });
}

#[test]
fn migrations_run_once_and_documents_move() {
    let folder = Folder::new("migrations");
    let file = folder.file();
    let builder = || Client::builder().path(&file).collection::<Todo>();
    local(async {
        let client = builder().build().await.unwrap();
        client.insert(&todo("1", "Milk", true)).await.unwrap();
        drop(client);

        let client = builder()
            .migrations([TODOS])
            .table("todos", "todos")
            .build()
            .await
            .unwrap();
        assert_eq!(client.all::<Todo>().unwrap(), [todo("1", "Milk", true)]);
        assert_eq!(client.pending_count().await.unwrap(), 1);
        client.delete(&todo("1", "", false)).await.unwrap();
        drop(client);

        // Not moved again, and only the new migrations run.
        let more = [
            TODOS,
            "ALTER TABLE todos ADD COLUMN note TEXT; CREATE INDEX by_title ON todos (title)",
        ];
        let client = builder()
            .migrations(more)
            .table("todos", "todos")
            .build()
            .await
            .unwrap();
        assert_eq!(client.all::<Todo>().unwrap(), []);
        client.query_rows("SELECT note FROM todos", &[]).unwrap();
        drop(client);

        assert!(message(builder().migrations([TODOS]).build().await).contains("had 2 migrations"));
        // A failed migration leaves nothing behind.
        let broken = more
            .into_iter()
            .chain(["CREATE TABLE other (id TEXT); nonsense"]);
        assert!(message(builder().migrations(broken).build().await).contains("migration 3"));
        let fixed = more.into_iter().chain(["CREATE TABLE other (id TEXT)"]);
        builder().migrations(fixed).build().await.unwrap();
    });
}

#[test]
fn wrong_tables() {
    local(async {
        let builder = || Client::builder().migrations([TODOS]).collection::<Todo>();
        let missing = builder().table("todos", "tasks").build().await;
        assert!(message(missing).contains("does not exist"));
        let column = builder()
            .table("todos", Table::new("todos").json("labels"))
            .build()
            .await;
        assert!(message(column).contains("has no column \"labels\""));
        let unknown = builder().table("lists", "todos").build().await;
        assert!(message(unknown).contains("\"lists\" has a table"));
    });
}

/// An app's database that never opens a transaction.
struct Broken;

impl DatabaseAdapter for Broken {
    fn transaction<'a>(&'a self, _body: TransactionBody<'a>) -> HostFuture<'a, ()> {
        Box::pin(async { Ok(()) })
    }
}

#[test]
fn adapter_misuse() {
    local(async {
        let broken = Client::builder().database(Broken).build().await;
        assert!(message(broken).contains("did not run the transaction"));
        let both = Client::builder()
            .database(Broken)
            .path("app.db")
            .build()
            .await;
        assert!(message(both).contains("leave out the path"));
    });
}
