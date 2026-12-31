---
title: Choose a backend
description: Compare Firestore, the Realtime Database, Durable Objects and your own server.
---

Ez Sync copies data between the device and a backend that you choose. A **sync adapter** connects the two. You can change the backend later without changing how your app reads and writes.

## At a glance

| Backend | Works with | What you write |
| --- | --- | --- |
| [Cloud Firestore](firestore.md) | Web and desktop apps | Security rules, no server code |
| [Realtime Database](realtime-database.md) | Web and desktop apps | Security rules, no server code |
| [Durable Objects](durable-objects.md) | Every platform | A small Worker on Cloudflare |
| [Your own server](custom.md) | Every platform | The server, and an adapter in the app |

A web app in a phone's browser counts as a web app, so it works with all four.

They also differ in how they tell your app about changes and conflicts:

| Backend | Changes of others | Two devices edit the same record |
| --- | --- | --- |
| Cloud Firestore | Arrive at once | Found every time if you turn on [revisions](../guides/revisions.md) |
| Realtime Database | Arrive at once | Found every time if you turn on [revisions](../guides/revisions.md) |
| Durable Objects | Arrive at once | Found every time |
| Your own server | Depends on your adapter: it can ask again, or keep a connection open | Found every time if your server counts revisions |

## How to choose

- **You want no server code:** [Cloud Firestore](firestore.md). Choose the [Realtime Database](realtime-database.md) if your app uses it already.
- **Your app is on the web and on phones:** [Durable Objects](durable-objects.md). One adapter for each platform is ready.
- **You have a server and a database:** write [an adapter](custom.md). Start from [A small server](rest-server.md) to see all of it work.
- **You do not need a server yet:** leave the adapter out. On the web, set one from the first version if you know that you will sync, because [earlier writes are not sent](../getting-started/quick-start.md#step-7%3A-sync-with-firestore).

## Use more than one

A collection can have an adapter of its own, so that `todos` goes to one backend and `settings` to another. See [One adapter for all collections, or one per collection](../guides/syncing.md#one-adapter-for-all-collections%2C-or-one-per-collection).
