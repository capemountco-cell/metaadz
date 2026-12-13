import Foundation

/// QR sign-in: a signed-out device (the Mac) shows a QR code; a signed-in device (the iPhone) approves it.
public struct PairingStart: Decodable, Sendable, Equatable {
    public let pairingId: String
    public let pollSecret: String
    public let code: String
    public let expiresAt: String
    public let link: String

    public var expiresDate: Date { ISO8601DateFormatter.flexible(expiresAt) ?? Date().addingTimeInterval(170) }
}

public struct PairingInfo: Decodable, Sendable {
    public let deviceName: String
    public let code: String
    public let state: String
}

/// A sign-in request opened from a scanned QR code (metaadz://pair?id=..&code=..).
public struct PairingRequest: Identifiable, Hashable, Sendable {
    public let id: String
    public let code: String

    public init?(url: URL) {
        guard url.scheme == "metaadz", url.host == "pair",
              let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems,
              let id = items.first(where: { $0.name == "id" })?.value, UUID(uuidString: id) != nil,
              let code = items.first(where: { $0.name == "code" })?.value, code.count == 6, code.allSatisfy(\.isNumber)
        else { return nil }
        self.id = id
        self.code = code
    }
}

extension ISO8601DateFormatter {
    static func flexible(_ s: String) -> Date? {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let d = f.date(from: s) { return d }
        f.formatOptions = [.withInternetDateTime]
        return f.date(from: s)
    }
}

extension APIClient {
    /// Unauthenticated call (used only by the signed-out pairing flow).
    private func publicPost(_ path: String, body: [String: String]) async throws -> Data {
        var req = URLRequest(url: config.apiURL.appendingPathComponent(path))
        req.httpMethod = "POST"
        req.timeoutInterval = 30
        req.setValue(config.publishableKey, forHTTPHeaderField: "apikey")
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try JSONSerialization.data(withJSONObject: body)
        let (data, resp): (Data, URLResponse)
        do { (data, resp) = try await URLSession.shared.data(for: req) } catch { throw APIError.network(error.localizedDescription) }
        let status = (resp as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else { throw APIError.from(status: status, data: data) }
        return data
    }

    public func startPairing(deviceName: String) async throws -> PairingStart {
        let data = try await publicPost("pair/start", body: ["device_name": deviceName])
        do { return try Self.decoder.decode(PairingStart.self, from: data) } catch { throw APIError.decoding("pairing") }
    }

    /// Returns the pairing state ("pending", "approved", "expired", "consumed"). On "approved" the session is adopted.
    public func pollPairing(_ p: PairingStart) async throws -> String {
        let data = try await publicPost("pair/\(p.pairingId)/poll", body: ["poll_secret": p.pollSecret])
        guard let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any], let state = obj["state"] as? String else {
            throw APIError.decoding("pairing")
        }
        if state == "approved", let session = obj["session"] {
            try await auth.adopt(tokenResponse: try JSONSerialization.data(withJSONObject: session))
        }
        return state
    }

    public func pairingInfo(_ r: PairingRequest) async throws -> PairingInfo {
        try await get("pair/\(r.id)")
    }

    public func approvePairing(_ r: PairingRequest) async throws {
        let _: [String: Bool] = try await send("POST", "pair/\(r.id)/approve", body: ["code": r.code])
    }
}
