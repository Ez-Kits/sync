// The adapter of docs/android/own-database.md, which imports from this package. Keep them the same.
package org.ezkits.sync

import androidx.room3.PooledConnection
import androidx.room3.RoomDatabase
import androidx.room3.immediateTransaction
import androidx.room3.useWriterConnection
import androidx.sqlite.SQLITE_DATA_FLOAT
import androidx.sqlite.SQLITE_DATA_INTEGER
import androidx.sqlite.SQLITE_DATA_NULL
import androidx.sqlite.SQLiteStatement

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
