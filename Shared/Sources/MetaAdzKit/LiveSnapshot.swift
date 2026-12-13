import Foundation

/// Storage shared by the app and its widget extension (App Group). Falls back to standard defaults
/// when the App Group isn't available (e.g. the Mac app), so everything still works in-process.
public enum SharedStore {
    public static let appGroup = "group.org.ourchristmasstory.metaadz"

    public static var defaults: UserDefaults {
        UserDefaults(suiteName: appGroup) ?? .standard
    }

    private static let snapshotKey = "metaadz.liveSnapshot"
    private static let configKey = "metaadz.sharedServerConfig"
    private static let siteKey = "metaadz.sharedSiteId"

    public static func saveSnapshot(_ s: LiveSnapshot) {
        if let data = try? JSONEncoder().encode(s) { defaults.set(data, forKey: snapshotKey) }
    }

    public static func loadSnapshot() -> LiveSnapshot? {
        guard let data = defaults.data(forKey: snapshotKey) else { return nil }
        return try? JSONDecoder().decode(LiveSnapshot.self, from: data)
    }

    public static func saveConfig(_ c: ServerConfig, siteId: String?) {
        if let data = try? JSONEncoder().encode(c) { defaults.set(data, forKey: configKey) }
        defaults.set(siteId, forKey: siteKey)
    }

    public static func loadConfig() -> (ServerConfig, String?)? {
        guard let data = defaults.data(forKey: configKey), let c = try? JSONDecoder().decode(ServerConfig.self, from: data) else { return nil }
        return (c, defaults.string(forKey: siteKey))
    }
}

/// Everything the Lock Screen, widgets and Today screen show, in one small value.
public struct LiveSnapshot: Codable, Hashable, Sendable {
    public struct Sale: Codable, Hashable, Sendable {
        public var id: String
        public var amountCents: Int
        public var adName: String?
        public var paidAt: Date
    }

    public struct AdRow: Codable, Hashable, Sendable, Identifiable {
        public var id: String
        public var name: String
        public var status: String
        public var spendCents: Int
        public var sales: Int
        public var dailyBudgetCents: Int?
        /// "winning", "learning", "ok", "losing", "paused"
        public var verdict: String
    }

    public var currency: String
    public var revenueCents: Int
    public var spendCents: Int
    public var sales: Int
    public var adsOn: Int
    public var goalCents: Int
    public var handsFree: Bool
    public var dailyCapCents: Int?
    public var lastSale: Sale?
    public var recentSales: [Sale]
    public var ads: [AdRow]
    /// 24 buckets, site timezone.
    public var hourlySpendCents: [Int]
    public var hourlyRevenueCents: [Int]
    public var updatedAt: Date

    public var profitCents: Int { revenueCents - spendCents }
    public var perSaleCents: Int? { sales > 0 ? spendCents / sales : nil }

    public static let placeholder = LiveSnapshot(
        currency: "USD", revenueCents: 0, spendCents: 0, sales: 0, adsOn: 0, goalCents: 2500, handsFree: true,
        dailyCapCents: 10000, lastSale: nil, recentSales: [], ads: [],
        hourlySpendCents: Array(repeating: 0, count: 24), hourlyRevenueCents: Array(repeating: 0, count: 24), updatedAt: Date()
    )
}

public enum Money {
    /// "$84.20", or "+$84.20" / "−$5.40" with `signed`.
    public static func format(_ cents: Int, currency: String = "USD", signed: Bool = false, whole: Bool = false) -> String {
        let f = NumberFormatter()
        f.numberStyle = .currency
        f.currencyCode = currency
        f.maximumFractionDigits = whole ? 0 : 2
        f.minimumFractionDigits = whole ? 0 : 2
        let body = f.string(from: NSNumber(value: Double(abs(cents)) / 100)) ?? "\(abs(cents) / 100)"
        if !signed { return cents < 0 ? "−" + body : body }
        return (cents < 0 ? "−" : "+") + body
    }
}

public extension APIClient {
    private func optionalCampaigns(siteId: String, day: String) async -> CampaignsResponse? {
        try? await campaigns(siteId: siteId, from: day, to: day)
    }

    private func optionalSettings(_ known: OwnerSettings?) async -> OwnerSettings? {
        if let known { return known }
        return try? await bootstrap().settings
    }

    /// Builds the live snapshot for today from the existing reporting endpoints.
    func liveSnapshot(siteId: String, settings: OwnerSettings? = nil) async throws -> LiveSnapshot {
        async let hourlyReq = hourly(siteId: siteId, date: nil)
        async let salesReq = liveSales(siteId: siteId)
        let today = Fmt.isoDay(Date())
        async let campaignsReq = optionalCampaigns(siteId: siteId, day: today)
        async let settingsReq = optionalSettings(settings)
        let (h, s) = try await (hourlyReq, salesReq)
        let c = await campaignsReq
        let st = await settingsReq

        var spend = Array(repeating: 0, count: 24), rev = Array(repeating: 0, count: 24)
        for p in h.hours where p.hour >= 0 && p.hour < 24 {
            spend[p.hour] = p.spendCents
            rev[p.hour] = p.stripeRevenueCents
        }
        let iso = ISO8601DateFormatter()
        iso.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let isoPlain = ISO8601DateFormatter()
        func parse(_ s: String) -> Date { iso.date(from: s) ?? isoPlain.date(from: s) ?? Date() }
        let sales = s.sales.filter { $0.status != "refunded" }.map {
            LiveSnapshot.Sale(id: $0.id, amountCents: $0.amountCents, adName: $0.adName, paidAt: parse($0.paidAt))
        }

        var ads: [LiveSnapshot.AdRow] = []
        let goal = 2500
        func walk(_ n: CampaignNode, campaignStatus: String?, budget: Int?) {
            let status = (n.status ?? "").uppercased()
            if n.level == "ad" {
                let m = n.metrics
                let on = status == "ACTIVE" && (campaignStatus ?? "ACTIVE") == "ACTIVE"
                let verdict: String
                if !on { verdict = "paused" }
                else if m.stripePurchases > 0 && m.spendCents / max(m.stripePurchases, 1) <= goal { verdict = "winning" }
                else if m.stripePurchases == 0 && m.spendCents >= goal { verdict = "losing" }
                else if m.spendCents < 500 { verdict = "learning" }
                else { verdict = "ok" }
                let label = (n.name ?? "Ad").components(separatedBy: " - ").first ?? (n.name ?? "Ad")
                ads.append(.init(id: n.metaId, name: label.replacingOccurrences(of: "OCS - ", with: ""), status: on ? "ACTIVE" : "PAUSED",
                                 spendCents: m.spendCents, sales: m.stripePurchases, dailyBudgetCents: budget, verdict: verdict))
            }
            for child in n.children ?? [] {
                walk(child, campaignStatus: n.level == "campaign" ? status : campaignStatus, budget: n.dailyBudgetCents ?? budget)
            }
        }
        for camp in c?.campaigns ?? [] { walk(camp, campaignStatus: nil, budget: camp.dailyBudgetCents) }
        ads.sort { ($0.status == "ACTIVE" ? 0 : 1, -$0.sales, -$0.spendCents) < ($1.status == "ACTIVE" ? 0 : 1, -$1.sales, -$1.spendCents) }

        return LiveSnapshot(
            currency: h.currency.uppercased(),
            revenueCents: s.totals.revenueCents,
            spendCents: h.totals.spendCents,
            sales: s.totals.count,
            adsOn: ads.filter { $0.status == "ACTIVE" }.count,
            goalCents: goal,
            handsFree: (st?.automationMode ?? "auto") == "auto" && !(st?.killSwitch ?? false),
            dailyCapCents: st?.accountDailyBudgetCapCents,
            lastSale: sales.first,
            recentSales: Array(sales.prefix(20)),
            ads: ads,
            hourlySpendCents: spend,
            hourlyRevenueCents: rev,
            updatedAt: Date()
        )
    }
}
