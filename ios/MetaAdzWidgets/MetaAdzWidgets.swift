import ActivityKit
import MetaAdzKit
import SwiftUI
import WidgetKit

// MARK: - Data

struct SnapshotEntry: TimelineEntry {
    let date: Date
    let snap: LiveSnapshot
    let isPlaceholder: Bool
}

struct SnapshotProvider: TimelineProvider {
    func placeholder(in context: Context) -> SnapshotEntry {
        SnapshotEntry(date: Date(), snap: .placeholder, isPlaceholder: true)
    }

    func getSnapshot(in context: Context, completion: @escaping (SnapshotEntry) -> Void) {
        completion(SnapshotEntry(date: Date(), snap: SharedStore.loadSnapshot() ?? .placeholder, isPlaceholder: SharedStore.loadSnapshot() == nil))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<SnapshotEntry>) -> Void) {
        Task {
            var snap = SharedStore.loadSnapshot()
            // Fetch fresh numbers ourselves so widgets stay current even when the app isn't running.
            if let loaded = SharedStore.loadConfig(), let siteId = loaded.1 {
                let api = APIClient(config: loaded.0, auth: AuthService(config: loaded.0))
                if let fresh = try? await api.liveSnapshot(siteId: siteId) {
                    snap = fresh
                    SharedStore.saveSnapshot(fresh)
                }
            }
            let entry = SnapshotEntry(date: Date(), snap: snap ?? .placeholder, isPlaceholder: snap == nil)
            completion(Timeline(entries: [entry], policy: .after(Date().addingTimeInterval(10 * 60))))
        }
    }
}

// MARK: - Look

enum W {
    static let green = Color(red: 0.494, green: 0.886, blue: 0.627)
    static let greenInk = Color(red: 0.043, green: 0.227, blue: 0.114)
    static let amber = Color(red: 0.961, green: 0.784, blue: 0.294)
    static let amberInk = Color(red: 0.227, green: 0.165, blue: 0)
    static let coral = Color(red: 0.941, green: 0.541, blue: 0.424)
    static let blue = Color(red: 0.620, green: 0.773, blue: 1.0)
    static let muted = Color(red: 0.769, green: 0.784, blue: 0.816)

    static func profitColor(_ c: Int) -> Color { c < 0 ? coral : green }
}

struct Tag: View {
    let text: String
    var fg: Color = W.greenInk
    var bg: Color = W.green
    var body: some View {
        Text(text.uppercased()).font(.system(size: 10, weight: .heavy)).tracking(1)
            .padding(.horizontal, 7).padding(.vertical, 3)
            .foregroundStyle(fg).background(bg, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
    }
}

func money(_ c: Int, _ cur: String, signed: Bool = false, whole: Bool = false) -> String {
    Money.format(c, currency: cur, signed: signed, whole: whole)
}

// MARK: - Profit widget (Home Screen + Lock Screen)

struct ProfitWidgetView: View {
    @Environment(\.widgetFamily) private var family
    let entry: SnapshotEntry

    var body: some View {
        let s = entry.snap
        switch family {
        case .accessoryCircular:
            VStack(spacing: 0) {
                Text("PROFIT").font(.system(size: 9, weight: .bold))
                Text(money(s.profitCents, s.currency, signed: true, whole: true)).font(.system(size: 14, weight: .heavy)).minimumScaleFactor(0.5)
            }
            .widgetAccentable()
            .containerBackground(for: .widget) { AccessoryWidgetBackground() }
        case .accessoryRectangular:
            VStack(alignment: .leading, spacing: 1) {
                Text("PROFIT · TODAY").font(.system(size: 11, weight: .bold))
                Text(money(s.profitCents, s.currency, signed: true)).font(.system(size: 20, weight: .heavy)).minimumScaleFactor(0.6)
                Text("\(s.sales) sales · \(money(s.spendCents, s.currency, whole: true)) ads").font(.system(size: 11))
            }
            .containerBackground(for: .widget) { Color.clear }
        case .accessoryInline:
            Text("\(money(s.profitCents, s.currency, signed: true, whole: true)) today · \(s.sales) sales")
                .containerBackground(for: .widget) { Color.clear }
        case .systemMedium:
            medium(s)
        case .systemLarge:
            large(s)
        default:
            small(s)
        }
    }

    private func small(_ s: LiveSnapshot) -> some View {
        VStack(alignment: .leading) {
            Tag(text: "Profit today", fg: s.profitCents < 0 ? .black : W.greenInk, bg: W.profitColor(s.profitCents))
            Spacer()
            Text(money(s.profitCents, s.currency, signed: true, whole: true))
                .font(.system(size: 34, weight: .heavy)).foregroundStyle(W.profitColor(s.profitCents)).minimumScaleFactor(0.5).lineLimit(1)
            Spacer()
            HStack { Text("\(s.sales) sales"); Spacer(); Text("\(money(s.spendCents, s.currency, whole: true)) ads") }
                .font(.system(size: 12)).foregroundStyle(W.muted)
        }
        .foregroundStyle(.white)
        .containerBackground(for: .widget) { Color.black }
    }

    private func medium(_ s: LiveSnapshot) -> some View {
        let nowHour = Calendar.current.component(.hour, from: Date())
        let from = max(0, nowHour - 11)
        let peak = max(1, (s.hourlySpendCents + s.hourlyRevenueCents).max() ?? 1)
        return VStack(alignment: .leading) {
            HStack {
                Tag(text: "Profit · Today", fg: s.profitCents < 0 ? .black : W.greenInk, bg: W.profitColor(s.profitCents))
                Spacer()
                Text("updated \(s.updatedAt.formatted(date: .omitted, time: .shortened))").font(.system(size: 12)).foregroundStyle(W.muted)
            }
            Spacer()
            HStack(alignment: .bottom) {
                Text(money(s.profitCents, s.currency, signed: true))
                    .font(.system(size: 36, weight: .heavy)).foregroundStyle(W.profitColor(s.profitCents)).minimumScaleFactor(0.5).lineLimit(1)
                Spacer()
                HStack(alignment: .bottom, spacing: 3) {
                    ForEach(from...nowHour, id: \.self) { h in
                        let v = s.hourlyRevenueCents[h] - s.hourlySpendCents[h]
                        RoundedRectangle(cornerRadius: 2)
                            .fill(v >= 0 ? W.green : Color(white: 0.3))
                            .frame(width: 6, height: max(3, CGFloat(abs(v)) / CGFloat(peak) * 38))
                    }
                }
                .frame(height: 40, alignment: .bottom)
            }
            Spacer()
            HStack {
                Text("\(s.sales) sales · \(money(s.revenueCents, s.currency, whole: true))")
                Spacer()
                Text("\(money(s.spendCents, s.currency, whole: true)) ads" + (s.perSaleCents.map { " · \(money($0, s.currency, whole: true))/sale" } ?? ""))
            }
            .font(.system(size: 13)).foregroundStyle(W.muted)
        }
        .foregroundStyle(.white)
        .containerBackground(for: .widget) { Color.black }
    }

    private func large(_ s: LiveSnapshot) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text("Your ads right now").font(.system(size: 15, weight: .heavy))
                Spacer()
                Text(money(s.profitCents, s.currency, signed: true)).font(.system(size: 13, weight: .bold)).foregroundStyle(W.profitColor(s.profitCents))
            }
            if s.ads.isEmpty {
                Spacer()
                Text("No ads running yet.").font(.system(size: 14)).foregroundStyle(W.muted)
            }
            ForEach(s.ads.prefix(6)) { ad in
                HStack {
                    Circle().fill(dot(ad)).frame(width: 8, height: 8)
                    Text(ad.name).font(.system(size: 14, weight: .semibold)).lineLimit(1)
                    Spacer()
                    Text(stat(ad, s.currency)).font(.system(size: 13)).foregroundStyle(ad.status == "ACTIVE" ? W.muted : W.amber)
                }
                Divider().overlay(Color(white: 0.15))
            }
            Spacer(minLength: 0)
            HStack { Text("\(s.sales) sales · \(money(s.spendCents, s.currency, whole: true)) ads"); Spacer(); Text("updated \(s.updatedAt.formatted(date: .omitted, time: .shortened))") }
                .font(.system(size: 12)).foregroundStyle(W.muted)
        }
        .foregroundStyle(.white)
        .containerBackground(for: .widget) { Color.black }
    }

    private func dot(_ ad: LiveSnapshot.AdRow) -> Color {
        if ad.status != "ACTIVE" { return W.amber }
        return ad.verdict == "learning" ? W.blue : ad.verdict == "losing" ? W.coral : W.green
    }

    private func stat(_ ad: LiveSnapshot.AdRow, _ cur: String) -> String {
        if ad.status != "ACTIVE" { return "paused" }
        if ad.sales > 0 { return "\(ad.sales) sale\(ad.sales == 1 ? "" : "s") · \(money(ad.spendCents / ad.sales, cur, whole: true)) each" }
        return ad.verdict == "learning" ? "learning" : "\(money(ad.spendCents, cur)) · no sales"
    }
}

struct ProfitWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "MetaAdzProfit", provider: SnapshotProvider()) { ProfitWidgetView(entry: $0) }
            .configurationDisplayName("Profit today")
            .description("Today's profit after ad spend, live.")
            .supportedFamilies([.systemSmall, .systemMedium, .systemLarge, .accessoryCircular, .accessoryRectangular, .accessoryInline])
    }
}

struct LastSaleView: View {
    let entry: SnapshotEntry
    var body: some View {
        let s = entry.snap
        VStack(alignment: .leading) {
            Tag(text: "Last sale", fg: W.amberInk, bg: W.amber)
            Spacer()
            if let sale = s.lastSale {
                Text(money(sale.amountCents, s.currency)).font(.system(size: 30, weight: .heavy)).minimumScaleFactor(0.5)
                Text((sale.adName.map { "“\($0)” · " } ?? "") + sale.paidAt.formatted(date: .omitted, time: .shortened))
                    .font(.system(size: 12)).foregroundStyle(W.muted).lineLimit(2)
            } else {
                Text("No sales yet today").font(.system(size: 15, weight: .bold))
            }
            Spacer()
            Text(s.handsFree ? "● Hands-free on" : "Hands-free off").font(.system(size: 12, weight: .bold))
                .foregroundStyle(s.handsFree ? W.green : W.muted)
        }
        .foregroundStyle(.white)
        .containerBackground(for: .widget) { Color.black }
    }
}

struct LastSaleWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "MetaAdzLastSale", provider: SnapshotProvider()) { LastSaleView(entry: $0) }
            .configurationDisplayName("Last sale")
            .description("Your latest sale and which ad made it.")
            .supportedFamilies([.systemSmall])
    }
}

// MARK: - Live Activity (Lock Screen + Dynamic Island)

struct ProfitLiveActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: ProfitActivityAttributes.self) { ctx in
            LockScreenProfitView(state: ctx.state)
                .activityBackgroundTint(Color.black)
                .activitySystemActionForegroundColor(.white)
        } dynamicIsland: { ctx in
            let st = ctx.state
            return DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Profit today").font(.caption2).foregroundStyle(W.muted)
                        Text(money(st.profitCents, st.currency, signed: true)).font(.title3.weight(.heavy)).foregroundStyle(W.profitColor(st.profitCents))
                    }
                }
                DynamicIslandExpandedRegion(.trailing) {
                    VStack(alignment: .trailing, spacing: 2) {
                        Text("Ad spend").font(.caption2).foregroundStyle(W.muted)
                        Text(money(st.spendCents, st.currency)).font(.title3.weight(.heavy))
                    }
                }
                DynamicIslandExpandedRegion(.bottom) {
                    Text("\(st.sales) sales · \(st.adsOn) ads on" + (st.lastSaleCents.map { " · last \(money($0, st.currency))" } ?? ""))
                        .font(.caption).foregroundStyle(W.muted)
                }
            } compactLeading: {
                Image(systemName: "dollarsign.circle.fill").foregroundStyle(W.green)
            } compactTrailing: {
                Text(money(st.profitCents, st.currency, signed: true, whole: true)).font(.caption.weight(.heavy)).foregroundStyle(W.profitColor(st.profitCents))
            } minimal: {
                Text(money(st.profitCents, st.currency, whole: true)).font(.caption2.weight(.heavy)).foregroundStyle(W.profitColor(st.profitCents)).minimumScaleFactor(0.5)
            }
        }
    }
}

struct LockScreenProfitView: View {
    let state: ProfitActivityAttributes.ContentState
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Tag(text: "Profit · Today", fg: state.profitCents < 0 ? .black : W.greenInk, bg: W.profitColor(state.profitCents))
                Spacer()
                Text("\(state.sales) sales · \(state.adsOn) ads on").font(.system(size: 14)).foregroundStyle(W.muted)
            }
            HStack(alignment: .bottom) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("After ad spend").font(.system(size: 14)).foregroundStyle(W.muted)
                    Text(money(state.profitCents, state.currency, signed: true))
                        .font(.system(size: 44, weight: .heavy)).foregroundStyle(W.profitColor(state.profitCents)).minimumScaleFactor(0.5).lineLimit(1)
                }
                Spacer()
                VStack(alignment: .trailing, spacing: 2) {
                    Text("Ad spend").font(.system(size: 14)).foregroundStyle(W.muted)
                    Text(money(state.spendCents, state.currency)).font(.system(size: 26, weight: .heavy))
                }
            }
            HStack {
                Text(state.perSaleCents.map { "\(money($0, state.currency)) per sale · goal \(money(state.goalCents, state.currency, whole: true))" }
                     ?? (state.lastSaleAd.map { "Last: “\($0)”" } ?? "No sales yet today"))
                Spacer()
                Text("updated \(state.updatedAt.formatted(date: .omitted, time: .shortened))")
            }
            .font(.system(size: 13)).foregroundStyle(W.muted)
        }
        .foregroundStyle(.white)
        .padding(18)
    }
}

@main
struct MetaAdzWidgetBundle: WidgetBundle {
    var body: some Widget {
        ProfitWidget()
        LastSaleWidget()
        ProfitLiveActivity()
    }
}
