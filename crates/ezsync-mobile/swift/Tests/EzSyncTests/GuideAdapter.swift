// The adapter of docs/ios/own-server.md, to check that it compiles. Keep them the same.
import EzSync
import Foundation

#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

struct RestAdapter: SyncAdapter {
    let server: String  // such as "https://api.example.com"

    struct Page: Decodable {
        struct Change: Decodable { var id: String; var deleted: Bool; var data: Todo? }
        var changes: [Change]
        var cursor: String
    }

    func pull(_ stream: PullStream) async throws {
        var cursor = stream.checkpoints["todos"] ?? ""
        while true {
            let data = try await send(URLRequest(url: URL(string: "\(server)/sync/todos?since=\(cursor)")!))
            let page = try JSONDecoder().decode(Page.self, from: data)
            let changes = try page.changes.map { change in
                if let todo = change.data, !change.deleted { return try RemoteChange.save(todo) }
                return try RemoteChange.delete(Todo.self, key: change.id)
            }
            try stream.commit(changes, checkpoints: ["todos": page.cursor])
            stream.caughtUp()
            cursor = page.cursor
            try await Task.sleep(nanoseconds: 5_000_000_000)
        }
    }

    func push(_ batch: PushBatch) async throws {
        let events = batch.writes.map { write in
            """
            {"eventId":"\(write.id)","collection":"\(write.collection)","type":"\(write.kind)",\
            "id":\(write.keyJSON),"data":\(write.json ?? "null")}
            """
        }
        var request = URLRequest(url: URL(string: "\(server)/sync")!)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = Data("{\"events\":[\(events.joined(separator: ","))]}".utf8)
        _ = try await send(request)
    }

    private func send(_ request: URLRequest) async throws -> Data {
        let (data, response) = try await URLSession.shared.data(for: request)
        switch (response as? HTTPURLResponse)?.statusCode {
        case 200: return data
        case 403, 422: throw PushError.rejected(reason: "The server refused the change")
        default: throw URLError(.badServerResponse)
        }
    }
}
