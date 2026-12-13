import Foundation

public struct AuthSession: Codable, Hashable, Sendable {
    public var accessToken: String
    public var refreshToken: String
    public var expiresAt: Date
    public var userId: String
    public var email: String?

    public var isExpiring: Bool { expiresAt.timeIntervalSinceNow < 60 }
}

/// Supabase Auth (GoTrue) over REST: email + password sign-in/sign-up, refresh, sign-out.
public actor AuthService {
    public let config: ServerConfig
    private let session: URLSession
    private var current: AuthSession?
    private var refreshTask: Task<AuthSession, Error>?
    private static let keychainAccount = "supabase-session"

    public init(config: ServerConfig, session: URLSession = .shared) {
        self.config = config
        self.session = session
        current = Self.storedSession()
    }

    /// The newest session saved by this app or its widget (they share it through the App Group,
    /// so a token refreshed in one process is never reused, revoked, by the other).
    private static func storedSession() -> AuthSession? {
        let dec = JSONDecoder()
        let kc = Keychain.get(account: keychainAccount).flatMap { try? dec.decode(AuthSession.self, from: $0) }
        let shared = SharedStore.defaults.data(forKey: sharedKey).flatMap { try? dec.decode(AuthSession.self, from: $0) }
        switch (kc, shared) {
        case let (a?, b?): return a.expiresAt >= b.expiresAt ? a : b
        case let (a?, nil): return a
        case let (nil, b?): return b
        default: return nil
        }
    }

    private static let sharedKey = "metaadz.sharedSession"

    private func reloadStored() {
        if let s = Self.storedSession(), s.expiresAt > (current?.expiresAt ?? .distantPast) { current = s }
    }

    public var currentSession: AuthSession? {
        reloadStored()
        return current
    }

    private struct TokenResponse: Decodable {
        let access_token: String
        let refresh_token: String
        let expires_in: Double
        struct User: Decodable { let id: String; let email: String? }
        let user: User
    }

    private func post(_ path: String, query: [URLQueryItem] = [], body: [String: String]) async throws -> Data {
        var comps = URLComponents(url: config.authURL.appendingPathComponent(path), resolvingAgainstBaseURL: false)!
        if !query.isEmpty { comps.queryItems = query }
        var req = URLRequest(url: comps.url!)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.setValue(config.publishableKey, forHTTPHeaderField: "apikey")
        if let token = current?.accessToken, path == "logout" {
            req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        }
        req.httpBody = try JSONSerialization.data(withJSONObject: body)
        let (data, resp): (Data, URLResponse)
        do { (data, resp) = try await session.data(for: req) } catch { throw APIError.network(error.localizedDescription) }
        let status = (resp as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else {
            struct GoTrueError: Decodable { let error_description: String?; let msg: String?; let message: String? }
            let e = try? JSONDecoder().decode(GoTrueError.self, from: data)
            let msg = e?.error_description ?? e?.msg ?? e?.message ?? "Sign-in failed (\(status))."
            throw status == 400 || status == 401 ? APIError.unauthenticated(msg) : APIError.server(code: "auth", message: msg, status: status)
        }
        return data
    }

    private func store(_ data: Data) throws -> AuthSession {
        let t: TokenResponse
        do { t = try JSONDecoder().decode(TokenResponse.self, from: data) } catch { throw APIError.decoding("auth token") }
        let s = AuthSession(accessToken: t.access_token, refreshToken: t.refresh_token, expiresAt: Date().addingTimeInterval(t.expires_in), userId: t.user.id, email: t.user.email)
        current = s
        if let encoded = try? JSONEncoder().encode(s) {
            Keychain.set(encoded, account: Self.keychainAccount)
            SharedStore.defaults.set(encoded, forKey: Self.sharedKey)
        }
        return s
    }

    /// Adopts a session handed over by the server (QR sign-in). Same JSON shape as GoTrue's token response.
    @discardableResult
    public func adopt(tokenResponse data: Data) throws -> AuthSession {
        try store(data)
    }

    @discardableResult
    public func signIn(email: String, password: String) async throws -> AuthSession {
        let data = try await post("token", query: [URLQueryItem(name: "grant_type", value: "password")], body: ["email": email, "password": password])
        return try store(data)
    }

    /// Returns a session when email confirmation is disabled, otherwise nil (check your inbox).
    public func signUp(email: String, password: String) async throws -> AuthSession? {
        let data = try await post("signup", body: ["email": email, "password": password])
        return try? store(data)
    }

    public func validAccessToken() async throws -> String {
        reloadStored()
        guard let s = current else { throw APIError.unauthenticated("Sign in required.") }
        if !s.isExpiring { return s.accessToken }
        return try await refresh().accessToken
    }

    @discardableResult
    public func refresh() async throws -> AuthSession {
        if let task = refreshTask { return try await task.value }
        let before = current?.accessToken
        reloadStored()
        // The widget (or app) already refreshed: use its new token instead of spending the old refresh token.
        if let s = current, s.accessToken != before, !s.isExpiring { return s }
        guard let s = current else { throw APIError.unauthenticated("Sign in required.") }
        let task = Task { () throws -> AuthSession in
            let data = try await self.post("token", query: [URLQueryItem(name: "grant_type", value: "refresh_token")], body: ["refresh_token": s.refreshToken])
            return try await self.store(data)
        }
        refreshTask = task
        defer { refreshTask = nil }
        do {
            return try await task.value
        } catch {
            if case APIError.unauthenticated = error { clear() }
            throw error
        }
    }

    public func signOut() async {
        _ = try? await post("logout", body: [:])
        clear()
    }

    private func clear() {
        current = nil
        Keychain.delete(account: Self.keychainAccount)
        SharedStore.defaults.removeObject(forKey: Self.sharedKey)
    }
}
