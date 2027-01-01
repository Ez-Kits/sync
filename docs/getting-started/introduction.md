---
title: Introduction
description: What Ez Sync does, and which page to read first.
---

## The problem

Most apps keep their data on a server. Every tap waits for the network, and when the network is gone, the app stops working.

A **local-first** app flips this around. The data lives in a database **on the device**. The app reads and writes that local database, so it is instant and works offline. In the background, the changes are copied to a server, and changes made elsewhere (another device, another user) are copied back.

Doing the background copying correctly is hard. What if the user closes the app in the middle of a save? What if the server rejects a write? What if the same record was changed in two places? Ez Sync handles these cases for you.

## What Ez Sync does

- Keeps your data in a **local database**, saved between visits.
- Runs on the **web, Electron, Tauri, iOS, Android and React Native**, with the same rules on each.
- **Records every local write** together with the row itself, so a crash never loses a write.
- **Sends** the writes to your server when the device is online, and **brings in** the changes of others.
- Has **live queries**: your screen updates when the data changes, whoever changed it.
- Lets you choose what happens when **two devices edit the same record**.

## The words you need to know

You will meet these names everywhere in the docs and the API.

| Word | What it is |
| --- | --- |
| **Collection** | A kind of record that your app syncs, such as `todos`. It lives in the local database. |
| **Sync client** | The object your app talks to. It saves, reads and syncs. |
| **Outbox** | The list of local writes that the server has not confirmed yet. |
| **Pull** and **push** | To bring in changes from the server, and to send yours. |
| **Backend** | What you sync with: Firestore, the Realtime Database, a Cloudflare Durable Object, or a server of your own. |

On the web you also choose a database engine and an ORM. [How it works](concepts.md) explains those parts.

## What Ez Sync does not do

- It does not run your backend. You bring Firestore, the Realtime Database, a Cloudflare Worker with `@ez-kits/sync-durable-object`, or your own server.
- It does not sign users in, and it does not write security rules. Your app sets these up for its backend.
- It does not decide what your data looks like. You describe your records and tables yourself.

## Where to start

1. [Check that it fits your app](when-to-use.md).
2. [Choose your platform](platforms.md). It takes you to the quick start for that platform, and shows what works where.
