---
title: Your own database on Android
sidebarTitle: Your own database
description: Keep synced rows in the SQLite database that your app already has.
---

If your app already uses [Room](https://developer.android.com/training/data-storage/room) or another SQLite library, the client can keep everything in that database. Sync writes then go through your library, so its queries and flows see them.

## Write the adapter

A `DatabaseAdapter` runs the client's SQL in a transaction of your library. This one is for Room 3:

```kotlin file=RoomAdapter.kt
import androidx.room3.PooledConnection
import androidx.room3.RoomDatabase
import androidx.room3.immediateTransaction
import androidx.room3.useWriterConnection
import androidx.sqlite.SQLITE_DATA_FLOAT
import androidx.sqlite.SQLITE_DATA_INTEGER
import androidx.sqlite.SQLITE_DATA_NULL
import androidx.sqlite.SQLiteStatement
import org.ezkits.sync.DatabaseAdapter
import org.ezkits.sync.DatabaseTransaction

class RoomAdapter(private val database: RoomDatabase) : DatabaseAdapter {
    override suspend fun transaction(work: suspend (DatabaseTransaction) -> Unit) {
        database.useWriterConnection { connection ->
            connection.immediateTransaction { work(RoomTransaction(this)) }
        }
        database.invalidationTracker.refreshAsync()
    }
}

private class RoomTransaction(private val connection: PooledConnection) : DatabaseTransaction {
    override suspend fun execute(sql: String, arguments: List<Any?>) {
        query(sql, arguments)
    }

    override suspend fun query(sql: String, arguments: List<Any?>): List<List<Any?>> =
        connection.usePrepared(sql) { statement ->
            arguments.forEachIndexed { index, value -> statement.bind(index + 1, value) }
            buildList {
                while (statement.step()) add(List(statement.getColumnCount(), statement::value))
            }
        }
}

private fun SQLiteStatement.bind(index: Int, value: Any?) = when (value) {
    null -> bindNull(index)
    is Long -> bindLong(index, value)
    is Double -> bindDouble(index, value)
    else -> bindText(index, value as String)
}

private fun SQLiteStatement.value(index: Int): Any? = when (getColumnType(index)) {
    SQLITE_DATA_NULL -> null
    SQLITE_DATA_INTEGER -> getLong(index)
    SQLITE_DATA_FLOAT -> getDouble(index)
    else -> getText(index)
}
```

## Use it

Your entity is also the collection's row, and Room creates its table:

```kotlin file=Todo.kt
@Entity(tableName = "todos")
@Serializable
data class Todo(
    @PrimaryKey val id: String,
    val title: String,
    val completed: Boolean = false,
    val updatedAt: Long,
)

val todos = syncCollection<Todo>("todos", table = "todos")
```

Pass the adapter instead of a file. The bundled driver brings a SQLite that is new enough on every Android version:

```kotlin
val database = Room.databaseBuilder<AppDatabase>(context, "app.db")
    .setDriver(BundledSQLiteDriver())
    .build()

val client = SyncClient.open(RoomAdapter(database), listOf(todos), listOf(server))
```

Read with your DAOs. A DAO's `Flow` sees what sync brings, and so does a live query:

```kotlin
val live = client.liveQuery(todos) { database.todos().open() }
```

## Rules

`client.query` is only for the client's own database.

- **Create the tables first**, with your library's migrations. The client only creates its own, whose names start with `ez_sync_`.
- **Write synced tables through the client.** A change that you make with Room directly is saved, but never sent. Other tables are yours.
- **Do not drop tables to migrate**, as `fallbackToDestructiveMigration` does. The client would still count the lost rows as downloaded, and not ask for them again. Delete the whole file instead.
- **Use `runBlocking` for blocks that cannot suspend**, such as a `transaction { }` of SQLDelight: `transaction { runBlocking { work(...) } }`.

Each row costs a few calls between the engine and your library, so a large first download takes longer than in the client's own database.
