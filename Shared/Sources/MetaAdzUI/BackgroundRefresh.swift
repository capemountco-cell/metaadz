#if os(iOS)
import BackgroundTasks
import Foundation
import MetaAdzKit

/// Refreshes the Live Activity, widgets and notifications while the app is in the background.
/// iOS decides how often this runs (usually every 15–60 min, more when the app is used a lot).
public enum BackgroundRefresh {
    public static let taskId = "org.ourchristmasstory.metaadz.refresh"

    public static func register() {
        BGTaskScheduler.shared.register(forTaskWithIdentifier: taskId, using: nil) { task in
            guard let task = task as? BGAppRefreshTask else { return }
            schedule()
            let work = Task { @MainActor in
                await runOnce()
                task.setTaskCompleted(success: true)
            }
            task.expirationHandler = { work.cancel() }
        }
    }

    public static func schedule() {
        let req = BGAppRefreshTaskRequest(identifier: taskId)
        req.earliestBeginDate = Date().addingTimeInterval(15 * 60)
        try? BGTaskScheduler.shared.submit(req)
    }

    @MainActor
    public static func runOnce() async {
        guard let loaded = SharedStore.loadConfig(), let siteId = loaded.1 else { return }
        let cfg = loaded.0
        let api = APIClient(config: cfg, auth: AuthService(config: cfg))
        guard let snap = try? await api.liveSnapshot(siteId: siteId) else { return }
        let alerts = (try? await api.alerts()) ?? []
        await LiveUpdater.publish(snap, alerts: alerts, siteName: "MetaAdz")
    }
}
#endif
