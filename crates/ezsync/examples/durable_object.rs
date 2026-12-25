//! A native device syncing todos with an EzSync Durable Object.
//!
//! ```bash
//! cargo run -p ezsync --example durable_object -- <ws url> <token> <id> <title> [<id to wait for>...]
//! ```
//!
//! It writes one todo, waits until its write is pushed and every listed id has arrived (up to
//! 30 s), then prints the rows as JSON. The test in
//! `packages/sync-durable-object/tests-native` runs it next to a TypeScript client.

use std::time::Duration;

use ezsync::{Client, Collection, DurableObject};
use serde::{Deserialize, Serialize};

/// The `todos` table of `packages/sync-durable-object/tests-e2e/schema.ts`.
#[derive(Collection, Serialize, Deserialize, Debug)]
#[ezsync(name = "todos")]
struct Todo {
    id: String,
    title: String,
    done: i64,
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let [url, token, id, title, expected @ ..] = args.as_slice() else {
        return Err("usage: durable_object <ws url> <token> <id> <title> [<id>...]".into());
    };
    let token = token.clone();
    let local = tokio::task::LocalSet::new();
    local
        .run_until(async move {
            let client = Client::builder()
                .collection::<Todo>()
                .durable_object(DurableObject::new(url.as_str(), move || token.clone()))
                .build()
                .await?;
            client.start();
            client
                .insert(&Todo {
                    id: id.clone(),
                    title: title.clone(),
                    done: 0,
                })
                .await?;
            let deadline = tokio::time::Instant::now() + Duration::from_secs(30);
            loop {
                let rows: Vec<Todo> = client.all()?;
                let arrived = expected
                    .iter()
                    .all(|id| rows.iter().any(|row| &row.id == id));
                if arrived && client.pending_count().await? == 0 {
                    break;
                }
                if tokio::time::Instant::now() > deadline {
                    return Err(format!("timed out with {rows:?}").into());
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
            println!("{}", serde_json::to_string(&client.rows("todos")?)?);
            client.pause();
            Ok(())
        })
        .await
}
