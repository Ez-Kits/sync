---
title: Choose your platform
description: Find the quick start for your platform, and see what works where.
---

Ez Sync has two kinds of libraries, and they have different APIs:

- **The web client** is for browsers, Electron, Tauri and Node.js. It is a set of small TypeScript packages. You choose the database engine and the ORM.
- **The native libraries** are for iOS, Android and React Native. Each is one package with its own database engine inside, and you query it with SQL.

They sync with each other. A phone and a browser can share the same data through the same backend.

The menu beside each page shows the guides of one platform. Choose another under **Platform** at the top of it. On the web, in Electron and in Tauri, you can choose your framework there too.

## Start here

| Your app | First steps | All guides |
| --- | --- | --- |
| Web, without a framework or with another one | [TypeScript quick start](quick-start.md) | [Other frameworks](../guides/other-frameworks.md) |
| Web, with React, Vue, Svelte or Solid | [Quick start with components](quick-start-components.md) | [Use it in your components](../guides/components.md) |
| Next.js, Nuxt, SvelteKit and others with a server | [Quick start with components](quick-start-components.md) | [Server rendering](../guides/server-rendering.md) |
| Electron | [Electron](../guides/electron.md) | Same as the web |
| Tauri 2 on a computer | [Tauri](../guides/tauri.md) | Same as the web |
| iPhone, iPad, Mac | [iOS quick start](../ios/quick-start.md) | [Reading data](../ios/reading-data.md) and the pages after it |
| Android | [Android quick start](../android/quick-start.md) | [Reading data](../android/reading-data.md) and the pages after it |
| React Native, Expo | [React Native quick start](../react-native/quick-start.md) | [Reading data](../react-native/reading-data.md) and the pages after it |

> [!WARNING]
> The iOS, Android and React Native libraries are finished but not released yet. Until they are, build them from the source, as their example apps do.

## What you write with

| Platform | Database | How you read data |
| --- | --- | --- |
| Browser | sql.js, SQLite WASM, wa-sqlite or PGlite (Postgres) | Drizzle or TypeORM |
| Electron | SQLite in a file (better-sqlite3) | Drizzle or TypeORM |
| Tauri | SQLite in a file | Drizzle or TypeORM |
| Node.js | SQLite in a file, or any browser engine in memory | Drizzle or TypeORM |
| iOS | SQLite inside the package, or your own, such as GRDB | SQL, or the ORM of your own database |
| Android | SQLite inside the package, or your own, such as Room | SQL, or the ORM of your own database |
| React Native | SQLite inside the package, or your own, such as expo-sqlite | SQL or Drizzle |

## What you can sync with

"Web and desktop" means browsers, Electron, Tauri and Node.js. "Every platform" adds iOS, Android and React Native.

| Backend | Works with |
| --- | --- |
| [Cloud Firestore](../backends/firestore.md) | Web and desktop |
| [Realtime Database](../backends/realtime-database.md) | Web and desktop |
| [Cloudflare Durable Objects](../backends/durable-objects.md) | Every platform |
| Your own server | Every platform, with an adapter in [TypeScript](../backends/custom.md), [Swift](../ios/own-server.md), [Kotlin](../android/own-server.md) or [React Native](../react-native/own-server.md) |
| None, local only | Every platform |

So for an app on the web **and** on phones, choose Durable Objects or your own server. [Choose a backend](../backends/overview.md) compares them.
