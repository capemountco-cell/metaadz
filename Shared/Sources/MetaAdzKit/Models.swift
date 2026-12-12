import Foundation

// All models decode from the backend's snake_case JSON via `.convertFromSnakeCase`.
// Optional fields are optional on purpose: the UI must cope with partially synced data.

public struct OwnerSettings: Codable, Hashable, Sendable {
    public var killSwitch: Bool
    public var automationMode: String
    public var maxActionsPerDay: Int
    public var accountDailyBudgetCapCents: Int?
    public var staleInsightsHours: Int
    public var reportingCurrency: String
    public var timezone: String
    public var dataRetentionDays: Int
    public var notifyOnFailedActions: Bool
    /// Higher daily cap used only between `boostFrom` and `boostTo`, and only while recent Meta profit is above zero.
    public var boostDailyBudgetCapCents: Int?
    public var boostFrom: String?
    public var boostTo: String?
}

public struct Site: Codable, Hashable, Identifiable, Sendable {
    public var id: String
    public var name: String
    public var domain: String
    public var isPrimary: Bool
    public var publicKey: String
    public var currency: String
    public var timezone: String
    public var conversionDefinition: String
    public var sendCapiForRenewals: Bool
    public var capiEnabled: Bool
    public var capiTestEventCode: String?
    public var attributionWindow: String
    public var seasonEndDate: String?
    public var brandProfile: JSONValue?
    /// Allowed/default countries, default ages and placements for new ads.
    public var targetingPolicy: JSONValue?
    /// Cost to make one order per price tier, plus payment fees.
    public var unitEconomics: JSONValue?
}

public extension Site {
    /// Countries a new ad starts with: the policy's defaults, else its allowed list, else US.
    var defaultCountries: [String] {
        let p = targetingPolicy
        let d = (p?["default_countries"]?.arrayValue ?? []).compactMap(\.stringValue)
        if !d.isEmpty { return d }
        let a = allowedCountries
        return a.isEmpty ? ["US"] : a
    }
    var allowedCountries: [String] { (targetingPolicy?["allowed_countries"]?.arrayValue ?? []).compactMap(\.stringValue) }
    var defaultAgeMin: Int { targetingPolicy?["default_age_min"]?.doubleValue.map { Int($0) } ?? 30 }
    var defaultAgeMax: Int { targetingPolicy?["default_age_max"]?.doubleValue.map { Int($0) } ?? 65 }
    var requiresFeedsOnly: Bool { targetingPolicy?["require_feeds_only"] == .bool(true) }
    var defaultPlacements: String {
        if requiresFeedsOnly { return "facebook_instagram_feeds" }
        return targetingPolicy?["default_placements"]?.stringValue ?? "facebook_instagram_feeds"
    }
}

public struct Connection: Codable, Hashable, Identifiable, Sendable {
    public var id: String
    public var siteId: String?
    public var provider: String
    public var adAccountId: String?
    public var pixelId: String?
    public var pageId: String?
    public var instagramActorId: String?
    public var stripeAccountId: String?
    public var displayName: String?
    public var status: String
    public var statusDetail: String?
    public var scopes: [String]?
    public var tokenExpiresAt: String?
    public var connectedAt: String?
    public var lastVerifiedAt: String?
}

public struct Bootstrap: Codable, Sendable {
    public var userId: String
    public var settings: OwnerSettings
    public var sites: [Site]
    public var connections: [Connection]
    public var unreadAlerts: Int
}

/// A computed ratio that may be unavailable (e.g. CPA with zero purchases => label "No purchases").
public struct Ratio: Codable, Hashable, Sendable {
    public var value: Double?
    public var label: String?
}

public struct MetaBlock: Codable, Hashable, Sendable {
    public var purchases: Double
    public var purchaseValueCents: Int
    public var cpaCents: Ratio
    public var roas: Ratio
}

public struct StripeBlock: Codable, Hashable, Sendable {
    public var purchases: Int
    public var renewals: Int
    public var grossCents: Int
    public var acquisitionGrossCents: Int
    public var refundsCents: Int
    public var disputesCents: Int
    public var netCents: Int
    public var cpaCents: Ratio
    public var roas: Ratio
    public var excludedOtherCurrency: Int
}

public struct Coverage: Codable, Hashable, Sendable {
    public var eligible: Int
    public var withAttribution: Int
    public var withMetaIdentifiers: Int
    public var capiDelivered: Int
    public var ratio: Double?
}

public struct Freshness: Codable, Hashable, Sendable {
    public var insightsFetchedAt: String?
}

public struct Summary: Codable, Hashable, Sendable {
    public var currency: String
    public var spendCents: Int
    public var impressions: Int
    public var clicks: Int
    public var linkClicks: Int
    public var meta: MetaBlock
    public var stripe: StripeBlock
    public var attributionCoverage: Coverage
    public var freshness: Freshness
}

public struct DailyPoint: Codable, Hashable, Identifiable, Sendable {
    public var id: String { date }
    public var date: String
    public var spendCents: Int
    public var metaPurchases: Double
    public var metaPurchaseValueCents: Int
    public var stripePurchases: Int
    public var stripeRevenueCents: Int
}

public struct SiteRef: Codable, Hashable, Sendable {
    public var id: String
    public var name: String
    public var domain: String
    public var currency: String
    public var timezone: String
    public var attributionWindow: String
    public var conversionDefinition: String
    public var seasonEndDate: String?
}

public struct SyncRun: Codable, Hashable, Sendable {
    public var finishedAt: String?
    public var status: String
    public var detail: String?
}

public struct SyncInfo: Codable, Hashable, Sendable {
    public var insights: SyncRun?
    public var objects: SyncRun?
    public var insightsStale: Bool
}

public struct DashboardResponse: Codable, Sendable {
    public var from: String
    public var to: String
    public var site: SiteRef
    public var summary: Summary
    public var series: [DailyPoint]
    public var definitions: [String: String]
    public var sync: SyncInfo
}

public struct ObjectMetrics: Codable, Hashable, Sendable {
    public var metaId: String
    public var level: String
    public var spendCents: Int
    public var impressions: Int
    public var clicks: Int
    public var metaPurchases: Double
    public var metaPurchaseValueCents: Int
    public var stripePurchases: Int
    public var stripeRevenueCents: Int
    public var firstDeliveryDate: String?
    public var daysWithDelivery: Int
    public var metaCpaCents: Ratio
    public var stripeCpaCents: Ratio
    public var metaRoas: Ratio
    public var stripeRoas: Ratio
}

public struct CreativeSnapshot: Codable, Hashable, Sendable {
    public var title: String?
    public var body: String?
    public var description: String?
    public var linkUrl: String?
    public var imageUrl: String?
    public var thumbnailUrl: String?
    public var callToAction: String?
    public var urlTags: String?
}

public struct CampaignNode: Codable, Hashable, Identifiable, Sendable {
    public var id: String { metaId }
    public var metaId: String
    public var level: String
    public var name: String?
    public var status: String?
    public var effectiveStatus: String?
    public var objective: String?
    public var dailyBudgetCents: Int?
    public var lifetimeBudgetCents: Int?
    public var createdByApp: Bool?
    public var creative: CreativeSnapshot?
    public var metrics: ObjectMetrics
    public var children: [CampaignNode]?
}

public struct CampaignsResponse: Codable, Sendable {
    public var from: String
    public var to: String
    public var currency: String
    public var insightsFetchedAt: String?
    public var campaigns: [CampaignNode]
}

public struct MetaObject: Codable, Hashable, Sendable {
    public var metaId: String
    public var level: String
    public var name: String?
    public var status: String?
    public var effectiveStatus: String?
    public var objective: String?
    public var dailyBudgetCents: Int?
    public var creative: CreativeSnapshot?
    public var lastSeenAt: String?
}

public struct DailyInsight: Codable, Hashable, Identifiable, Sendable {
    public var id: String { date }
    public var date: String
    public var spendCents: Int
    public var impressions: Int
    public var clicks: Int
    public var linkClicks: Int?
    public var metaPurchases: Double
    public var metaPurchaseValueCents: Int
    public var fetchedAt: String?
}

public struct ConversionBrief: Codable, Hashable, Identifiable, Sendable {
    public var id: String
    public var kind: String
    public var amountCents: Int
    public var currency: String
    public var paidAt: String?
    public var status: String
    public var refundedCents: Int?
}

public struct ObjectDetail: Codable, Sendable {
    public var object: MetaObject
    public var metrics: ObjectMetrics
    public var daily: [DailyInsight]
    public var conversions: [ConversionBrief]
    public var breakdowns: JSONValue?
    public var currency: String
    public var from: String
    public var to: String
}

public struct AttributionFields: Codable, Hashable, Sendable {
    public var fbp: Bool
    public var fbc: Bool
    public var utmSource: String?
    public var utmCampaign: String?
    public var utmContent: String?
    public var consent: String?
    public var firstTouchAt: String?
}

public struct MetaEventStatus: Codable, Hashable, Identifiable, Sendable {
    public var id: String
    public var eventId: String
    public var eventName: String
    public var status: String
    public var attempts: Int
    public var error: String?
    public var sentAt: String?
    public var testEventCode: String?
}

public struct Adjustment: Codable, Hashable, Sendable {
    public var kind: String
    public var amountCents: Int
    public var occurredAt: String
}

public struct Conversion: Codable, Hashable, Identifiable, Sendable {
    public var id: String
    public var ledgerKey: String
    public var kind: String
    public var amountCents: Int
    public var currency: String
    public var paidAt: String?
    public var status: String
    public var refundedCents: Int
    public var disputedCents: Int
    public var isAcquisition: Bool
    public var livemode: Bool
    public var stripeCheckoutSessionId: String?
    public var stripeInvoiceId: String?
    public var metaAdId: String?
    public var metaCampaignId: String?
    public var eventSourceUrl: String?
    public var attributionFields: AttributionFields?
    public var metaEvents: [MetaEventStatus]?
    public var paymentAdjustments: [Adjustment]?

    public var capiStatus: String { metaEvents?.first?.status ?? "none" }
}

public struct LintIssue: Codable, Hashable, Sendable {
    public var severity: String
    public var code: String
    public var field: String
    public var message: String
    public var suggestion: String?
}

public struct Creative: Codable, Hashable, Identifiable, Sendable {
    public var id: String
    public var source: String
    public var angle: String?
    public var headline: String
    public var primaryText: String
    public var description: String?
    public var callToAction: String
    public var ctaLabel: String?
    public var destinationUrl: String
    public var imageUrl: String?
    public var videoBrief: String?
    public var lint: [LintIssue]
    public var status: String
    public var createdAt: String?

    public var errorCount: Int { lint.filter { $0.severity == "error" }.count }
    public var warningCount: Int { lint.filter { $0.severity == "warning" }.count }
}

public struct ValidationIssue: Codable, Hashable, Sendable {
    public var severity: String
    public var code: String
    public var message: String
}

public struct CreativeBrief: Codable, Hashable, Sendable {
    public var headline: String?
    public var primaryText: String?
    public var imageUrl: String?
    public var status: String?
}

public struct AdDraft: Codable, Hashable, Identifiable, Sendable {
    public var id: String
    public var name: String
    public var objective: String
    public var creativeId: String?
    public var dailyBudgetCents: Int
    public var countries: [String]
    public var ageMin: Int
    public var ageMax: Int
    public var placements: String
    public var startTime: String?
    public var endTime: String?
    public var validation: [ValidationIssue]
    public var status: String
    public var metaCampaignId: String?
    public var metaAdsetId: String?
    public var metaAdId: String?
    public var publishError: String?
    public var creativeDrafts: CreativeBrief?
}

public struct Rule: Codable, Hashable, Identifiable, Sendable {
    public var id: String
    public var name: String
    public var kind: String
    public var scopeLevel: String
    public var scopeMetaIds: [String]
    public var enabled: Bool
    public var conditions: [String: JSONValue]
    public var targetCpaCents: Int?
    public var budgetCapCents: Int?
    public var cooldownHours: Int
    public var requireApproval: Bool
    public var dryRun: Bool
    public var readiness: [String]?
}

public struct RulesResponse: Codable, Sendable {
    public var rules: [Rule]
}

public struct RuleRef: Codable, Hashable, Sendable {
    public var name: String?
    public var kind: String?
}

public struct AutomationAction: Codable, Hashable, Identifiable, Sendable {
    public var id: String
    public var ruleId: String?
    public var action: String
    public var objectLevel: String
    public var objectMetaId: String
    public var objectName: String?
    public var beforeValue: JSONValue?
    public var afterValue: JSONValue?
    public var evidence: JSONValue?
    public var reason: String?
    public var actor: String
    public var status: String
    public var error: String?
    public var createdAt: String
    public var executedAt: String?
    public var automationRules: RuleRef?

    public var isOpen: Bool { ["recommended", "pending_approval", "approved"].contains(status) }
}

public struct SkipEntry: Codable, Hashable, Sendable {
    public var ruleId: String
    public var objectMetaId: String?
    public var reason: String
}

public struct EvaluateResponse: Codable, Sendable {
    public var created: [AutomationAction]
    public var skipped: [SkipEntry]
    public var blocked: String?
}

public struct AlertItem: Codable, Hashable, Identifiable, Sendable {
    public var id: String
    public var siteId: String?
    public var severity: String
    public var kind: String
    public var title: String
    public var body: String?
    public var acknowledgedAt: String?
    public var createdAt: String
}

public struct AuditEntry: Codable, Hashable, Identifiable, Sendable {
    public var id: Int
    public var actor: String
    public var route: String
    public var action: String
    public var target: String?
    public var detail: JSONValue?
    public var createdAt: String
}

public struct StripeWebhookInfo: Codable, Hashable, Sendable {
    public var url: String
    public var events: [String]
    public var lastEvent: JSONValue?
}

public struct TrackerInfo: Codable, Hashable, Sendable {
    public var siteKey: String
    public var endpoint: String
}

public struct ConnectionsResponse: Codable, Sendable {
    public var connections: [Connection]
    public var stripeWebhook: StripeWebhookInfo
    public var tracker: TrackerInfo
    public var graphApiVersion: String
}

public struct MetaPixel: Codable, Hashable, Identifiable, Sendable {
    public var id: String
    public var name: String?
}

public struct MetaAdAccount: Codable, Hashable, Identifiable, Sendable {
    public var id: String
    public var name: String?
    public var currency: String?
    public var timezone: String?
    public var pixels: [MetaPixel]
}

public struct MetaInstagram: Codable, Hashable, Sendable {
    public var id: String
    public var username: String?
}

public struct MetaPage: Codable, Hashable, Identifiable, Sendable {
    public var id: String
    public var name: String?
    public var instagram: MetaInstagram?
}

public struct MetaAssetsResponse: Codable, Sendable {
    public var adAccounts: [MetaAdAccount]
    public var pages: [MetaPage]
}

public struct SyncResult: Codable, Sendable {
    public var rows: Int
    public var status: String
    public var detail: String?
}

public struct SyncResponse: Codable, Sendable {
    public var objects: SyncResult?
    public var insights: SyncResult?
}

public struct CapiSendResult: Codable, Sendable {
    public var sent: Int
    public var failed: Int
    public var skipped: Int
    public var hint: String?
}

public struct CreateSiteResponse: Codable, Sendable {
    public var site: Site
    public var seededCreatives: Int
}

public struct RedirectURLResponse: Codable, Sendable {
    public var url: String
}

public struct OKResponse: Codable, Sendable {
    public var ok: Bool?
}

public struct StripeConnectResponse: Codable, Sendable {
    public var connected: Bool
    public var webhookUrl: String
    public var events: [String]
    public var livemode: Bool
}

public struct CopyKitResponse: Codable, Sendable {
    public var brandProfile: JSONValue
    public var videoHooks: [String]
}

// MARK: - Hourly view

public struct HourlyPoint: Codable, Hashable, Identifiable, Sendable {
    public var id: Int { hour }
    public var hour: Int
    public var spendCents: Int
    public var impressions: Int
    public var clicks: Int
    public var stripePurchases: Int
    public var stripeRevenueCents: Int
}

public struct HourlyTotals: Codable, Hashable, Sendable {
    public var spendCents: Int
    public var impressions: Int
    public var clicks: Int
    public var stripePurchases: Int
    public var stripeRevenueCents: Int
}

public struct HourlyResponse: Codable, Sendable {
    public var date: String
    public var timezone: String
    public var currency: String
    public var hours: [HourlyPoint]
    public var totals: HourlyTotals
    public var insightsFetchedAt: String?
}

// MARK: - Live sales

/// One Stripe sale in the live feed. The server never sends personal data (no email, no customer id).
public struct LiveSale: Codable, Hashable, Identifiable, Sendable {
    public var id: String
    public var paidAt: String
    public var amountCents: Int
    public var currency: String
    public var kind: String
    public var status: String
    public var adName: String?
    public var campaignName: String?
    public var attributed: Bool
}

public struct LiveSalesTotals: Codable, Hashable, Sendable {
    public var count: Int
    public var revenueCents: Int
}

public struct LiveSalesResponse: Codable, Sendable {
    public var since: String
    public var timezone: String
    public var currency: String
    public var totals: LiveSalesTotals
    public var sales: [LiveSale]
}
