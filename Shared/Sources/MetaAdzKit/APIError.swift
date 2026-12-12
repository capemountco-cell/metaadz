import Foundation

public enum APIError: LocalizedError, Equatable, Sendable {
    case notConfigured
    case unauthenticated(String)
    case forbidden(String)
    case notFound(String)
    case confirmationRequired(String)
    case server(code: String, message: String, status: Int)
    case network(String)
    case decoding(String)

    public var errorDescription: String? {
        switch self {
        case .notConfigured: return "Server isn't configured yet."
        case .unauthenticated(let m): return m
        case .forbidden(let m): return m
        case .notFound(let m): return m
        case .confirmationRequired(let m): return m
        case .server(_, let m, _): return m
        case .network(let m): return "Can't reach the server. \(m)"
        case .decoding(let m): return "Unexpected response from the server. \(m)"
        }
    }

    public var isAuth: Bool {
        if case .unauthenticated = self { return true }
        return false
    }

    public var isPermissionDenied: Bool {
        if case .forbidden = self { return true }
        if case .server(let code, _, _) = self { return code == "meta_auth" }
        return false
    }

    static func from(status: Int, data: Data) -> APIError {
        struct Envelope: Decodable { struct E: Decodable { let code: String; let message: String }; let error: E? }
        let env = try? JSONDecoder().decode(Envelope.self, from: data)
        let code = env?.error?.code ?? "http_\(status)"
        let msg = env?.error?.message ?? HTTPURLResponse.localizedString(forStatusCode: status).capitalized
        switch status {
        case 401: return .unauthenticated(msg)
        case 403: return .forbidden(msg)
        case 404: return .notFound(msg)
        case 428: return .confirmationRequired(msg)
        default: return .server(code: code, message: msg, status: status)
        }
    }
}
