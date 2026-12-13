import Foundation

/// Client for the MetaAdz backend (`/functions/v1/metaadz-api`). Every request carries the user's Supabase JWT;
/// the server authorizes site ownership. The app never talks to Stripe or Meta directly.
public final class APIClient: Sendable {
    public let config: ServerConfig
    public let auth: AuthService
    private let session: URLSession

    public init(config: ServerConfig, auth: AuthService, session: URLSession = .shared) {
        self.config = config
        self.auth = auth
        self.session = session
    }

    public static let decoder: JSONDecoder = {
        let d = JSONDecoder()
        d.keyDecodingStrategy = .convertFromSnakeCase
        return d
    }()

    public static let encoder: JSONEncoder = {
        let e = JSONEncoder()
        e.keyEncodingStrategy = .convertToSnakeCase
        return e
    }()

    private func makeURL(_ path: String, query: [String: String?]) -> URL {
        var comps = URLComponents(url: config.apiURL.appendingPathComponent(path), resolvingAgainstBaseURL: false)!
        let items = query.compactMap { k, v in v.map { URLQueryItem(name: k, value: $0) } }.sorted { $0.name < $1.name }
        if !items.isEmpty { comps.queryItems = items }
        return comps.url!
    }

    public func raw(_ method: String, _ path: String, query: [String: String?] = [:], body: Data? = nil, retryOnAuth: Bool = true) async throws -> Data {
        var req = URLRequest(url: makeURL(path, query: query))
        req.httpMethod = method
        req.timeoutInterval = 90
        req.setValue(config.publishableKey, forHTTPHeaderField: "apikey")
        let token = try await auth.validAccessToken()
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        if let body {
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = body
        }
        let (data, resp): (Data, URLResponse)
        do { (data, resp) = try await session.data(for: req) } catch { throw APIError.network(error.localizedDescription) }
        let status = (resp as? HTTPURLResponse)?.statusCode ?? 0
        if status == 401 && retryOnAuth {
            try await auth.refresh()
            return try await raw(method, path, query: query, body: body, retryOnAuth: false)
        }
        guard (200..<300).contains(status) else { throw APIError.from(status: status, data: data) }
        return data
    }

    public func get<T: Decodable>(_ path: String, query: [String: String?] = [:]) async throws -> T {
        try decode(try await raw("GET", path, query: query))
    }

    public func send<T: Decodable>(_ method: String, _ path: String, query: [String: String?] = [:], body: [String: Any?] = [:]) async throws -> T {
        let clean = body.compactMapValues { $0 }
        let data = try JSONSerialization.data(withJSONObject: clean.mapValues(Self.jsonSafe))
        return try decode(try await raw(method, path, query: query, body: data))
    }

    /// Encodable bodies (rule conditions etc.) use snake_case keys.
    public func sendEncodable<B: Encodable, T: Decodable>(_ method: String, _ path: String, body: B) async throws -> T {
        try decode(try await raw(method, path, body: try Self.encoder.encode(body)))
    }

    private static func jsonSafe(_ v: Any) -> Any {
        if let d = v as? Date { return ISO8601DateFormatter().string(from: d) }
        if let j = v as? JSONValue, let data = try? encoder.encode(j), let obj = try? JSONSerialization.jsonObject(with: data, options: [.fragmentsAllowed]) { return obj }
        return v
    }

    private func decode<T: Decodable>(_ data: Data) throws -> T {
        do { return try Self.decoder.decode(T.self, from: data) } catch {
            throw APIError.decoding(String(describing: error).prefix(300).description)
        }
    }
}

// MARK: - Endpoints

public extension APIClient {
    func bootstrap() async throws -> Bootstrap { try await get("bootstrap") }

    func createSite(name: String, domain: String, preset: String?) async throws -> CreateSiteResponse {
        try await send("POST", "sites", body: ["name": name, "domain": domain, "preset": preset])
    }

    func updateSite(_ id: String, _ patch: [String: Any?]) async throws -> Site {
        try await send("PATCH", "sites/\(id)", body: patch)
    }

    func updateSettings(_ patch: [String: Any?]) async throws -> OwnerSettings {
        try await send("PATCH", "settings", body: patch)
    }

    func dashboard(siteId: String, from: String, to: String) async throws -> DashboardResponse {
        try await get("dashboard/summary", query: ["site_id": siteId, "from": from, "to": to])
    }

    func campaigns(siteId: String, from: String, to: String) async throws -> CampaignsResponse {
        try await get("campaigns", query: ["site_id": siteId, "from": from, "to": to])
    }

    func objectDetail(siteId: String, metaId: String, from: String, to: String, breakdowns: Bool) async throws -> ObjectDetail {
        try await get("objects/\(metaId)", query: ["site_id": siteId, "from": from, "to": to, "breakdowns": breakdowns ? "1" : nil])
    }

    /// 24 hourly buckets for `date` (YYYY-MM-DD in the site timezone; nil = today), optionally for one object.
    func hourly(siteId: String, date: String?, level: String? = nil, metaId: String? = nil) async throws -> HourlyResponse {
        try await get("reporting/hourly", query: ["site_id": siteId, "date": date, "level": level, "meta_id": metaId])
    }

    /// Sales since `since` (ISO; nil = start of today in the site timezone), newest first, max 100.
    func liveSales(siteId: String, since: String? = nil) async throws -> LiveSalesResponse {
        try await get("sales/live", query: ["site_id": siteId, "since": since])
    }

    func setStatus(siteId: String, metaId: String, status: String, confirm: Bool) async throws -> JSONValue {
        try await send("POST", "objects/\(metaId)/status", body: ["site_id": siteId, "status": status, "confirm": confirm])
    }

    func setBudget(siteId: String, metaId: String, dailyBudgetCents: Int, confirm: Bool) async throws -> JSONValue {
        try await send("POST", "objects/\(metaId)/budget", body: ["site_id": siteId, "daily_budget_cents": dailyBudgetCents, "confirm": confirm])
    }

    func sync(siteId: String, kind: String = "all", since: String? = nil) async throws -> SyncResponse {
        try await send("POST", "sync", body: ["site_id": siteId, "kind": kind, "since": since])
    }

    func conversions(siteId: String, before: String? = nil) async throws -> [Conversion] {
        try await get("conversions", query: ["site_id": siteId, "before": before, "limit": "50"])
    }

    func resendConversion(siteId: String, paymentId: String) async throws -> CapiSendResult {
        try await send("POST", "conversions/\(paymentId)/resend", body: ["site_id": siteId])
    }

    func sendTestEvent(siteId: String) async throws -> CapiSendResult {
        try await send("POST", "conversions/test-event", body: ["site_id": siteId])
    }

    func creatives(siteId: String) async throws -> [Creative] { try await get("creatives", query: ["site_id": siteId]) }

    func copyKit(siteId: String) async throws -> CopyKitResponse { try await get("copy-kit", query: ["site_id": siteId]) }

    func saveCreative(siteId: String, id: String?, fields: [String: Any?]) async throws -> Creative {
        var body = fields
        body["site_id"] = siteId
        if let id { return try await send("PATCH", "creatives/\(id)", body: body) }
        return try await send("POST", "creatives", body: body)
    }

    func approveCreative(siteId: String, id: String) async throws -> Creative {
        try await send("POST", "creatives/\(id)/approve", body: ["site_id": siteId])
    }

    func archiveCreative(siteId: String, id: String) async throws -> OKResponse {
        try await send("DELETE", "creatives/\(id)", body: ["site_id": siteId])
    }

    func seedCopyKit(siteId: String) async throws -> JSONValue {
        try await send("POST", "creatives/seed-copy-kit", body: ["site_id": siteId])
    }

    func generateCreatives(siteId: String, angle: String, count: Int, notes: String?) async throws -> [Creative] {
        try await send("POST", "creatives/generate", body: ["site_id": siteId, "angle": angle, "count": count, "notes": notes])
    }

    func adDrafts(siteId: String) async throws -> [AdDraft] { try await get("ads/drafts", query: ["site_id": siteId]) }

    func saveAdDraft(siteId: String, id: String?, fields: [String: Any?]) async throws -> AdDraft {
        var body = fields
        body["site_id"] = siteId
        if let id { return try await send("PATCH", "ads/drafts/\(id)", body: body) }
        return try await send("POST", "ads/drafts", body: body)
    }

    func validateAdDraft(siteId: String, id: String) async throws -> AdDraft {
        try await send("POST", "ads/drafts/\(id)/validate", body: ["site_id": siteId])
    }

    func publishAdDraft(siteId: String, id: String) async throws -> JSONValue {
        try await send("POST", "ads/drafts/\(id)/publish", body: ["site_id": siteId])
    }

    func rules(siteId: String) async throws -> RulesResponse { try await get("automation/rules", query: ["site_id": siteId]) }

    func saveRule(siteId: String, id: String?, fields: [String: Any?]) async throws -> Rule {
        var body = fields
        body["site_id"] = siteId
        if let id { return try await send("PATCH", "automation/rules/\(id)", body: body) }
        return try await send("POST", "automation/rules", body: body)
    }

    func deleteRule(siteId: String, id: String) async throws -> OKResponse {
        try await send("DELETE", "automation/rules/\(id)", body: ["site_id": siteId])
    }

    func evaluate(siteId: String) async throws -> EvaluateResponse {
        try await send("POST", "automation/evaluate", body: ["site_id": siteId])
    }

    func actions(siteId: String, status: String? = nil) async throws -> [AutomationAction] {
        try await get("automation/actions", query: ["site_id": siteId, "status": status])
    }

    func decide(siteId: String, actionId: String, decision: String, confirm: Bool = false) async throws -> AutomationAction {
        try await send("POST", "automation/actions/\(actionId)/\(decision)", body: ["site_id": siteId, "confirm": confirm])
    }

    func alerts() async throws -> [AlertItem] { try await get("alerts") }

    func ackAlert(_ id: String) async throws -> OKResponse { try await send("POST", "alerts/\(id)/ack") }

    func audit(siteId: String?) async throws -> [AuditEntry] { try await get("audit", query: ["site_id": siteId, "limit": "300"]) }

    func connections(siteId: String) async throws -> ConnectionsResponse { try await get("connections", query: ["site_id": siteId]) }

    func connectStripe(siteId: String, webhookSecret: String, secretKey: String?) async throws -> StripeConnectResponse {
        try await send("POST", "connections/stripe", body: ["site_id": siteId, "webhook_secret": webhookSecret, "secret_key": secretKey])
    }

    func testStripe(siteId: String) async throws -> JSONValue {
        try await send("POST", "connections/stripe/test", body: ["site_id": siteId])
    }

    func metaLoginURL(siteId: String) async throws -> URL {
        let r: RedirectURLResponse = try await get("connections/meta/start", query: ["site_id": siteId])
        guard let u = URL(string: r.url) else { throw APIError.decoding("login url") }
        return u
    }

    func connectMetaToken(siteId: String, token: String) async throws -> JSONValue {
        try await send("POST", "connections/meta/token", body: ["site_id": siteId, "access_token": token])
    }

    func setCapiToken(siteId: String, token: String) async throws -> OKResponse {
        try await send("POST", "connections/meta/capi-token", body: ["site_id": siteId, "access_token": token])
    }

    func metaAssets(siteId: String) async throws -> MetaAssetsResponse {
        try await get("connections/meta/assets", query: ["site_id": siteId])
    }

    func selectMetaAssets(siteId: String, adAccountId: String, pixelId: String?, pageId: String?, instagramId: String?) async throws -> JSONValue {
        try await send("POST", "connections/meta/select", body: ["site_id": siteId, "ad_account_id": adAccountId, "pixel_id": pixelId, "page_id": pageId, "instagram_actor_id": instagramId])
    }

    func disconnect(connectionId: String, revoke: Bool) async throws -> OKResponse {
        try await send("DELETE", "connections/\(connectionId)", query: ["revoke": revoke ? "true" : nil])
    }

    func export(siteId: String, kind: String, from: String, to: String) async throws -> Data {
        try await raw("GET", "export/\(kind)", query: ["site_id": siteId, "from": from, "to": to])
    }
}
