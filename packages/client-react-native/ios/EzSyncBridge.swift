import EzSyncFFI
import Foundation

/// The engine for `EzSyncModule`, since Objective-C cannot use it directly.
@objc(EzSyncBridge)
public final class EzSyncBridge: NSObject {
    private let bridge: Bridge

    /// Databases go where the Swift library puts them, in the app's Application Support folder.
    ///
    /// - Parameter onMessage: Gets each message of the engine, on the engine's thread.
    @objc public init(onMessage: @escaping @Sendable (String) -> Void) {
        do {
            let folder = try FileManager.default.url(
                for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
            bridge = try Bridge(folder: folder.path, listener: Listener(send: onMessage))
        } catch {
            fatalError("EzSync could not start: \(error)")
        }
    }

    @objc public func send(_ message: String) {
        bridge.send(message: message)
    }

    /// Closes the databases. No message comes after this returns.
    @objc public func shutdown() {
        bridge.shutdown()
    }
}

private final class Listener: BridgeListener {
    private let send: @Sendable (String) -> Void

    init(send: @escaping @Sendable (String) -> Void) {
        self.send = send
    }

    func onMessage(message: String) {
        send(message)
    }
}
