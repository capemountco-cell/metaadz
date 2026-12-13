import MetaAdzKit
import SwiftUI

/// Dark, glanceable palette shared by the new Today / Ads / Alerts tabs (matches the widgets).
public enum Live {
    public static let bg = Color(red: 0.043, green: 0.043, blue: 0.051)
    public static let card = Color(red: 0.086, green: 0.090, blue: 0.106)
    public static let line = Color(red: 0.122, green: 0.129, blue: 0.149)
    public static let green = Color(red: 0.494, green: 0.886, blue: 0.627)
    public static let greenInk = Color(red: 0.043, green: 0.227, blue: 0.114)
    public static let greenSoft = Color(red: 0.114, green: 0.231, blue: 0.165)
    public static let amber = Color(red: 0.961, green: 0.784, blue: 0.294)
    public static let amberSoft = Color(red: 0.227, green: 0.184, blue: 0.063)
    public static let coral = Color(red: 0.941, green: 0.541, blue: 0.424)
    public static let blue = Color(red: 0.620, green: 0.773, blue: 1.0)
    public static let blueSoft = Color(red: 0.094, green: 0.153, blue: 0.239)
    public static let muted = Color(red: 0.663, green: 0.678, blue: 0.714)
    public static let switchOn = Color(red: 0.204, green: 0.780, blue: 0.416)
}

struct Badge: View {
    let text: String
    var fg: Color = Live.greenInk
    var bg: Color = Live.green
    var body: some View {
        Text(text.uppercased())
            .font(.system(size: 11, weight: .heavy)).tracking(1.1)
            .padding(.horizontal, 8).padding(.vertical, 4)
            .foregroundStyle(fg).background(bg, in: RoundedRectangle(cornerRadius: 7, style: .continuous))
    }
}

struct LiveDot: View {
    var color: Color = Live.green
    @State private var pulse = false
    var body: some View {
        Circle().fill(color).frame(width: 8, height: 8)
            .opacity(pulse ? 0.35 : 1)
            .animation(.easeInOut(duration: 1).repeatForever(autoreverses: true), value: pulse)
            .onAppear { pulse = true }
    }
}

/// Gear button that opens the full toolset (settings, rules, campaigns, conversions, creatives, audit).
struct ToolsButton: View {
    @State private var open = false
    var body: some View {
        Button { open = true } label: { Image(systemName: "gearshape").font(.system(size: 17, weight: .semibold)) }
            .accessibilityLabel("Settings and tools")
            .sheet(isPresented: $open) { ToolsSheet() }
    }
}

struct ToolsSheet: View {
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        NavigationStack {
            List {
                Section {
                    NavigationLink { SettingsScreen() } label: { Label("Settings & connections", systemImage: "slider.horizontal.3") }
                    NavigationLink { AutomationScreen() } label: { Label("Autopilot rules", systemImage: "gearshape.2") }
                }
                Section("Details") {
                    NavigationLink { CampaignsScreen() } label: { Label("Campaigns", systemImage: "megaphone") }
                    NavigationLink { ConversionsScreen() } label: { Label("Sales from Stripe", systemImage: "creditcard") }
                    NavigationLink { CreativesScreen() } label: { Label("Ad copy", systemImage: "text.below.photo") }
                    NavigationLink { AdDraftsScreen() } label: { Label("Ad drafts", systemImage: "rectangle.stack.badge.plus") }
                    NavigationLink { OverviewScreen() } label: { Label("Reports", systemImage: "chart.xyaxis.line") }
                    NavigationLink { AuditLogScreen() } label: { Label("Activity log", systemImage: "list.bullet.rectangle") }
                }
            }
            .navigationTitle("Settings")
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
    }
}

private func ago(_ d: Date) -> String {
    let s = Int(Date().timeIntervalSince(d))
    if s < 45 { return "just now" }
    if s < 3600 { return "\(s / 60) min ago" }
    return d.formatted(date: .omitted, time: .shortened)
}

// MARK: - Today

public struct TodayScreen: View {
    @Environment(AppModel.self) private var app
    @Environment(\.scenePhase) private var scenePhase
    public init() {}

    public var body: some View {
        let s = app.live ?? .placeholder
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                header(s)
                hero(s)
                HStack(spacing: 10) {
                    tile("Sales", "\(s.sales)")
                    tile("Ad spend", Money.format(s.spendCents, currency: s.currency, whole: true))
                    tile("Per sale", s.perSaleCents.map { Money.format($0, currency: s.currency, whole: true) } ?? "—",
                         note: "goal \(Money.format(s.goalCents, currency: s.currency, whole: true))",
                         noteColor: (s.perSaleCents ?? 0) <= s.goalCents ? Live.green : Live.coral)
                }
                hourly(s)
                feed(s)
                if let err = app.liveError {
                    Text(err).font(.footnote).foregroundStyle(Live.coral)
                }
            }
            .padding(.horizontal, 16).padding(.bottom, 24)
        }
        .background(Live.bg)
        .refreshable { await app.refreshLive() }
        .task(id: app.refreshToken) {
            // Auto-load: refresh now, then every minute while the tab is open.
            while !Task.isCancelled {
                await app.refreshLive()
                try? await Task.sleep(for: .seconds(60))
            }
        }
        .onChange(of: scenePhase) { _, p in if p == .active { Task { await app.refreshLive() } } }
        .toolbar { ToolbarItem(placement: .primaryAction) { ToolsButton() } }
        .navigationTitle("Today")
    }

    private func header(_ s: LiveSnapshot) -> some View {
        HStack {
            HStack(spacing: 6) {
                LiveDot(color: app.liveError == nil ? Live.green : Live.coral)
                Text(app.isRefreshingLive ? "Live · updating…" : "Live · updated \(ago(s.updatedAt))")
                    .font(.footnote).foregroundStyle(Live.muted)
            }
            Spacer()
            Button { Task { await app.setHandsFree(!app.handsFree) } } label: {
                HStack(spacing: 6) {
                    Circle().fill(app.handsFree ? Live.green : Live.muted).frame(width: 8, height: 8)
                    Text(app.handsFree ? "Hands-free on" : "Hands-free off").font(.footnote.weight(.bold))
                }
                .padding(.horizontal, 12).frame(minHeight: 36)
                .foregroundStyle(app.handsFree ? Live.green : Live.muted)
                .background(app.handsFree ? Live.greenSoft : Live.card, in: Capsule())
            }
            .buttonStyle(.plain)
        }
    }

    private func hero(_ s: LiveSnapshot) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Badge(text: "Profit · Today", fg: s.profitCents < 0 ? .black : Live.greenInk, bg: s.profitCents < 0 ? Live.coral : Live.green)
            Text(Money.format(s.profitCents, currency: s.currency, signed: true))
                .font(.system(size: 52, weight: .heavy)).monospacedDigit()
                .foregroundStyle(s.profitCents < 0 ? Live.coral : Live.green)
                .minimumScaleFactor(0.6).lineLimit(1)
            Text("\(Money.format(s.revenueCents, currency: s.currency)) in sales − \(Money.format(s.spendCents, currency: s.currency)) on ads")
                .font(.subheadline).foregroundStyle(Live.muted)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(18).background(Live.card, in: RoundedRectangle(cornerRadius: 24, style: .continuous))
    }

    private func tile(_ label: String, _ value: String, note: String? = nil, noteColor: Color = Live.green) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(label).font(.caption).foregroundStyle(Live.muted)
            Text(value).font(.system(size: 24, weight: .heavy)).monospacedDigit().minimumScaleFactor(0.6).lineLimit(1)
            if let note { Text(note).font(.caption2).foregroundStyle(noteColor) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(12).background(Live.card, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
    }

    private func hourly(_ s: LiveSnapshot) -> some View {
        let peak = max(1, (s.hourlySpendCents + s.hourlyRevenueCents).max() ?? 1)
        let nowHour = Calendar.current.component(.hour, from: Date())
        return VStack(alignment: .leading, spacing: 10) {
            HStack { Text("By hour").font(.footnote.weight(.bold)); Spacer(); Text("green = sales · grey = ad spend").font(.caption2).foregroundStyle(Live.muted) }
            HStack(alignment: .bottom, spacing: 3) {
                ForEach(0...nowHour, id: \.self) { h in
                    VStack(spacing: 2) {
                        Spacer(minLength: 0)
                        RoundedRectangle(cornerRadius: 2).fill(Live.green).frame(height: CGFloat(s.hourlyRevenueCents[h]) / CGFloat(peak) * 30)
                        RoundedRectangle(cornerRadius: 2).fill(Color(white: 0.3)).frame(height: CGFloat(s.hourlySpendCents[h]) / CGFloat(peak) * 30)
                    }
                }
            }
            .frame(height: 64)
            HStack { Text("12 AM"); Spacer(); Text("now") }.font(.caption2).foregroundStyle(Live.muted)
        }
        .padding(14).background(Live.card, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
        .accessibilityElement(children: .ignore).accessibilityLabel("Sales and ad spend by hour")
    }

    private func feed(_ s: LiveSnapshot) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Text("HAPPENING NOW").font(.footnote.weight(.bold)).foregroundStyle(Live.muted).padding(.vertical, 6)
            let items = feedItems(s)
            if items.isEmpty {
                Text(s.adsOn == 0 ? "No ads running yet. Turn on Hands-free in Ads and they start by themselves." : "Waiting for the first sale today.")
                    .font(.subheadline).foregroundStyle(Live.muted).padding(.vertical, 10)
            }
            ForEach(items) { f in
                HStack(spacing: 12) {
                    Image(systemName: f.icon).font(.system(size: 14, weight: .bold))
                        .frame(width: 32, height: 32).foregroundStyle(f.fg).background(f.bg, in: Circle())
                    VStack(alignment: .leading, spacing: 2) {
                        Text(f.title).font(.subheadline.weight(.semibold)).lineLimit(1)
                        if let sub = f.sub { Text(sub).font(.caption).foregroundStyle(Live.muted).lineLimit(2) }
                    }
                    Spacer()
                    Text(f.time).font(.caption).foregroundStyle(Live.muted)
                }
                .padding(.vertical, 9)
                .overlay(alignment: .bottom) { Rectangle().fill(Live.line).frame(height: 1) }
            }
        }
    }

    private struct FeedItem: Identifiable {
        let id: String; let icon: String; let fg: Color; let bg: Color; let title: String; let sub: String?; let time: String; let at: Date
    }

    private func feedItems(_ s: LiveSnapshot) -> [FeedItem] {
        var out = s.recentSales.prefix(8).map {
            FeedItem(id: "s\($0.id)", icon: "dollarsign", fg: Live.green, bg: Live.greenSoft,
                     title: "Sale · \(Money.format($0.amountCents, currency: s.currency))",
                     sub: $0.adName.map { "From “\($0)”" }, time: $0.paidAt.formatted(date: .omitted, time: .shortened), at: $0.paidAt)
        }
        let start = Calendar.current.startOfDay(for: Date())
        for a in app.liveAlerts.prefix(10) {
            guard let at = Fmt.date(a.createdAt), at >= start else { continue }
            let paused = a.title.lowercased().contains("paus")
            let live = a.kind == "ad_live"
            out.append(FeedItem(id: "a\(a.id)", icon: live ? "play.fill" : paused ? "pause.fill" : "exclamationmark",
                                fg: live ? Live.blue : paused ? Live.amber : Live.coral,
                                bg: live ? Live.blueSoft : paused ? Live.amberSoft : Color(red: 0.24, green: 0.12, blue: 0.1),
                                title: a.title, sub: a.body, time: at.formatted(date: .omitted, time: .shortened), at: at))
        }
        return out.sorted { $0.at > $1.at }
    }
}

// MARK: - Ads

public struct HandsFreeAdsScreen: View {
    @Environment(AppModel.self) private var app
    @State private var busy: Set<String> = []
    @State private var overrides: [String: Bool] = [:]
    public init() {}

    public var body: some View {
        let s = app.live ?? .placeholder
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                handsFreeCard(s)
                if s.ads.isEmpty {
                    Text(app.handsFree ? "No ads yet. Drafts you add go live on their own within a few minutes." : "No ads yet.")
                        .font(.subheadline).foregroundStyle(Live.muted).padding(.vertical, 8)
                }
                ForEach(s.ads) { ad in adRow(ad, currency: s.currency) }
                NavigationLink { CreativesScreen() } label: {
                    Text("+ Write a new ad with AI").font(.subheadline.weight(.bold))
                        .frame(maxWidth: .infinity, minHeight: 50)
                        .overlay(RoundedRectangle(cornerRadius: 16).strokeBorder(style: StrokeStyle(lineWidth: 1, dash: [5])).foregroundStyle(Color(white: 0.25)))
                }
                .buttonStyle(.plain)
            }
            .padding(.horizontal, 16).padding(.bottom, 24)
        }
        .background(Live.bg)
        .refreshable { await app.refreshLive() }
        .task { if app.live == nil { await app.refreshLive() } }
        .toolbar { ToolbarItem(placement: .primaryAction) { ToolsButton() } }
        .navigationTitle("Ads")
    }

    private func handsFreeCard(_ s: LiveSnapshot) -> some View {
        let on = app.handsFree
        let cap = app.settings?.accountDailyBudgetCapCents ?? s.dailyCapCents ?? 0
        let capText = cap > 0 ? Money.format(cap, currency: s.currency, whole: true) : "your limit"
        return VStack(alignment: .leading, spacing: 10) {
            Toggle(isOn: Binding(get: { on }, set: { v in Task { await app.setHandsFree(v) } })) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("Hands-free").font(.title3.weight(.heavy))
                    Text(on ? "On. MetaAdz runs your ads for you." : "Off. Nothing changes without you.").font(.footnote).foregroundStyle(Color(white: 0.78))
                }
            }
            .tint(Live.switchOn)
            VStack(alignment: .leading, spacing: 6) {
                Label("Publishes and switches on new ads by itself", systemImage: "checkmark")
                Label("Pauses any ad that spends \(Money.format(s.goalCents, currency: s.currency, whole: true)) with no sale", systemImage: "checkmark")
                Label("Never goes over \(capText) a day", systemImage: "checkmark")
            }
            .font(.footnote).foregroundStyle(Color(white: 0.85)).labelStyle(TightLabel())
            if cap > 0 {
                ProgressView(value: min(Double(s.spendCents), Double(cap)), total: Double(cap)).tint(Live.green)
                HStack { Text("\(Money.format(s.spendCents, currency: s.currency, whole: true)) spent today"); Spacer(); Text("\(capText) daily limit") }
                    .font(.caption).foregroundStyle(Color(white: 0.78))
            }
        }
        .padding(16)
        .background(on ? Color(red: 0.078, green: 0.188, blue: 0.122) : Live.card, in: RoundedRectangle(cornerRadius: 24, style: .continuous))
    }

    private func adRow(_ ad: LiveSnapshot.AdRow, currency: String) -> some View {
        let on = overrides[ad.id] ?? (ad.status == "ACTIVE")
        let (pill, fg, bg): (String, Color, Color) = {
            switch on ? ad.verdict : "paused" {
            case "winning": return ("Winning", Live.green, Live.greenSoft)
            case "learning": return ("New", Live.blue, Live.blueSoft)
            case "losing": return ("No sales yet", Live.coral, Color(red: 0.24, green: 0.12, blue: 0.1))
            case "paused": return ("Paused", Live.amber, Live.amberSoft)
            default: return ("OK", Color(white: 0.85), Color(white: 0.17))
            }
        }()
        let per = ad.sales > 0 ? " · \(Money.format(ad.spendCents / ad.sales, currency: currency, whole: true)) each" : ""
        return HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 8) {
                    Text(ad.name).font(.subheadline.weight(.bold)).lineLimit(1)
                    Text(pill.uppercased()).font(.system(size: 10, weight: .heavy)).padding(.horizontal, 7).padding(.vertical, 3)
                        .foregroundStyle(fg).background(bg, in: RoundedRectangle(cornerRadius: 6))
                }
                Text("\(Money.format(ad.spendCents, currency: currency)) today · \(ad.sales) sale\(ad.sales == 1 ? "" : "s")\(per)")
                    .font(.footnote).foregroundStyle(Live.muted)
            }
            Spacer()
            if busy.contains(ad.id) { ProgressView() }
            Toggle("Run \(ad.name)", isOn: Binding(get: { on }, set: { v in Task { await flip(ad, to: v) } }))
                .labelsHidden().tint(Live.switchOn).disabled(busy.contains(ad.id))
        }
        .padding(.horizontal, 14).padding(.vertical, 12)
        .background(Live.card, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
    }

    private func flip(_ ad: LiveSnapshot.AdRow, to on: Bool) async {
        guard let api = app.api, let site = app.site else { return }
        busy.insert(ad.id)
        overrides[ad.id] = on
        defer { busy.remove(ad.id) }
        do {
            _ = try await api.setStatus(siteId: site.id, metaId: ad.id, status: on ? "ACTIVE" : "PAUSED", confirm: true)
            app.notify(on ? "“\(ad.name)” is on." : "“\(ad.name)” is paused.")
            await app.refreshLive()
            overrides[ad.id] = nil
        } catch {
            overrides[ad.id] = nil
            app.handle(error: error)
        }
    }
}

private struct TightLabel: LabelStyle {
    func makeBody(configuration: Configuration) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            configuration.icon.font(.caption.weight(.bold)).foregroundStyle(Live.green)
            configuration.title
        }
    }
}

// MARK: - Alerts

public struct NotificationsScreen: View {
    @Environment(AppModel.self) private var app
    @State private var prefs: [NotifyPref: Bool] = Dictionary(uniqueKeysWithValues: NotifyPref.allCases.map { ($0, $0.isOn) })
    public init() {}

    public var body: some View {
        List {
            Section {
                ForEach(NotifyPref.allCases) { p in
                    Toggle(isOn: Binding(get: { prefs[p] ?? p.defaultOn }, set: { v in
                        prefs[p] = v
                        p.isOn = v
                        if v { LiveUpdater.requestNotificationPermission() }
                        if p == .liveActivity, let snap = app.live, let site = app.site {
                            Task { await LiveUpdater.updateActivity(snap, siteName: site.name) }
                        }
                    })) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(p.title).font(.subheadline.weight(.semibold))
                            Text(p.subtitle).font(.caption).foregroundStyle(.secondary)
                        }
                    }
                    .tint(Live.switchOn)
                }
            } header: {
                Text("Pick what reaches your Lock Screen")
            } footer: {
                Text("Updates arrive every few minutes while MetaAdz runs, and whenever iOS lets it refresh in the background.")
            }
            Section("Recent") {
                if app.liveAlerts.isEmpty { Text("Nothing yet.").foregroundStyle(.secondary) }
                ForEach(app.liveAlerts.prefix(30)) { a in
                    VStack(alignment: .leading, spacing: 3) {
                        HStack {
                            Text(a.title).font(.subheadline.weight(.semibold))
                            Spacer()
                            Text(Fmt.relative(a.createdAt)).font(.caption).foregroundStyle(.secondary)
                        }
                        if let b = a.body { Text(b).font(.caption).foregroundStyle(.secondary) }
                    }
                    .padding(.vertical, 2)
                }
            }
        }
        .scrollContentBackground(.hidden)
        .background(Live.bg)
        .refreshable { await app.refreshLive() }
        .toolbar { ToolbarItem(placement: .primaryAction) { ToolsButton() } }
        .navigationTitle("Alerts")
    }
}

// MARK: - Shell

/// iPhone: three tabs, opens on Today, everything else behind the gear.
public struct LiveShell: View {
    @Environment(AppModel.self) private var app
    @State private var tab = 0
    public init() {}

    public var body: some View {
        TabView(selection: $tab) {
            NavigationStack { TodayScreen() }
                .tabItem { Label("Today", systemImage: "chart.line.uptrend.xyaxis") }.tag(0)
            NavigationStack { HandsFreeAdsScreen() }
                .tabItem { Label("Ads", systemImage: "rectangle.on.rectangle") }.tag(1)
            NavigationStack { NotificationsScreen() }
                .tabItem { Label("Alerts", systemImage: "bell") }.tag(2)
                .badge(app.bootstrap?.unreadAlerts ?? 0)
        }
        .tint(Live.green)
        .preferredColorScheme(.dark)
        .onAppear { LiveUpdater.requestNotificationPermission() }
    }
}
