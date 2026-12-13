import MetaAdzKit
import SwiftUI

public struct ObjectRoute: Hashable, Sendable {
    public let metaId: String
    public let name: String
    public init(metaId: String, name: String) {
        self.metaId = metaId
        self.name = name
    }
}

public struct CampaignsScreen: View {
    @Environment(AppModel.self) private var app
    @State private var state: LoadState<CampaignsResponse> = .idle
    @State private var filter = ""
    @State private var activeOnly = false

    public init() {}

    public var body: some View {
        RequireSite { site in
            AsyncContent(state, retry: { await load(site) }) { r in
                if r.campaigns.isEmpty {
                    EmptyStateView("No campaigns yet", message: app.connection("meta") == nil ? "Connect Meta in Settings, then sync." : "Sync to pull campaigns, or publish a draft from Ad drafts.", systemImage: "megaphone")
                } else {
                    List {
                        Section {
                            RangePicker()
                            Toggle("Active only", isOn: $activeOnly)
                            Text("Spend from Meta · Orders and CPA from Stripe (joined via ad IDs in UTM tags) · Insights \(Fmt.relative(r.insightsFetchedAt))")
                                .font(.caption).foregroundStyle(.secondary)
                        }
                        ForEach(filtered(r.campaigns)) { c in
                            CampaignTreeRow(node: c, currency: r.currency, depth: 0)
                        }
                    }
                    .searchable(text: $filter)
                }
            }
            .navigationTitle("Campaigns")
            .navigationDestination(for: ObjectRoute.self) { route in ObjectDetailScreen(route: route) }
            .refreshable { await load(site) }
            .task(id: "\(site.id)-\(app.range.rawValue)-\(app.refreshToken)") { await load(site) }
        }
    }

    private func filtered(_ list: [CampaignNode]) -> [CampaignNode] {
        list.filter { c in
            (!activeOnly || c.effectiveStatus == "ACTIVE") &&
                (filter.isEmpty || (c.name ?? "").localizedCaseInsensitiveContains(filter) ||
                    (c.children ?? []).contains { ($0.name ?? "").localizedCaseInsensitiveContains(filter) })
        }
    }

    private func load(_ site: Site) async {
        guard let api = app.api else { return }
        if state.value == nil { state = .loading }
        do {
            let r = app.dates
            state = .loaded(try await api.campaigns(siteId: site.id, from: r.from, to: r.to))
        } catch let e as APIError { state = .failed(e) } catch { state = .failed(.network(error.localizedDescription)) }
    }
}

struct CampaignTreeRow: View {
    let node: CampaignNode
    let currency: String
    let depth: Int
    @State private var expanded = false

    var body: some View {
        if let kids = node.children, !kids.isEmpty {
            DisclosureGroup(isExpanded: $expanded) {
                ForEach(kids) { k in CampaignTreeRow(node: k, currency: currency, depth: depth + 1) }
            } label: {
                NavigationLink(value: ObjectRoute(metaId: node.metaId, name: node.name ?? node.metaId)) {
                    ObjectSummaryRow(node: node, currency: currency)
                }
            }
        } else {
            NavigationLink(value: ObjectRoute(metaId: node.metaId, name: node.name ?? node.metaId)) {
                ObjectSummaryRow(node: node, currency: currency)
            }
        }
    }
}

struct ObjectSummaryRow: View {
    let node: CampaignNode
    let currency: String

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 6) {
                Image(systemName: node.level == "campaign" ? "folder" : node.level == "adset" ? "square.stack" : "photo")
                    .foregroundStyle(.secondary)
                Text(node.name ?? node.metaId).font(.subheadline.weight(.semibold)).lineLimit(2)
                Spacer(minLength: 4)
                StatusBadge(node.effectiveStatus ?? node.status)
            }
            HStack(spacing: 12) {
                stat("Spend", Fmt.money(node.metrics.spendCents, currency: currency))
                stat("Orders", Fmt.count(node.metrics.stripePurchases))
                stat("CPA", Fmt.cpa(node.metrics.stripeCpaCents, currency: currency))
                stat("ROAS", Fmt.roas(node.metrics.stripeRoas))
                if let b = node.dailyBudgetCents { stat("Budget/day", Fmt.money(b, currency: currency)) }
            }
            .font(.caption)
        }
        .padding(.vertical, 2)
        .accessibilityElement(children: .combine)
    }

    private func stat(_ k: String, _ v: String) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(k).foregroundStyle(.secondary)
            Text(v).monospacedDigit()
        }
    }
}

public struct ObjectDetailScreen: View {
    @Environment(AppModel.self) private var app
    let route: ObjectRoute
    @State private var state: LoadState<ObjectDetail> = .idle
    @State private var breakdowns = false
    @State private var confirmActivate = false
    @State private var confirmPause = false
    @State private var budgetText = ""
    @State private var confirmBudget = false
    @State private var busy = false

    public init(route: ObjectRoute) { self.route = route }

    public var body: some View {
        RequireSite { site in
            AsyncContent(state, retry: { await load(site) }) { d in
                content(d, site: site)
            }
            .navigationTitle(route.name)
            .inlineNavigationTitle()
            .task(id: "\(route.metaId)-\(app.range.rawValue)-\(breakdowns)") { await load(site) }
        }
    }

    @ViewBuilder
    private func content(_ d: ObjectDetail, site: Site) -> some View {
        let cur = d.currency
        List {
            Section {
                HStack {
                    StatusBadge(d.object.effectiveStatus ?? d.object.status)
                    Text(d.object.level.capitalized).foregroundStyle(.secondary)
                    Spacer()
                    if busy { ProgressView() }
                }
                if d.object.status == "ACTIVE" {
                    Button("Pause", systemImage: "pause.circle") { confirmPause = true }
                        .tint(Theme.warning)
                } else {
                    Button("Activate (starts spending)", systemImage: "play.circle") { confirmActivate = true }
                        .tint(Theme.positive)
                        .disabled(app.settings?.killSwitch == true)
                }
                if d.object.level != "ad" {
                    HStack {
                        TextField("Daily budget (\(cur.uppercased()))", text: $budgetText)
                            #if os(iOS)
                            .keyboardType(.decimalPad)
                            #endif
                        Button("Set budget") { confirmBudget = true }
                            .disabled(Double(budgetText) == nil)
                    }
                    if let b = d.object.dailyBudgetCents { Text("Current: \(Fmt.money(b, currency: cur))/day").font(.caption).foregroundStyle(.secondary) }
                }
            }

            if let cr = d.object.creative {
                Section("Creative") { CreativePreview(snapshot: cr) }
            }

            Section {
                HStack { SourceBadge(.stripe); Spacer() }
                KeyValueRow("Orders", Fmt.count(d.metrics.stripePurchases))
                KeyValueRow("Revenue", Fmt.money(d.metrics.stripeRevenueCents, currency: cur))
                KeyValueRow("Cost per order", Fmt.cpa(d.metrics.stripeCpaCents, currency: cur))
                KeyValueRow("ROAS", Fmt.roas(d.metrics.stripeRoas))
                HStack { SourceBadge(.meta); Spacer() }
                KeyValueRow("Spend", Fmt.money(d.metrics.spendCents, currency: cur))
                KeyValueRow("Impressions · clicks", "\(Fmt.count(d.metrics.impressions)) · \(Fmt.count(d.metrics.clicks))")
                KeyValueRow("Purchases", Fmt.count(d.metrics.metaPurchases))
                KeyValueRow("Cost per purchase", Fmt.cpa(d.metrics.metaCpaCents, currency: cur))
                KeyValueRow("ROAS", Fmt.roas(d.metrics.metaRoas))
                KeyValueRow("Delivering since", d.metrics.firstDeliveryDate.map { Fmt.day($0) } ?? "–")
            } header: { Text("\(Fmt.day(d.from)) – \(Fmt.day(d.to))") }

            Section {
                HourlyCard(siteId: site.id, timezone: site.timezone, level: d.object.level, metaId: d.object.metaId, embedded: true)
            } footer: {
                Text("Spend for this \(d.object.level == "adset" ? "ad set" : d.object.level) by hour; dots mark hours with Stripe orders joined to it via UTM ad IDs.")
            }

            Section("By day") {
                if d.daily.isEmpty { Text("No delivery in this range.").foregroundStyle(.secondary) }
                ForEach(d.daily) { day in
                    HStack {
                        Text(Fmt.day(day.date))
                        Spacer()
                        Text(Fmt.money(day.spendCents, currency: cur)).monospacedDigit()
                        Text("· \(Fmt.count(day.metaPurchases)) Meta purch.").foregroundStyle(.secondary)
                    }
                    .font(.footnote)
                }
            }

            Section("Breakdowns") {
                Toggle("Load placement & device breakdowns", isOn: $breakdowns)
                if let b = d.breakdowns {
                    if let err = b["error"]?.stringValue { Text(err).foregroundStyle(Theme.critical).font(.footnote) }
                    BreakdownList(title: "Placement", rows: b["placement"]?.arrayValue ?? [], keys: ["publisherPlatform", "platformPosition", "publisher_platform", "platform_position"], currency: cur)
                    BreakdownList(title: "Device", rows: b["device"]?.arrayValue ?? [], keys: ["impressionDevice", "impression_device"], currency: cur)
                }
            }

            Section("Stripe orders from this \(d.object.level)") {
                if d.conversions.isEmpty { Text("No first-party orders attributed yet.").foregroundStyle(.secondary) }
                ForEach(d.conversions) { c in
                    HStack {
                        Text(Fmt.dateTime(c.paidAt)).font(.footnote)
                        Spacer()
                        Text(Fmt.money(c.amountCents, currency: c.currency)).monospacedDigit()
                        StatusBadge(c.status)
                    }
                }
            }
        }
        .confirmationDialog("Activate \(route.name)?", isPresented: $confirmActivate, titleVisibility: .visible) {
            Button("Activate and start spending") { Task { await change(site, status: "ACTIVE") } }
        } message: { Text("Meta will start delivering and charging this ad account.") }
        .confirmationDialog("Pause \(route.name)?", isPresented: $confirmPause, titleVisibility: .visible) {
            Button("Pause", role: .destructive) { Task { await change(site, status: "PAUSED") } }
        }
        .confirmationDialog("Set daily budget to \(budgetText) \(cur.uppercased())?", isPresented: $confirmBudget, titleVisibility: .visible) {
            Button("Set budget") { Task { await setBudget(site) } }
        }
    }

    private func load(_ site: Site) async {
        guard let api = app.api else { return }
        if state.value == nil { state = .loading }
        do {
            let r = app.dates
            state = .loaded(try await api.objectDetail(siteId: site.id, metaId: route.metaId, from: r.from, to: r.to, breakdowns: breakdowns))
        } catch let e as APIError { state = .failed(e) } catch { state = .failed(.network(error.localizedDescription)) }
    }

    private func change(_ site: Site, status: String) async {
        guard let api = app.api else { return }
        busy = true
        defer { busy = false }
        do {
            _ = try await api.setStatus(siteId: site.id, metaId: route.metaId, status: status, confirm: true)
            app.notify(status == "ACTIVE" ? "Activated." : "Paused.")
            await load(site)
        } catch { app.handle(error: error) }
    }

    private func setBudget(_ site: Site) async {
        guard let api = app.api, let major = Double(budgetText) else { return }
        busy = true
        defer { busy = false }
        do {
            _ = try await api.setBudget(siteId: site.id, metaId: route.metaId, dailyBudgetCents: Int((major * 100).rounded()), confirm: true)
            app.notify("Budget updated.")
            budgetText = ""
            await load(site)
        } catch { app.handle(error: error) }
    }
}

struct BreakdownList: View {
    let title: String
    let rows: [JSONValue]
    let keys: [String]
    let currency: String

    var body: some View {
        if !rows.isEmpty {
            Text(title).font(.footnote.weight(.semibold))
            ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                HStack {
                    Text(keys.compactMap { row[$0]?.stringValue }.joined(separator: " · "))
                    Spacer()
                    Text(Fmt.money(Int(((row["spend"]?.doubleValue ?? 0) * 100).rounded()), currency: currency)).monospacedDigit()
                }
                .font(.caption)
            }
        }
    }
}

public struct CreativePreview: View {
    let headline: String?
    let primary: String?
    let description: String?
    let imageURL: String?
    let link: String?
    let cta: String?

    public init(snapshot: CreativeSnapshot) {
        headline = snapshot.title
        primary = snapshot.body
        description = snapshot.description
        imageURL = snapshot.imageUrl ?? snapshot.thumbnailUrl
        link = snapshot.linkUrl
        cta = snapshot.callToAction
    }

    public init(headline: String?, primary: String?, description: String?, imageURL: String?, link: String?, cta: String?) {
        self.headline = headline
        self.primary = primary
        self.description = description
        self.imageURL = imageURL
        self.link = link
        self.cta = cta
    }

    public init(creative: Creative) {
        headline = creative.headline
        primary = creative.primaryText
        description = creative.description
        imageURL = creative.imageUrl
        link = creative.destinationUrl
        cta = creative.callToAction
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let primary { Text(primary).font(.callout) }
            if let s = imageURL, let url = URL(string: s) {
                AsyncImage(url: url) { img in img.resizable().scaledToFit() } placeholder: {
                    Rectangle().fill(.quaternary).overlay(ProgressView())
                }
                .frame(maxHeight: 260)
                .clipShape(RoundedRectangle(cornerRadius: 8))
                .accessibilityLabel("Ad image")
            } else {
                RoundedRectangle(cornerRadius: 8).fill(.quaternary).frame(height: 120)
                    .overlay(Text("Image from the landing page or upload").font(.caption).foregroundStyle(.secondary))
            }
            HStack(alignment: .top) {
                VStack(alignment: .leading, spacing: 2) {
                    if let link, let host = URL(string: link)?.host { Text(host.uppercased()).font(.caption2).foregroundStyle(.secondary) }
                    if let headline { Text(headline).font(.subheadline.weight(.semibold)) }
                    if let description { Text(description).font(.caption).foregroundStyle(.secondary) }
                }
                Spacer()
                if let cta { Text(Fmt.humanize(cta.lowercased())).font(.caption.weight(.semibold)).padding(6).background(.quaternary, in: RoundedRectangle(cornerRadius: 6)) }
            }
            if let link { Text(link).font(.caption2).foregroundStyle(.secondary).textSelection(.enabled) }
        }
    }
}
