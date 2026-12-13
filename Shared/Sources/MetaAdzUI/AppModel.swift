import Foundation
import MetaAdzKit
import Observation
import SwiftUI

public enum AppPhase: Equatable {
    case launching
    case needsServer
    case signedOut
    case ready
}

/// App-wide state shared by the iOS and macOS apps.
@MainActor
@Observable
public final class AppModel {
    public private(set) var phase: AppPhase = .launching
    public private(set) var config: ServerConfig?
    public private(set) var api: APIClient?
    public private(set) var bootstrap: Bootstrap?
    public var bootstrapError: APIError?
    public var range: DateRangePreset = .last7
    public var toast: String?
    public var selectedSiteId: String? {
        didSet { UserDefaults.standard.set(selectedSiteId, forKey: "metaadz.selectedSite") }
    }
    /// A QR sign-in request scanned on this (signed-in) device, waiting for the user to confirm.
    public var pendingPairing: PairingRequest?
    /// Bumped to make screens reload (after a connection change, publish, etc.).
    public private(set) var refreshToken = 0

    public init() {
        selectedSiteId = UserDefaults.standard.string(forKey: "metaadz.selectedSite")
    }

    // MARK: Derived

    public var sites: [Site] { bootstrap?.sites ?? [] }
    public var site: Site? {
        sites.first { $0.id == selectedSiteId } ?? sites.first { $0.isPrimary } ?? sites.first
    }
    public var settings: OwnerSettings? { bootstrap?.settings }
    public var dates: (from: String, to: String) { range.range() }

    public func connection(_ provider: String) -> Connection? {
        guard let site else { return nil }
        return bootstrap?.connections.first { $0.siteId == site.id && $0.provider == provider && $0.status != "revoked" }
    }

    // MARK: Lifecycle

    public func start() async {
        guard let cfg = ServerConfig.load() else {
            phase = .needsServer
            return
        }
        await use(cfg)
    }

    public func configure(_ cfg: ServerConfig) async {
        cfg.save()
        await use(cfg)
    }

    public func resetServer() async {
        if let auth = api?.auth { await auth.signOut() }
        ServerConfig.clear()
        config = nil
        api = nil
        bootstrap = nil
        phase = .needsServer
    }

    private func use(_ cfg: ServerConfig) async {
        config = cfg
        let auth = AuthService(config: cfg)
        api = APIClient(config: cfg, auth: auth)
        if await auth.currentSession != nil {
            phase = .ready
            await reloadBootstrap()
        } else {
            phase = .signedOut
        }
    }

    public func signIn(email: String, password: String) async throws {
        guard let api else { throw APIError.notConfigured }
        try await api.auth.signIn(email: email, password: password)
        phase = .ready
        await reloadBootstrap()
    }

    /// Returns true if signed in immediately, false if email confirmation is required.
    public func signUp(email: String, password: String) async throws -> Bool {
        guard let api else { throw APIError.notConfigured }
        if try await api.auth.signUp(email: email, password: password) != nil {
            phase = .ready
            await reloadBootstrap()
            return true
        }
        return false
    }

    /// Called on the Mac once the iPhone approved the QR sign-in and the session was adopted.
    public func didPairSignIn() async {
        phase = .ready
        await reloadBootstrap()
    }

    public func signOut() async {
        if let auth = api?.auth { await auth.signOut() }
        bootstrap = nil
        phase = .signedOut
    }

    public func reloadBootstrap() async {
        guard let api else { return }
        do {
            bootstrap = try await api.bootstrap()
            bootstrapError = nil
            if site == nil || !sites.contains(where: { $0.id == selectedSiteId }) {
                selectedSiteId = site?.id
            }
            refreshToken += 1
        } catch let e as APIError {
            bootstrapError = e
            if e.isAuth { phase = .signedOut }
        } catch {
            bootstrapError = .network(error.localizedDescription)
        }
    }

    public func handle(error: Error) {
        let e = (error as? APIError) ?? .network(error.localizedDescription)
        if e.isAuth { phase = .signedOut }
        toast = e.errorDescription
    }

    public func notify(_ message: String) { toast = message }

    public func bump() { refreshToken += 1 }

    /// metaadz://meta-connected?status=ok&site_id=...
    public func handle(url: URL) {
        guard url.scheme == "metaadz" else { return }
        if let request = PairingRequest(url: url) {
            if phase == .ready { pendingPairing = request } else { toast = "Sign in on this device first, then scan the code again." }
            return
        }
        if url.host == "meta-connected" {
            let ok = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "status" }?.value == "ok"
            toast = ok ? "Meta connected. Now choose the ad account, Pixel and Page." : "Meta connection was cancelled."
            Task { await reloadBootstrap() }
        }
    }
}
