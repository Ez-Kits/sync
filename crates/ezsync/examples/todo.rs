//! A native todo client on the shared Rust core.
//!
//!     cargo run -p ezsync --example todo -- <db file> <server url> add "Buy milk"
//!     ... list | done <id> | rename <id> <title> | delete <id> | sync

use ezsync::{Client, Collection};
use serde::{Deserialize, Serialize};
use serde_json::json;

#[derive(Debug, Serialize, Deserialize)]
struct Todo {
    id: String,
    title: String,
    status: String,
}

impl Collection for Todo {
    const NAME: &'static str = "todos";
    const PRIMARY_KEY: &'static str = "id";
    const COLUMNS: &'static [&'static str] = &["id", "title", "status"];
}

fn main() -> ezsync::Result<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let [db, server, command, rest @ ..] = args.as_slice() else {
        eprintln!("usage: todo <db file> <server url> <add|list|done|rename|delete|sync> [args]");
        std::process::exit(2);
    };
    let client = Client::open(db, server, &[Todo::config()])?;
    client.migrate("CREATE TABLE IF NOT EXISTS todos (id TEXT PRIMARY KEY, title TEXT NOT NULL, status TEXT NOT NULL)")?;

    pollster::block_on(async {
        client.initialize().await?;
        match (command.as_str(), rest) {
            ("add", [id, title]) => {
                client
                    .insert(&Todo {
                        id: id.clone(),
                        title: title.clone(),
                        status: "open".into(),
                    })
                    .await?
            }
            ("done", [id]) => {
                client
                    .update::<Todo>(id, json!({ "status": "done" }))
                    .await?
            }
            ("rename", [id, title]) => client.update::<Todo>(id, json!({ "title": title })).await?,
            ("delete", [id]) => client.delete::<Todo>(id).await?,
            ("sync", []) => {
                let report = client.sync().await?;
                println!(
                    "[native] synced: pulled {}, pushed {}, conflicts {}",
                    report.pulled, report.pushed, report.conflicts
                );
            }
            ("list", []) => {}
            _ => {
                eprintln!("unknown command");
                std::process::exit(2);
            }
        }
        for todo in client.all::<Todo>().await? {
            println!(
                "[native]   {:<6} {:<5} {}",
                todo.id, todo.status, todo.title
            );
        }
        println!(
            "[native]   pending writes: {}",
            client.pending_count().await?
        );
        Ok(())
    })
}
