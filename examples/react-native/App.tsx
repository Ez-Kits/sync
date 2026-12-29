import { useLiveQuery, usePendingWrites } from "@ez-kits/sync-client-react-native";
import { desc, eq } from "drizzle-orm";
import { randomUUID } from "expo-crypto";
import { useState } from "react";
import { Button, FlatList, StyleSheet, Switch, Text, TextInput, View } from "react-native";
import { client, db, todos, todosCollection } from "./sync";

const rows = client.collection(todosCollection);

export default function App() {
  const [title, setTitle] = useState("");
  const [onlyOpen, setOnlyOpen] = useState(false);
  // Runs again after each change to the todos, from this device or another one.
  const { data = [], error } = useLiveQuery(client, {
    collections: [todosCollection],
    query: () =>
      db
        .select()
        .from(todos)
        .where(onlyOpen ? eq(todos.completed, false) : undefined)
        .orderBy(desc(todos.updatedAt)),
    deps: [onlyOpen],
  });
  const waiting = usePendingWrites(client);

  const add = async () => {
    setTitle("");
    await rows.insert({ id: randomUUID(), title, completed: false, updatedAt: Date.now() });
  };

  return (
    <View style={styles.page}>
      <View style={styles.row}>
        <TextInput
          style={styles.input}
          value={title}
          onChangeText={setTitle}
          placeholder="New todo"
        />
        <Button title="Add" onPress={add} disabled={!title.trim()} />
      </View>
      <View style={styles.row}>
        <Switch value={onlyOpen} onValueChange={setOnlyOpen} />
        <Text>Only open todos</Text>
      </View>
      <Text>{waiting === 0 ? "Everything is synced" : `${waiting} waiting to sync`}</Text>
      {error && <Text>{error.message}</Text>}
      <FlatList
        data={data}
        keyExtractor={(todo) => todo.id}
        renderItem={({ item: { id, title, completed } }) => (
          <View style={styles.row}>
            <Switch
              value={completed}
              onValueChange={(value) =>
                rows.update({ id, completed: value, updatedAt: Date.now() })
              }
            />
            <Text style={styles.title}>{title}</Text>
            <Button title="Delete" onPress={() => rows.delete(id)} />
          </View>
        )}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, padding: 16, paddingTop: 64, gap: 8, backgroundColor: "white" },
  row: { flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 4 },
  input: { flex: 1, borderWidth: 1, borderColor: "#ccc", borderRadius: 6, padding: 8 },
  title: { flex: 1 },
});
