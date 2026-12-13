import Foundation
import MetaAdzKit
#if canImport(WidgetKit)
import WidgetKit
#endif
#if canImport(UserNotifications)
import UserNotifications
#endif
#if canImport(ActivityKit) && os(iOS)
import ActivityKit
#endif

/// Which notifications the user wants (Alerts tab).
public enum NotifyPref: String, CaseIterable, Identifiable, Sendable {
    case liveActivity, everySale, adChanges, problems, nightly, hourly
    public var id: String { rawValue }
    public var title: String {
        switch self {
        case .liveActivity: return "Live profit on Lock Screen"
        case .everySale: return "Every sale"
        case .adChanges: return "Ad paused or switched on"
        case .problems: return "Problems"
        case .nightly: return "Nightly summary · 9 PM"
        case .hourly: return "Hourly check-in"
        }
    }
    public var subtitle: String {
        switch self {
        case .liveActivity: return "Live Activity, updates all day"
        case .everySale: return "Amount and which ad sold it"
        case .adChanges: return "What Hands-free did and why"
        case .problems: return "Daily limit hit, Meta or Stripe disconnected"
        case .nightly: return "Profit, best ad, what changed"
        case .hourly: return "Profit so far, every hour"
        }
    }
    public var defaultOn: Bool { self != .hourly }
    private var key: String { "metaadz.notify.\(rawValue)" }
    public var isOn: Bool {
        get { SharedStore.defaults.object(forKey: key) as? Bool ?? defaultOn }
        nonmutating set { SharedStore.defaults.set(newValue, forKey: key) }
    }
}

/// Keeps the Live Activity, widgets and notifications in step with the latest snapshot.
@MainActor
public enum LiveUpdater {
    private static let seenSalesKey = "metaadz.seenSaleIds"
    private static let seenAlertsKey = "metaadz.seenAlertIds"
    private static let lastHourlyKey = "metaadz.lastHourlyPing"
    private static let lastNightlyKey = "metaadz.lastNightlyDay"

    public static func requestNotificationPermission() {
        #if canImport(UserNotifications)
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge]) { _, _ in }
        #endif
    }

    /// Call after every fresh snapshot (foreground timer, pull to refresh, background refresh).
    public static func publish(_ snap: LiveSnapshot, alerts: [AlertItem], siteName: String) async {
        SharedStore.saveSnapshot(snap)
        #if canImport(WidgetKit)
        WidgetCenter.shared.reloadAllTimelines()
        #endif
        await updateActivity(snap, siteName: siteName)
        notifySales(snap)
        notifyAlerts(alerts)
        notifyScheduled(snap)
    }

    // MARK: Live Activity

    public static func updateActivity(_ snap: LiveSnapshot, siteName: String) async {
        #if canImport(ActivityKit) && os(iOS)
        let state = ProfitActivityAttributes.ContentState(snap)
        let content = ActivityContent(state: state, staleDate: Date().addingTimeInterval(45 * 60))
        let running = Activity<ProfitActivityAttributes>.activities
        guard NotifyPref.liveActivity.isOn else {
            for a in running { await a.end(content, dismissalPolicy: .immediate) }
            return
        }
        if let a = running.first(where: { $0.activityState == .active }) {
            await a.update(content)
            // Activities expire after ~8 h; start a fresh one before that.
            if Date().timeIntervalSince(startedAt) > 7 * 3600 {
                await a.end(content, dismissalPolicy: .immediate)
                start(content, siteName: siteName)
            }
        } else {
            for a in running { await a.end(content, dismissalPolicy: .immediate) }
            start(content, siteName: siteName)
        }
        #endif
    }

    #if canImport(ActivityKit) && os(iOS)
    private static var startedAt: Date {
        get { SharedStore.defaults.object(forKey: "metaadz.activityStarted") as? Date ?? Date() }
        set { SharedStore.defaults.set(newValue, forKey: "metaadz.activityStarted") }
    }

    private static func start(_ content: ActivityContent<ProfitActivityAttributes.ContentState>, siteName: String) {
        guard ActivityAuthorizationInfo().areActivitiesEnabled else { return }
        do {
            _ = try Activity.request(attributes: ProfitActivityAttributes(siteName: siteName), content: content, pushType: nil)
            startedAt = Date()
        } catch {
            // Not allowed right now (e.g. in the background); the next foreground refresh starts it.
        }
    }
    #endif

    // MARK: Notifications

    private static func post(id: String, title: String, body: String) {
        #if canImport(UserNotifications)
        let c = UNMutableNotificationContent()
        c.title = title
        c.body = body
        c.sound = .default
        c.threadIdentifier = "metaadz"
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: id, content: c, trigger: nil))
        #endif
    }

    private static func seen(_ key: String) -> Set<String>? {
        (SharedStore.defaults.array(forKey: key) as? [String]).map(Set.init)
    }

    private static func notifySales(_ snap: LiveSnapshot) {
        let ids = snap.recentSales.map(\.id)
        guard let old = seen(seenSalesKey) else {
            // First run: remember what's there, don't replay the day.
            SharedStore.defaults.set(ids, forKey: seenSalesKey)
            return
        }
        let fresh = snap.recentSales.filter { !old.contains($0.id) }
        if NotifyPref.everySale.isOn {
            for s in fresh.reversed() {
                let from = s.adName.map { " from “\($0)”" } ?? ""
                post(id: "sale-\(s.id)", title: "New sale · \(Money.format(s.amountCents, currency: snap.currency))\(from)",
                     body: "Today is now \(Money.format(snap.profitCents, currency: snap.currency, signed: true)) after ads · \(snap.sales) sales.")
            }
        }
        SharedStore.defaults.set(Array(Array(old.union(ids)).suffix(300)), forKey: seenSalesKey)
    }

    private static func notifyAlerts(_ alerts: [AlertItem]) {
        let ids = alerts.map(\.id)
        guard let old = seen(seenAlertsKey) else {
            SharedStore.defaults.set(ids, forKey: seenAlertsKey)
            return
        }
        for a in alerts where !old.contains(a.id) && a.acknowledgedAt == nil {
            let isAdChange = ["ad_live", "action_executed", "approval_needed"].contains(a.kind) || a.title.lowercased().contains("paus")
            let wanted = isAdChange ? NotifyPref.adChanges.isOn : (a.severity == "info" ? NotifyPref.adChanges.isOn : NotifyPref.problems.isOn)
            if wanted { post(id: "alert-\(a.id)", title: a.title, body: a.body ?? "") }
        }
        SharedStore.defaults.set(Array(Array(old.union(ids)).suffix(300)), forKey: seenAlertsKey)
    }

    private static func notifyScheduled(_ snap: LiveSnapshot) {
        let now = Date()
        let cal = Calendar.current
        let money = { (c: Int) in Money.format(c, currency: snap.currency, signed: true) }
        if NotifyPref.hourly.isOn {
            let last = SharedStore.defaults.object(forKey: lastHourlyKey) as? Date ?? .distantPast
            if now.timeIntervalSince(last) >= 3600 {
                SharedStore.defaults.set(now, forKey: lastHourlyKey)
                post(id: "hourly-\(Int(now.timeIntervalSince1970))", title: "Profit so far: \(money(snap.profitCents))",
                     body: "\(snap.sales) sales · \(Money.format(snap.spendCents, currency: snap.currency)) on ads · \(snap.adsOn) ads on")
            }
        }
        if NotifyPref.nightly.isOn, cal.component(.hour, from: now) >= 21 {
            let day = Fmt.isoDay(now)
            if SharedStore.defaults.string(forKey: lastNightlyKey) != day {
                SharedStore.defaults.set(day, forKey: lastNightlyKey)
                let best = snap.ads.filter { $0.sales > 0 }.max { $0.sales < $1.sales }
                post(id: "nightly-\(day)", title: "Today: \(money(snap.profitCents)) after ads",
                     body: "\(snap.sales) sales, \(Money.format(snap.spendCents, currency: snap.currency)) spent." + (best.map { " Best ad: “\($0.name)” (\($0.sales) sales)." } ?? ""))
            }
        }
    }
}
