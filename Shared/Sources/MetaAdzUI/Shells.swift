import MetaAdzKit
import SwiftUI

public enum AppSection: String, CaseIterable, Identifiable, Hashable {
    case overview, campaigns, conversions, creatives, drafts, automation, alerts, audit, settings
    public var id: String { rawValue }
    public var title: String {
        switch self {
        case .overview: return "Overview"
        case .campaigns: return "Campaigns"
        case .conversions: return "Conversions"
        case .creatives: return "Creatives"
        case .drafts: return "Ad drafts"
        case .automation: return "Automation"
        case .alerts: return "Alerts"
        case .audit: return "Audit log"
        case .settings: return "Settings"
        }
    }
    public var icon: String {
        switch self {
        case .overview: return "chart.xyaxis.line"
        case .campaigns: return "megaphone"
        case .conversions: return "creditcard"
        case .creatives: return "text.below.photo"
        case .drafts: return "rectangle.stack.badge.plus"
        case .automation: return "gearshape.2"
        case .alerts: return "bell"
        case .audit: return "list.bullet.rectangle"
        case .settings: return "slider.horizontal.3"
        }
    }

    @MainActor @ViewBuilder public var screen: some View {
        switch self {
        case .overview: OverviewScreen()
        case .campaigns: CampaignsScreen()
        case .conversions: ConversionsScreen()
        case .creatives: CreativesScreen()
        case .drafts: AdDraftsScreen()
        case .automation: AutomationScreen()
        case .alerts: AlertsScreen()
        case .audit: AuditLogScreen()
        case .settings: SettingsScreen()
        }
    }
}

/// iPhone / iPad: tab bar with the four main areas and a "More" list.
public struct PhoneShell: View {
    @Environment(AppModel.self) private var app
    @State private var tab: AppSection = .overview

    public init() {}

    public var body: some View {
        TabView(selection: $tab) {
            ForEach([AppSection.overview, .campaigns, .conversions, .automation], id: \.self) { s in
                NavigationStack { s.screen }
                    .tabItem { Label(s.title, systemImage: s.icon) }
                    .tag(s)
            }
            NavigationStack {
                List {
                    ForEach([AppSection.creatives, .drafts, .alerts, .settings], id: \.self) { s in
                        NavigationLink { s.screen } label: {
                            HStack {
                                Label(s.title, systemImage: s.icon)
                                if s == .alerts, let n = app.bootstrap?.unreadAlerts, n > 0 {
                                    Spacer()
                                    Text("\(n)").font(.caption.bold()).padding(.horizontal, 7).padding(.vertical, 2)
                                        .background(Theme.critical, in: Capsule()).foregroundStyle(.white)
                                }
                            }
                        }
                    }
                }
                .navigationTitle("More")
            }
            .tabItem { Label("More", systemImage: "ellipsis.circle") }
            .tag(AppSection.settings)
            .badge(app.bootstrap?.unreadAlerts ?? 0)
        }
        .tint(Theme.accent)
    }
}

/// Mac (and wide iPad): sidebar + detail.
public struct SidebarShell: View {
    @Environment(AppModel.self) private var app
    @State private var selection: AppSection? = .overview

    public init() {}

    public var body: some View {
        NavigationSplitView {
            List(selection: $selection) {
                Section("Reporting") {
                    ForEach([AppSection.overview, .campaigns, .conversions], id: \.self) { row($0) }
                }
                Section("Build") {
                    ForEach([AppSection.creatives, .drafts], id: \.self) { row($0) }
                }
                Section("Control") {
                    ForEach([AppSection.automation, .alerts, .audit, .settings], id: \.self) { row($0) }
                }
            }
            .navigationSplitViewColumnWidth(min: 200, ideal: 220)
            .safeAreaInset(edge: .top) { SitePicker().padding(.horizontal).padding(.top, 6) }
        } detail: {
            NavigationStack { (selection ?? .overview).screen }
                .id(selection)
        }
        .tint(Theme.accent)
    }

    private func row(_ s: AppSection) -> some View {
        Label(s.title, systemImage: s.icon)
            .badge(s == .alerts ? (app.bootstrap?.unreadAlerts ?? 0) : 0)
            .tag(s)
    }
}
