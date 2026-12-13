import Foundation

/// Where the backend lives. The Supabase URL and publishable (anon) key are NOT secrets: they only
/// identify the project; all data access is enforced server-side by auth + RLS. No Stripe, Meta or AI
/// secrets ever ship in the app.
public struct ServerConfig: Codable, Hashable, Sendable {
    public var supabaseURL: URL
    public var publishableKey: String

    public init(supabaseURL: URL, publishableKey: String) {
        self.supabaseURL = supabaseURL
        self.publishableKey = publishableKey
    }

    public var functionsURL: URL { supabaseURL.appendingPathComponent("functions/v1") }
    public var apiURL: URL { functionsURL.appendingPathComponent("metaadz-api") }
    public var authURL: URL { supabaseURL.appendingPathComponent("auth/v1") }

    private static let defaultsKey = "metaadz.serverConfig"

    /// Saved config, else values baked into Info.plist at build time (MetaAdzSupabaseURL / MetaAdzPublishableKey).
    public static func load(bundle: Bundle = .main, defaults: UserDefaults = .standard) -> ServerConfig? {
        if let data = defaults.data(forKey: defaultsKey), let cfg = try? JSONDecoder().decode(ServerConfig.self, from: data) {
            return cfg
        }
        guard let urlString = bundle.object(forInfoDictionaryKey: "MetaAdzSupabaseURL") as? String,
              let url = URL(string: urlString), url.scheme == "https",
              let key = bundle.object(forInfoDictionaryKey: "MetaAdzPublishableKey") as? String, !key.isEmpty
        else { return nil }
        return ServerConfig(supabaseURL: url, publishableKey: key)
    }

    public func save(defaults: UserDefaults = .standard) {
        if let data = try? JSONEncoder().encode(self) { defaults.set(data, forKey: Self.defaultsKey) }
    }

    public static func clear(defaults: UserDefaults = .standard) {
        defaults.removeObject(forKey: defaultsKey)
    }

    /// Validates user-entered values.
    public static func parse(urlString: String, key: String) -> ServerConfig? {
        let trimmed = urlString.trimmingCharacters(in: .whitespacesAndNewlines).trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard let url = URL(string: trimmed), url.scheme == "https", url.host != nil else { return nil }
        let k = key.trimmingCharacters(in: .whitespacesAndNewlines)
        guard k.count > 20 else { return nil }
        return ServerConfig(supabaseURL: url, publishableKey: k)
    }
}
