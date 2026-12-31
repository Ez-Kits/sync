---
title: When to use Ez Sync
description: The apps it fits, the apps it does not fit, and the other kinds of tools.
---

## A good fit

- **People work on their own data, or the data of a small team.** Todo lists, notes, trackers, field reports, forms.
- **The app has to work without a network**, or on a bad one.
- **The app has to feel instant**, because every read and write is local.
- **You want to query the data on the device**, with filters, joins and sorting.
- **You want to keep your own backend.** Ez Sync talks to it through a small adapter.

## Not a good fit

- **Data that has to be right at the same moment for everyone**, such as the last seat on a flight or money moving between accounts. A local write is a wish until the server confirms it. Do these with a normal request to your server.
- **More data than a device should hold.** Ez Sync copies what the user needs to the device. For search in millions of rows, ask the server.
- **Two people who type in the same paragraph.** Conflicts are decided for each record or field, not for each letter. Use a library for shared text, such as Yjs or Automerge.
- **Pages that search engines read.** The data is in the browser, so the server cannot render it. See [Next.js and server rendering](../guides/server-rendering.md).
- **Data that the user must not see.** Everything that is synced to a device can be read there. Send only what the user may see.

## Compared with other kinds of tools

| Kind of tool | Choose it when | Choose Ez Sync when |
| --- | --- | --- |
| A data-fetching cache | Your app is online, and you want to save requests. | Your app has to keep working, and saving, for days without a network. |
| Your backend's own offline mode, such as the one of Firestore | One backend is enough, and simple queries on its cache are too. | You want SQL on the device, conflicts that you decide, or a backend that you can replace. |
| A sync service with its own server | You want to sync parts of an existing Postgres database, and can run or pay for that service. | You want no extra server, and a small adapter to the backend that you have. |
| A library for shared documents (CRDT) | People edit the same text or drawing at the same time. | Your data is rows with fields, and you want to query them. |

## What to know before you choose it

- The version is below 1.0, so the API can still change between releases. [Upgrading](../guides/upgrading.md) lists what changed.
- Writes are sent one request at a time, to keep their order. A device that was offline for long needs some time to send everything.
- Your server has to accept the same write twice. The Firebase adapters and the Durable Object server do.
- Without [revisions](../guides/revisions.md), a conflict is noticed only when the local write is still waiting. Of two writes that are both sent, the later one wins.

## Next step

[Choose your platform](platforms.md).
