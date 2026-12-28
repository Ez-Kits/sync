import EzSync
import SwiftUI

struct TodoList: View {
    let client: SyncClient
    @State private var todos: [Todo] = []
    @State private var waiting = 0
    @State private var title = ""
    @State private var problem: String?

    var body: some View {
        List {
            Section {
                TextField("New todo", text: $title).onSubmit(add)
            } footer: {
                Text(problem ?? (waiting == 0 ? "Everything is synced" : "\(waiting) waiting to sync"))
            }
            ForEach(todos) { todo in
                Button {
                    var changed = todo
                    changed.completed.toggle()
                    changed.updatedAt = Todo.now()
                    save { [changed] in try await client.update(changed) }
                } label: {
                    Label(todo.title, systemImage: todo.completed ? "checkmark.circle.fill" : "circle")
                }
            }
            .onDelete { rows in
                let removed = rows.map { todos[$0] }
                save { try await client.write { for todo in removed { try $0.delete(todo) } } }
            }
        }
        .task {
            do {
                for try await rows in client.observe(Todo.self) {
                    todos = rows.sorted { $0.updatedAt > $1.updatedAt }
                }
            } catch { problem = error.localizedDescription }
        }
        .task {
            do {
                for try await count in client.pendingWrites { waiting = count }
            } catch { problem = error.localizedDescription }
        }
    }

    private func add() {
        guard !title.isEmpty else { return }
        let todo = Todo(title: title)
        title = ""
        save { try await client.insert(todo) }
    }

    private func save(_ write: @escaping @Sendable () async throws -> Void) {
        Task {
            do { try await write() } catch { problem = error.localizedDescription }
        }
    }
}
