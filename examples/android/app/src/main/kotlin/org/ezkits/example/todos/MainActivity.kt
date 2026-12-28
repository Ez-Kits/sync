package org.ezkits.example.todos

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.launch
import org.ezkits.sync.SyncClient
import java.util.UUID

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        val app = application as TodosApp
        setContent {
            MaterialTheme {
                val client by produceState<SyncClient?>(null) { value = app.client.await() }
                client?.let { TodoList(it) }
            }
        }
    }
}

@Composable
fun TodoList(client: SyncClient) {
    val rows = remember(client) { client.collection(todos) }
    val list by remember(rows) { rows.observe() }.collectAsStateWithLifecycle(emptyList())
    val waiting by client.pendingWrites.collectAsStateWithLifecycle(0)
    val scope = rememberCoroutineScope()
    var title by remember { mutableStateOf("") }
    val now = { System.currentTimeMillis() }

    Column(Modifier.safeDrawingPadding().padding(16.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            OutlinedTextField(title, { title = it }, Modifier.weight(1f), label = { Text("New todo") })
            Button(
                onClick = {
                    val todo = Todo(UUID.randomUUID().toString(), title, updatedAt = now())
                    title = ""
                    scope.launch { rows.insert(todo) }
                },
                Modifier.padding(start = 8.dp),
                enabled = title.isNotBlank(),
            ) { Text("Add") }
        }
        Text(if (waiting == 0L) "Everything is synced" else "$waiting waiting to sync", Modifier.padding(vertical = 8.dp))
        LazyColumn {
            items(list.sortedByDescending { it.updatedAt }, key = { it.id }) { todo ->
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Checkbox(
                        todo.completed,
                        { scope.launch { rows.update(todo.copy(completed = it, updatedAt = now())) } },
                    )
                    Text(todo.title, Modifier.weight(1f))
                    TextButton({ scope.launch { rows.delete(todo) } }) { Text("Delete") }
                }
            }
        }
    }
}
