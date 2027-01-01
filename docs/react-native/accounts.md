---
title: Accounts in React Native
sidebarTitle: Accounts
description: Sign in, sign out, and keep one database for each user.
---

Ez Sync does not sign users in. Use the auth SDK of your choice, and give its token to the server you sync with. Each user gets a database file of their own, so that one user never sees or sends the rows of another.

## Create a client for each user

`createScopedSyncClientReactNative` opens one client for each **scope**, here the user's id. Put the id in the file name:

```ts file=sync.ts {17,19}
import {
  createScopedSyncClientReactNative,
  durableObject,
  syncCollection,
} from "@ez-kits/sync-client-react-native";
import { getIdToken } from "./auth"; // your auth SDK, which keeps the token fresh

export interface Todo {
  id: string;
  title: string;
  completed: boolean;
  updatedAt: number;
}

export const todos = syncCollection<Todo>("todos");

export const { SyncClientProvider, useSyncClient, useRows } = createScopedSyncClientReactNative({
  createConfig: (userId) => ({
    database: `todos-${userId}.db`,
    collections: [todos],
    servers: [durableObject({ url: "https://my-app.example.com/api/sync", token: getIdToken })],
  }),
});
```

There is no `syncClient` here, because a client exists only while its user is shown. Get it with `useSyncClient()` inside the provider.

## Give it to your screens

Show the provider while someone is signed in, and start to sync inside it:

```tsx file=SignedIn.tsx {7,13}
import { type ReactNode, useEffect } from "react";
import { Text } from "react-native";
import { SyncClientProvider, useSyncClient } from "./sync";

function Sync() {
  const client = useSyncClient();
  useEffect(() => client.syncWhileVisible(), [client]);
  return null;
}

export function SignedIn({ userId, children }: { userId: string; children: ReactNode }) {
  return (
    <SyncClientProvider scope={userId} fallback={<Text>Opening your data…</Text>}>
      <Sync />
      {children}
    </SyncClientProvider>
  );
}
```

Render `<SignedIn userId={user.id}>` while someone is signed in, and your sign-in screen otherwise. Inside it, the hooks use this user's client: `useRows(todos)`. They throw outside it.

When the user changes, the provider closes the previous client, and your screens start again with the new one. When a database cannot open, the provider throws to the nearest error boundary.

## Sign out

When the provider goes away, the client stops syncing and closes the file. The file stays on the device, with the writes that were not sent yet. They are sent the next time this user signs in.

There is no call that deletes the file. To remove a user's data on sign-out, delete their rows before they sign out only if the server should lose them too: a deleted row is a change that syncs. To remove the data from this device alone, delete the file with a file library once the client has closed it, such as at the next start of the app. It is in Application Support on iOS and in the app's databases folder on Android, next to files with the same name that end in `-wal` and `-shm`.

## When the token runs out

Ez Sync asks your function for a token each time it connects, and again when the server says that the old one ran out. If the function throws, it tries again later. Writes that the server rejected while the user was signed out are sent again with `retryRejected()` of the client.
