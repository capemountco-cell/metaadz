import Charts
import MetaAdzKit
import SwiftUI

public struct OverviewScreen: View {
    @Environment(AppModel.self) private var app
    @State private var state: LoadState<DashboardResponse> = .idle
    @State private var syncing = false

    public init() {}

    public var body: some View {
        RequireSite { site in
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    LiveSalesCard(site: site)
                    HourlyCard(siteId: site.id, timezone: site.timezone)
                    RangePicker()
                    AsyncContent(state, retry: { await load(site) }) { d in
                        DashboardBody(d: d)
                    }
                }
                .padding()
                .frame(maxWidth: 1100)
                .frame(maxWidth: .infinity)
            }
            .background(Theme.pageBackground)
            .navigationTitle(site.name)
            .toolbar {
                ToolbarItem(placement: .primaryAction) {
                    Button {
                        Task { await sync(site) }
                    } label: {
                        if syncing { ProgressView() } else { Label("Sync now", systemImage: "arrow.triangle.2.circlepath") }
                    }
                    .disabled(syncing)
                }
                ToolbarItem(placement: .automatic) { SitePicker() }
            }
            .refreshable { await load(site) }
            .task(id: "\(site.id)-\(app.range.rawValue)-\(app.refreshToken)") { await load(site) }
        }
    }

    private func load(_ site: Site) async {
        guard let api = app.api else { return }
        if state.value == nil { state = .loading }
        do {
            let r = app.dates
            state = .loaded(try await api.dashboard(siteId: site.id, from: r.from, to: r.to))
        } catch let e as APIError {
            state = .failed(e)
        } catch {
            state = .failed(.network(error.localizedDescription))
        }
    }

    private func sync(_ site: Site) async {
        guard let api = app.api else { return }
        syncing = true
        defer { syncing = false }
        do {
            let r = try await api.sync(siteId: site.id)
            let rows = r.insights?.rows ?? 0
            if r.insights?.status == "skipped" { app.notify("Connect Meta in Settings to sync ads.") }
            else if r.insights?.status == "error" { app.notify("Sync problem: \(r.insights?.detail ?? "unknown")") }
            else { app.notify("Synced \(rows) Insights rows.") }
            await load(site)
        } catch { app.handle(error: error) }
    }
}

struct DashboardBody: View {
    let d: DashboardResponse
    @State private var showDefinitions = false

    private var cur: String { d.site.currency }

    /// Definitions arrive keyed snake_case (or camelCase, depending on decoder key conversion).
    private func def(_ snake: String) -> String? {
        if let v = d.definitions[snake] { return v }
        let camel = snake.split(separator: "_").enumerated().map { $0.offset == 0 ? String($0.element) : $0.element.capitalized }.joined()
        return d.definitions[camel]
    }
    private var columns: [GridItem] { [GridItem(.adaptive(minimum: 150), spacing: 12)] }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            FreshnessBanner(fetchedAt: d.summary.freshness.insightsFetchedAt, stale: d.sync.insightsStale, timezone: d.site.timezone, window: d.site.attributionWindow)
            if let days = Fmt.daysUntil(d.site.seasonEndDate) {
                Label(days == 0 ? "Season ends today" : "\(days) day\(days == 1 ? "" : "s") left in the season (ends \(Fmt.day(d.site.seasonEndDate)))", systemImage: "gift")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Theme.navy)
            }

            MetricTile("Ad spend", value: Fmt.money(d.summary.spendCents, currency: cur), caption: "\(Fmt.count(d.summary.impressions)) impressions · \(Fmt.count(d.summary.linkClicks)) link clicks", help: "From Meta Insights.")

            HStack { SourceBadge(.stripe); Spacer() }
            LazyVGrid(columns: columns, spacing: 12) {
                MetricTile("Paid orders", value: Fmt.count(d.summary.stripe.purchases), caption: d.site.conversionDefinition.replacingOccurrences(of: "_", with: " "), help: def("stripe_purchases"))
                MetricTile("Net revenue", value: Fmt.money(d.summary.stripe.netCents, currency: cur), caption: "Gross \(Fmt.money(d.summary.stripe.grossCents, currency: cur)) − refunds \(Fmt.money(d.summary.stripe.refundsCents, currency: cur))", help: def("stripe_revenue"))
                MetricTile("Cost per order", value: Fmt.cpa(d.summary.stripe.cpaCents, currency: cur), caption: "Spend ÷ Stripe orders", help: def("cpa"))
                MetricTile("ROAS (Stripe)", value: Fmt.roas(d.summary.stripe.roas), caption: "Net Stripe revenue ÷ spend", help: def("roas"))
            }
            if d.summary.stripe.renewals > 0 {
                Text("\(d.summary.stripe.renewals) subscription renewals are included in revenue but not counted as new orders.").font(.caption).foregroundStyle(.secondary)
            }
            if d.summary.stripe.excludedOtherCurrency > 0 {
                Text("\(d.summary.stripe.excludedOtherCurrency) payments in other currencies are excluded from these totals.").font(.caption).foregroundStyle(Theme.warning)
            }

            HStack { SourceBadge(.meta); Spacer() }
            LazyVGrid(columns: columns, spacing: 12) {
                MetricTile("Purchases", value: Fmt.count(d.summary.meta.purchases), caption: "Meta-attributed", help: def("meta_purchases"))
                MetricTile("Purchase value", value: Fmt.money(d.summary.meta.purchaseValueCents, currency: cur), help: def("meta_purchases"))
                MetricTile("Cost per purchase", value: Fmt.cpa(d.summary.meta.cpaCents, currency: cur), help: def("cpa"))
                MetricTile("ROAS (Meta)", value: Fmt.roas(d.summary.meta.roas), caption: "Meta value ÷ spend", help: def("roas"))
            }
            Text("Meta's view and Stripe's ledger are measured differently and are not expected to match exactly.")
                .font(.caption).foregroundStyle(.secondary)

            CoverageCard(c: d.summary.attributionCoverage)
            TrendChart(series: d.series, currency: cur)

            DisclosureGroup("Metric definitions", isExpanded: $showDefinitions) {
                VStack(alignment: .leading, spacing: 8) {
                    ForEach(d.definitions.keys.sorted(), id: \.self) { k in
                        VStack(alignment: .leading, spacing: 2) {
                            Text(Fmt.humanize(k)).font(.footnote.weight(.semibold))
                            Text(d.definitions[k] ?? "").font(.footnote).foregroundStyle(.secondary)
                        }
                    }
                }
                .padding(.top, 6)
            }
            .cardStyle()
        }
    }
}

struct CoverageCard: View {
    let c: Coverage

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text("Attribution coverage").font(.headline)
                Spacer()
                Text(Fmt.percent(c.ratio)).font(.title3.weight(.semibold).monospacedDigit())
                    .foregroundStyle((c.ratio ?? 0) >= 0.6 ? Theme.positive : Theme.warning)
            }
            if c.eligible == 0 {
                Text("No paid orders in this range yet.").font(.footnote).foregroundStyle(.secondary)
            } else {
                ProgressView(value: c.ratio ?? 0)
                    .tint((c.ratio ?? 0) >= 0.6 ? Theme.positive : Theme.warning)
                Text("\(c.withAttribution) of \(c.eligible) orders matched a site visit · \(c.withMetaIdentifiers) had Meta browser IDs · \(c.capiDelivered) delivered to Meta")
                    .font(.caption).foregroundStyle(.secondary)
            }
        }
        .cardStyle()
        .accessibilityElement(children: .combine)
    }
}

struct TrendChart: View {
    let series: [DailyPoint]
    let currency: String

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Spend vs. Stripe revenue").font(.headline)
            if series.allSatisfy({ $0.spendCents == 0 && $0.stripeRevenueCents == 0 }) {
                Text("No spend or revenue in this range.").font(.footnote).foregroundStyle(.secondary).frame(height: 80)
            } else {
                Chart {
                    ForEach(series) { p in
                        BarMark(x: .value("Day", Fmt.date(p.date) ?? Date(), unit: .day), y: .value("Spend", Double(p.spendCents) / 100))
                            .foregroundStyle(by: .value("Series", "Ad spend"))
                        LineMark(x: .value("Day", Fmt.date(p.date) ?? Date(), unit: .day), y: .value("Revenue", Double(p.stripeRevenueCents) / 100))
                            .foregroundStyle(by: .value("Series", "Stripe revenue"))
                            .symbol(.circle)
                    }
                }
                .chartForegroundStyleScale(["Ad spend": Theme.meta.opacity(0.6), "Stripe revenue": Theme.stripe])
                .chartYAxisLabel(currency.uppercased())
                .frame(height: 220)
                .accessibilityLabel("Daily ad spend and Stripe revenue chart")
            }
        }
        .cardStyle()
    }
}
