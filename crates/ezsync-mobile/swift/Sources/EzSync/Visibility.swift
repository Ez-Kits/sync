#if os(iOS)
import UIKit

extension SyncClient {
    /// Sync while the app is on screen, and pause while it is in the background. Use this instead
    /// of ``start()`` and ``pause()``. It runs until its task is cancelled:
    ///
    /// ```swift
    /// ContentView().task { await client.syncWhileVisible() }
    /// ```
    @available(iOSApplicationExtension, unavailable)
    @MainActor
    public func syncWhileVisible() async {
        let center = NotificationCenter.default
        let shown = center.addObserver(
            forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main
        ) { [self] _ in start() }
        let hidden = center.addObserver(
            forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main
        ) { [self] _ in pause() }
        if UIApplication.shared.applicationState != .background { start() }
        while !Task.isCancelled { try? await Task.sleep(nanoseconds: 3_600_000_000_000) }
        center.removeObserver(shown)
        center.removeObserver(hidden)
        pause()
    }
}
#endif
