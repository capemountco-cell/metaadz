import XCTest
@testable import MetaAdzKit

final class FormattingTests: XCTestCase {
    func testMoneyUsesMinorUnits() {
        let s = Fmt.money(4990, currency: "USD")
        XCTAssertTrue(s.contains("49.90"), s)
        XCTAssertTrue(Fmt.money(5000, currency: "JPY").contains("5,000") || Fmt.money(5000, currency: "JPY").contains("5000"))
        XCTAssertEqual(Fmt.money(nil, currency: "USD"), "–")
    }

    func testRatiosShowLabelsInsteadOfZeroOrInfinity() {
        XCTAssertEqual(Fmt.cpa(Ratio(value: nil, label: "No purchases"), currency: "USD"), "No purchases")
        XCTAssertEqual(Fmt.roas(Ratio(value: nil, label: "No spend")), "No spend")
        XCTAssertTrue(Fmt.roas(Ratio(value: 2.5, label: nil)).hasPrefix("2.5"))
    }

    func testPostgresTimestampsParse() {
        XCTAssertNotNil(Fmt.date("2026-12-12T10:00:00.123456+00:00"))
        XCTAssertNotNil(Fmt.date("2026-12-12T10:00:00Z"))
        XCTAssertNotNil(Fmt.date("2026-12-12"))
        XCTAssertNil(Fmt.date("not a date"))
    }

    func testDaysUntilSeasonEnd() {
        let now = Fmt.dayFormatter.date(from: "2026-12-12")!
        XCTAssertEqual(Fmt.daysUntil("2026-12-25", now: now), 13)
        XCTAssertNil(Fmt.daysUntil("2026-12-01", now: now))
    }

    func testHumanize() {
        XCTAssertEqual(Fmt.humanize("pause_no_purchases"), "Pause no purchases")
        XCTAssertEqual(Fmt.humanize("windowSpendCents"), "Window spend cents")
    }

    func testDateRangePresets() {
        let now = Fmt.dayFormatter.date(from: "2026-12-12")!
        XCTAssertEqual(DateRangePreset.last7.range(now: now).from, "2026-12-06")
        XCTAssertEqual(DateRangePreset.today.range(now: now).to, "2026-12-12")
    }
}

final class DecodingTests: XCTestCase {
    func testDashboardDecodes() throws {
        let json = """
        {"from":"2026-12-06","to":"2026-12-12",
         "site":{"id":"s","name":"Our Christmas Story","domain":"ourchristmasstory.org","currency":"USD","timezone":"America/New_York","attribution_window":"7d_click_1d_view","conversion_definition":"one_time_purchase","season_end_date":"2026-12-25"},
         "summary":{"currency":"usd","spend_cents":5000,"impressions":1800,"clicks":50,"link_clicks":40,
           "meta":{"purchases":2,"purchase_value_cents":9980,"cpa_cents":{"value":2500,"label":null},"roas":{"value":2,"label":null}},
           "stripe":{"purchases":0,"renewals":0,"gross_cents":0,"acquisition_gross_cents":0,"refunds_cents":0,"disputes_cents":0,"net_cents":0,
                     "cpa_cents":{"value":null,"label":"No purchases"},"roas":{"value":0,"label":null},"excluded_other_currency":0},
           "attribution_coverage":{"eligible":0,"with_attribution":0,"with_meta_identifiers":0,"capi_delivered":0,"ratio":null},
           "freshness":{"insights_fetched_at":"2026-12-12T11:00:00.123456+00:00"}},
         "series":[{"date":"2026-12-12","spend_cents":5000,"meta_purchases":2,"meta_purchase_value_cents":9980,"stripe_purchases":0,"stripe_revenue_cents":0}],
         "definitions":{"stripe_purchases":"..."},
         "sync":{"insights":{"finished_at":null,"status":"running","detail":null},"objects":null,"insights_stale":false}}
        """
        let d = try APIClient.decoder.decode(DashboardResponse.self, from: Data(json.utf8))
        XCTAssertEqual(d.summary.stripe.cpaCents.label, "No purchases")
        XCTAssertEqual(d.summary.meta.purchases, 2)
        XCTAssertEqual(d.site.seasonEndDate, "2026-12-25")
        XCTAssertEqual(d.series.count, 1)
    }

    func testJSONValueEvidence() throws {
        let v = try APIClient.decoder.decode(JSONValue.self, from: Data(#"{"window_spend_cents":6000,"stripe_purchases":0,"note":null}"#.utf8))
        XCTAssertEqual(v["windowSpendCents"]?.doubleValue, 6000)
        XCTAssertEqual(v.displayPairs.count, 3)
    }

    func testServerConfigValidation() {
        XCTAssertNil(ServerConfig.parse(urlString: "http://x.supabase.co", key: String(repeating: "a", count: 40)))
        XCTAssertNil(ServerConfig.parse(urlString: "https://x.supabase.co", key: "short"))
        let ok = ServerConfig.parse(urlString: "https://abc.supabase.co/", key: "sb_publishable_" + String(repeating: "a", count: 30))
        XCTAssertEqual(ok?.apiURL.absoluteString, "https://abc.supabase.co/functions/v1/metaadz-api")
    }

    func testAPIErrorMapping() {
        let body = Data(#"{"error":{"code":"kill_switch","message":"Kill switch is on."}}"#.utf8)
        XCTAssertEqual(APIError.from(status: 409, data: body), .server(code: "kill_switch", message: "Kill switch is on.", status: 409))
        XCTAssertTrue(APIError.from(status: 401, data: Data()).isAuth)
        if case .confirmationRequired = APIError.from(status: 428, data: body) {} else { XCTFail("428 should map to confirmationRequired") }
    }

    func testLocalDayUsesSiteTimezone() {
        let instant = Fmt.date("2026-12-13T03:30:00Z")!
        XCTAssertEqual(Fmt.localDay(timeZone: "America/New_York", now: instant), "2026-12-12")
        XCTAssertEqual(Fmt.localDay(offsetDays: -1, timeZone: "America/New_York", now: instant), "2026-12-11")
        XCTAssertEqual(Fmt.localDay(timeZone: "UTC", now: instant), "2026-12-13")
        XCTAssertEqual(Fmt.hourLabel(0), "12 AM")
        XCTAssertEqual(Fmt.hourLabel(13), "1 PM")
    }

    func testHourlyAndLiveSalesDecode() throws {
        let hourly = """
        {"date":"2026-12-12","timezone":"America/New_York","currency":"usd","filter":null,
         "hours":[{"hour":9,"spend_cents":700,"impressions":150,"clicks":4,"stripe_purchases":1,"stripe_revenue_cents":5990}],
         "totals":{"spend_cents":700,"impressions":150,"clicks":4,"stripe_purchases":1,"stripe_revenue_cents":5990},"insights_fetched_at":null}
        """.data(using: .utf8)!
        let h = try APIClient.decoder.decode(HourlyResponse.self, from: hourly)
        XCTAssertEqual(h.hours.first?.stripeRevenueCents, 5990)
        XCTAssertEqual(h.totals.spendCents, 700)

        let live = """
        {"since":"2026-12-12T05:00:00.000Z","timezone":"America/New_York","currency":"usd","totals":{"count":1,"revenue_cents":5990},
         "sales":[{"id":"p1","paid_at":"2026-12-12T15:00:00+00:00","amount_cents":5990,"currency":"usd","kind":"one_time","status":"paid","ad_name":null,"campaign_name":null,"attributed":false}]}
        """.data(using: .utf8)!
        let l = try APIClient.decoder.decode(LiveSalesResponse.self, from: live)
        XCTAssertEqual(l.sales.first?.amountCents, 5990)
        XCTAssertNil(l.sales.first?.adName)
        XCTAssertEqual(l.totals.revenueCents, 5990)
    }
}
