---
title: Accounts in React Native
sidebarTitle: Accounts
description: Sign in, sign out, and keep one database for each user.
---

Ez Sync does not sign users in. Use the auth SDK of your choice, and give its token to the server you sync with. Each user gets a database file of their own, so that one user never sees or sends the rows of another.

## Create a client for each user

Make the client in a function that takes the user, instead of at the top of a file. Put the user's id in the file name:

```ts file=sync.ts
import { createSyncClient, durableObject, syncCollection } from "@ez-kits/sync-client-react-native";
import type { User } from "./auth"; // your auth SDK's type

export interface Todo {
  id: string;
  title: string;
  completed: boolean;
  updatedAt: number;
}

export const todos = syncCollection<Todo>("todos");

export function openClient(user: User) {
  const client = createSyncClient({
    database: `todos-${user.id}.db`,
    collections: [todos],
    servers: [
      durableObject({
        url: "https://my-app.example.com/api/sync",
        token: () => user.getIdToken(), // your auth SDK, which keeps it fresh
      }),
    ],
  });
  const stop = client.syncWhileVisible();
  return {
    client,
    async close() {
      stop();
      await client.close();
    },
  };
}
```

## Give it to your screens

Open the client when a user signs in, and close it when they sign out or switch:

```tsx file=SignedIn.tsx
import type { SyncClient } from "@ez-kits/sync-client-react-native";
import { createContext, type ReactNode, useContext, useEffect, useState } from "react";
import type { User } from "./auth";
import { openClient } from "./sync";

const ClientContext = createContext<SyncClient | undefined>(undefined);

export function SignedIn({ user, children }: { user: User; children: ReactNode }) {
  const [client, setClient] = useState<SyncClient>();
  useEffect(() => {
    const opened = openClient(user);
    setClient(opened.client);
    return () => {
      setClient(undefined);
      void opened.close();
    };
  }, [user]);
  if (!client) return null;
  return <ClientContext value={client}>{children}</ClientContext>;
}

export function useClient() {
  const client = useContext(ClientContext);
  if (!client) throw new Error("Use this inside <SignedIn>");
  return client;
}
```

Render `<SignedIn user={user}>` while someone is signed in, and your sign-in screen otherwise. Inside it, pass `useClient()` to the hooks: `useRows(useClient(), todos)`. Keep `user` the same object between renders, so that the client is not opened again.

## Sign out

`close()` stops syncing and closes the file. The file stays on the device, with the writes that were not sent yet. They are sent the next time this user signs in.

There is no call that deletes the file. To remove a user's data on sign-out, delete their rows before you close the client only if the server should lose them too: a deleted row is a change that syncs. To remove the data from this device alone, delete the file after `close()` with a file library. It is in Application Support on iOS and in the app's databases folder on Android, next to files with the same name that end in `-wal` and `-shm`.

## When the token runs out

Ez Sync asks your function for a token each time it connects, and again when the server says that the old one ran out. If the function throws, it tries again later. Writes that the server rejected while the user was signed out are sent again with `client.retryRejected()`.
