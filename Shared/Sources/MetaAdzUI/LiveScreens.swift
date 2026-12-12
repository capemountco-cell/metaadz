import Charts
import MetaAdzKit
import SwiftUI
import UserNotifications

// MARK: - Hourly card

/// Spend per hour (Meta) with the hours that had Stripe sales marked. Hours are in the site timezone;
/// the server assumes the ad account uses the same timezone.
struct HourlyCard: View {
    enum Day: String, CaseIterable, Identifiable {
        case today, yesterday
        var id: String { rawValue }
        var title: String { self == .today ? "Today" : "Yesterday" }
        var offset: Int { self == .today ? 0 : -1 }
    }

    @Environment(AppModel.self) private var app
    let siteId: String
    let timezone: String
    let level: String?
    let metaId: String?
    /// Inside a List section: no card background.
    let embedded: Bool

    init(siteId: String, timezone: String, level: String? = nil, metaId: String? = nil, embedded: Bool = false) {
        self.siteId = siteId
        self.timezone = timezone
        self.level = level
        self.metaId = metaId
        self.embedded = embedded
    }

    @State private var day: Day = .today
    @State private var state: LoadState<HourlyResponse> = .idle

    var body: some View {
        Group {
            if embedded { inner } else { inner.cardStyle() }
        }
        .task(id: "\(siteId)-\(day.rawValue)-\(metaId ?? "all")-\(app.refreshToken)") { await load() }
    }

    private var inner: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text("Hourly").font(.headline)
                Spacer()
                Picker("Day", selection: $day) {
                    ForEach(Day.allCases) { d in Text(d.title).tag(d) }
                }
                .pickerStyle(.segmented)
                .labelsHidden()
                .fixedSize()
            }
            switch state {
            case .idle, .loading:
                ProgressView().frame(maxWidth: .infinity, minHeight: 120)
            case .failed(let e):
                HStack {
                    Text(e.errorDescription ?? "Couldn't load hourly data.").font(.footnote).foregroundStyle(Theme.critical)
                    Spacer()
                    Button("Retry") { Task { await load() } }
                }
            case .loaded(let r):
                HourlyChart(r: r)
            }
        }
    }

    private func load() async {
        guard let api = app.api else { return }
        let date = Fmt.localDay(offsetDays: day.offset, timeZone: timezone)
        if state.value?.date != date { state = .loading }
        do {
            state = .loaded(try await api.hourly(siteId: siteId, date: date, level: metaId == nil ? nil : level, metaId: metaId))
        } catch is CancellationError {
        } catch let e as APIError {
            state = .failed(e)
        } catch {
            state = .failed(.network(error.localizedDescription))
        }
    }
}

struct HourlyChart: View {
    let r: HourlyResponse

    private func major(_ minor: Int) -> Double { Double(minor) / 100 }

    private var freshness: String {
        guard let f = r.insightsFetchedAt else { return "" }
        return " · spend updated " + Fmt.relative(f)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 16) {
                stat("Spend", Fmt.money(r.totals.spendCents, currency: r.currency))
                stat("Sales", Fmt.count(r.totals.stripePurchases))
                stat("Revenue", Fmt.money(r.totals.stripeRevenueCents, currency: r.currency))
                stat("Clicks", Fmt.count(r.totals.clicks))
            }
            .font(.caption)
            if r.hours.allSatisfy({ $0.spendCents == 0 && $0.stripePurchases == 0 && $0.stripeRevenueCents == 0 }) {
                Text("No spend or sales yet for \(Fmt.day(r.date)).").font(.footnote).foregroundStyle(.secondary).frame(minHeight: 80)
            } else {
                Chart {
                    ForEach(r.hours) { p in
                        BarMark(x: .value("Hour", p.hour), y: .value("Spend", major(p.spendCents)))
                            .foregroundStyle(Theme.meta.opacity(0.6))
                    }
                    ForEach(r.hours.filter { $0.stripePurchases > 0 }) { p in
                        PointMark(x: .value("Hour", p.hour), y: .value("Spend", major(p.spendCents)))
                            .foregroundStyle(Theme.stripe)
                            .symbolSize(90)
                            .annotation(position: .top) {
                                Text("\(p.stripePurchases)").font(.caption2.weight(.bold)).foregroundStyle(Theme.stripe)
                            }
                    }
                }
                .chartXScale(domain: -1...24)
                .chartXAxis {
                    AxisMarks(values: [0, 6, 12, 18, 23]) { v in
                        AxisGridLine()
                        AxisValueLabel {
                            if let h = v.as(Int.self) { Text(Fmt.hourLabel(h)) }
                        }
                    }
                }
                .chartYAxisLabel(r.currency.uppercased())
                .frame(height: 200)
                .accessibilityLabel("Ad spend by hour, with hours that had Stripe sales marked")
            }
            Text("Bars: ad spend (Meta). Dots: hours with Stripe sales, count above. Hours in \(r.timezone)\(freshness).")
                .font(.caption2).foregroundStyle(.secondary)
        }
    }

    private func stat(_ k: String, _ v: String) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(k).foregroundStyle(.secondary)
            Text(v).monospacedDigit()
        }
    }
}

// MARK: - Live sales card

/// Today's Stripe sales, refreshed every 15 seconds while the card is on screen. The polling loop runs
/// in `.task`, so SwiftUI cancels it when the view goes away.
struct LiveSalesCard: View {
    @Environment(AppModel.self) private var app
    let site: Site

    init(site: Site) { self.site = site }

    @State private var feed: LiveSalesResponse?
    @State private var errorText: String?
    /// Sale ids already seen (non-pending). nil until the first load, so opening the screen never notifies.
    @State private var seen: Set<String>?

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Label("Live sales", systemImage: "dot.radiowaves.left.and.right").font(.headline)
                Spacer()
                Text("Updates every 15 s").font(.caption2).foregroundStyle(.secondary)
            }
            if let f = feed {
                HStack(spacing: 24) {
                    VStack(alignment: .leading, spacing: 0) {
                        Text("Sales today").font(.caption).foregroundStyle(.secondary)
                        Text(Fmt.count(f.totals.count)).font(.title3.weight(.semibold).monospacedDigit()).foregroundStyle(Theme.navy)
                    }
                    VStack(alignment: .leading, spacing: 0) {
                        Text("Revenue today").font(.caption).foregroundStyle(.secondary)
                        Text(Fmt.money(f.totals.revenueCents, currency: f.currency)).font(.title3.weight(.semibold).monospacedDigit()).foregroundStyle(Theme.navy)
                    }
                }
                if f.sales.isEmpty {
                    Text("No sales yet today.").font(.footnote).foregroundStyle(.secondary)
                } else {
                    ForEach(f.sales.prefix(25)) { s in
                        LiveSaleRow(sale: s)
                        if s.id != f.sales.prefix(25).last?.id { Divider() }
                    }
                    if f.sales.count >= 100 {
                        Text("Showing the latest 100 sales.").font(.caption2).foregroundStyle(.secondary)
                    }
                }
            } else if let err = errorText {
                Text(err).font(.footnote).foregroundStyle(Theme.critical)
            } else {
                ProgressView().frame(maxWidth: .infinity)
            }
            if feed != nil, let err = errorText {
                Text(err).font(.caption2).foregroundStyle(Theme.warning)
            }
        }
        .cardStyle()
        .task(id: site.id) { await pollLoop() }
    }

    private func pollLoop() async {
        feed = nil
        seen = nil
        errorText = nil
        SaleNotifier.shared.requestAuthorizationIfNeeded()
        while !Task.isCancelled {
            await poll()
            do { try await Task.sleep(for: .seconds(15)) } catch { break }
        }
    }

    private func poll() async {
        guard let api = app.api else { return }
        do {
            let r = try await api.liveSales(siteId: site.id)
            if Task.isCancelled { return }
            let settled = r.sales.filter { $0.status != "pending" }
            if let known = seen {
                // Oldest first, and only a few at once so a burst doesn't flood the screen.
                let fresh = settled.filter { !known.contains($0.id) }.reversed()
                for s in fresh.prefix(3) { SaleNotifier.shared.notify(s) }
            }
            seen = (seen ?? []).union(settled.map(\.id))
            feed = r
            errorText = nil
        } catch is CancellationError {
        } catch {
            if !Task.isCancelled { errorText = error.localizedDescription }
        }
    }
}

struct LiveSaleRow: View {
    let sale: LiveSale

    var body: some View {
        HStack(alignment: .firstTextBaseline) {
            Text(Fmt.date(sale.paidAt)?.formatted(date: .omitted, time: .shortened) ?? "–")
                .font(.caption.monospacedDigit()).foregroundStyle(.secondary)
                .frame(minWidth: 64, alignment: .leading)
            VStack(alignment: .leading, spacing: 1) {
                Text(sale.adName ?? (sale.attributed ? "From an ad" : "Not from an ad"))
                    .font(.subheadline).lineLimit(1)
                    .foregroundStyle(sale.attributed ? Theme.navy : .secondary)
                if let c = sale.campaignName { Text(c).font(.caption2).foregroundStyle(.secondary).lineLimit(1) }
            }
            Spacer(minLength: 4)
            if sale.status != "paid" { StatusBadge(sale.status) }
            Text(Fmt.money(sale.amountCents, currency: sale.currency)).font(.subheadline.weight(.semibold).monospacedDigit())
        }
        .accessibilityElement(children: .combine)
    }
}

// MARK: - Local notifications

/// Posts a local notification when a new sale shows up while the app is open and polling.
/// Delivering sale alerts while the app is closed would need APNs push from the backend; that is not part of this.
final class SaleNotifier: NSObject, UNUserNotificationCenterDelegate, @unchecked Sendable {
    static let shared = SaleNotifier()
    private var asked = false

    /// Asks for permission once per launch (the system itself only ever shows the prompt once).
    func requestAuthorizationIfNeeded() {
        guard !asked else { return }
        asked = true
        let center = UNUserNotificationCenter.current()
        center.delegate = self
        center.requestAuthorization(options: [.alert, .sound]) { _, _ in }
    }

    func notify(_ sale: LiveSale) {
        let content = UNMutableNotificationContent()
        content.title = "MetaAdz"
        let source = sale.adName ?? (sale.attributed ? (sale.campaignName ?? "from an ad") : "not from an ad")
        content.body = "New sale · \(Fmt.money(sale.amountCents, currency: sale.currency)) · \(source)"
        content.sound = .default
        let request = UNNotificationRequest(identifier: "metaadz.sale.\(sale.id)", content: content, trigger: nil)
        UNUserNotificationCenter.current().add(request) { _ in }
    }

    /// Show the banner even though the app is in the foreground (that's when polling runs).
    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification, withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        completionHandler([.banner, .list, .sound])
    }
}
