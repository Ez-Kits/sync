---
title: Show data in React Native
sidebarTitle: Show data
description: Read rows once or live, and show the first download.
---

## Read every row, live

`useRows` gives you every row, and renders again after a change from this device or another one:

```tsx file=TodoList.tsx {5}
import { FlatList, Text } from "react-native";
import { todos, useRows } from "./sync";

export function TodoList() {
  const { data, isPending, error } = useRows(todos);

  if (error) return <Text>{error.message}</Text>;
  if (isPending) return <Text>Loading</Text>;
  return (
    <FlatList
      data={data}
      keyExtractor={(todo) => todo.id}
      renderItem={({ item }) => <Text>{item.title}</Text>}
    />
  );
}
```

Rows come in the order of their keys. Sort and filter them in JavaScript, or [with SQL](tables-and-sql.md). A row that did not change stays the same object, so a memoized list item does not render again.

## Read one row, live

`data` is `undefined` while there is no such row:

```tsx
import { Text } from "react-native";
import { todos, useRow } from "./sync";

export function TodoTitle({ id }: { id: string }) {
  const { data } = useRow(todos, id);
  return <Text>{data?.title}</Text>;
}
```

## Read once

Outside a component, use `all` or `get`:

```ts
import { syncClient, todos } from "./sync";

const list = await syncClient.collection(todos).all();
const todo = await syncClient.collection(todos).get("todo-1");
```

## Show the first download

On a new device, the list is empty until the first rows arrive. `usePullState` tells an empty list from one that is still loading:

```tsx file=DownloadLine.tsx
import { Text } from "react-native";
import { todos, usePullState } from "./sync";

export function DownloadLine() {
  const { available, caughtUp, progress } = usePullState(todos);
  if (!available) return <Text>Loading</Text>;
  if (caughtUp || progress.total === undefined) return null;
  return (
    <Text>
      Downloaded {progress.pulled} of {progress.total}
    </Text>
  );
}
```

`available` stays `true` on later starts, also offline, because the data is on the device. Do not wait for `caughtUp` before you show the rows: it needs a connection.
