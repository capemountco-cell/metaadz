#if canImport(ActivityKit) && os(iOS)
import ActivityKit
import Foundation

/// The Lock Screen / Dynamic Island Live Activity ("Profit · Today").
public struct ProfitActivityAttributes: ActivityAttributes {
    public struct ContentState: Codable, Hashable {
        public var profitCents: Int
        public var spendCents: Int
        public var sales: Int
        public var adsOn: Int
        public var goalCents: Int
        public var currency: String
        public var lastSaleCents: Int?
        public var lastSaleAd: String?
        public var updatedAt: Date

        public init(_ s: LiveSnapshot) {
            profitCents = s.profitCents
            spendCents = s.spendCents
            sales = s.sales
            adsOn = s.adsOn
            goalCents = s.goalCents
            currency = s.currency
            lastSaleCents = s.lastSale?.amountCents
            lastSaleAd = s.lastSale?.adName
            updatedAt = s.updatedAt
        }

        public var perSaleCents: Int? { sales > 0 ? spendCents / sales : nil }
    }

    public var siteName: String
    public init(siteName: String) { self.siteName = siteName }
}
#endif
