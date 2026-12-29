package org.ezkits.sync

import androidx.room3.Dao
import androidx.room3.Database
import androidx.room3.Entity
import androidx.room3.PrimaryKey
import androidx.room3.Query
import androidx.room3.Room
import androidx.room3.RoomDatabase
import androidx.sqlite.driver.bundled.BundledSQLiteDriver
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.Serializable
import org.junit.Test
import org.junit.runner.RunWith
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith

@Entity(tableName = "todos")
@Serializable
data class Todo(@PrimaryKey val id: String, val title: String, val done: Boolean = false, val hours: Double? = null)

@Dao
interface TodoDao {
    @Query("SELECT * FROM todos WHERE NOT done ORDER BY title")
    fun watchOpen(): Flow<List<Todo>>

    @Query("SELECT * FROM todos ORDER BY id")
    suspend fun all(): List<Todo>
}

@Database(entities = [Todo::class], version = 1, exportSchema = false)
abstract class AppDatabase : RoomDatabase() {
    abstract fun todos(): TodoDao
}

/** The client inside a Room database. */
@RunWith(AndroidJUnit4::class)
class RoomTest {
    private val context = InstrumentationRegistry.getInstrumentation().targetContext
    private val todos = syncCollection<Todo>("todos", table = "todos")

    private fun open() = Room.databaseBuilder<AppDatabase>(context, "room-test.db")
        .setDriver(BundledSQLiteDriver())
        .build()

    @Test
    fun keepsItsDataInTheAppsDatabase() = runBlocking {
        withTimeout(60_000) {
            context.deleteDatabase("room-test.db")
            var database = open()
            var client = SyncClient.open(RoomAdapter(database), listOf(todos))
            val milk = Todo("1", "Milk", hours = 1.5)
            client.collection(todos).insert(milk)
            assertEquals(listOf(milk), database.todos().all())
            assertEquals(milk, client.collection(todos).get("1"))

            // Room's own flow, and a live query of the client.
            val flow = database.todos().watchOpen()
            assertEquals(1, flow.first().size)
            val watched = async { flow.first { it.size == 2 } }
            val live = async { client.liveQuery(todos) { database.todos().all() }.first { it.size == 2 } }
            val bread = Todo("2", "Bread")
            client.collection(todos).insert(bread)
            assertEquals(listOf(bread, milk), watched.await())
            assertEquals(listOf(milk, bread), live.await())

            // One write fails: nothing of the transaction stays.
            assertFailsWith<SyncException> {
                client.write {
                    insert(todos, Todo("3", "Eggs"))
                    insert(syncCollection<Note>("todos"), Note("4"))
                }
            }
            assertEquals(2, database.todos().all().size)
            client.close()
            database.close()

            // Room accepts the file with the client's tables in it, and the writes still wait.
            database = open()
            client = SyncClient.open(RoomAdapter(database), listOf(todos))
            assertEquals(2, database.todos().all().size)
            assertEquals(2, client.pendingWrites.first())
            client.close()
            database.close()
        }
    }
}

/** Without the title that the table needs. */
@Serializable
data class Note(val id: String)
