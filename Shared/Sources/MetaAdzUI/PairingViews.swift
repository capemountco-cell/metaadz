import CoreImage
import CoreImage.CIFilterBuiltins
import MetaAdzKit
import SwiftUI
#if canImport(UIKit)
import UIKit
#endif

/// Signed-out screen section: shows a QR code that a signed-in iPhone scans to sign this device in.
struct QRSignInSection: View {
    @Environment(AppModel.self) private var app
    @State private var pairing: PairingStart?
    @State private var status = "Getting a code…"
    @State private var failed = false

    var body: some View {
        Section {
            VStack(spacing: 12) {
                if let pairing, let image = QRCode.image(pairing.link) {
                    image
                        .interpolation(.none)
                        .resizable()
                        .scaledToFit()
                        .frame(width: 220, height: 220)
                        .padding(10)
                        .background(Color.white, in: RoundedRectangle(cornerRadius: 12))
                        .accessibilityLabel("Sign-in QR code")
                    Text("Code \(pairing.code.prefix(3)) \(pairing.code.suffix(3))")
                        .font(.title3.monospacedDigit().bold())
                } else {
                    ProgressView().frame(width: 220, height: 220)
                }
                Text(status).font(.callout).foregroundStyle(.secondary).multilineTextAlignment(.center)
                if failed { Button("Try again") { Task { await run() } } }
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 8)
        } header: {
            Text("Sign in with your iPhone")
        } footer: {
            Text("Open the Camera on your iPhone, point it at the code, tap the MetaAdz link, then tap Confirm. Your iPhone must already be signed in.")
        }
        .task { await run() }
    }

    private func run() async {
        failed = false
        guard let api = app.api else { return }
        while !Task.isCancelled {
            do {
                let p = try await api.startPairing(deviceName: Self.deviceName)
                pairing = p
                status = "Waiting for your iPhone…"
                // Poll every 2 seconds until approved or expired, then refresh the code.
                while !Task.isCancelled && Date() < p.expiresDate {
                    try await Task.sleep(for: .seconds(2))
                    let state = try await api.pollPairing(p)
                    if state == "approved" {
                        status = "Signed in."
                        await app.didPairSignIn()
                        return
                    }
                    if state == "expired" || state == "consumed" { break }
                }
                status = "Code refreshed."
            } catch is CancellationError {
                return
            } catch {
                status = (error as? APIError)?.errorDescription ?? error.localizedDescription
                failed = true
                return
            }
        }
    }

    static var deviceName: String {
        #if os(macOS)
        Host.current().localizedName ?? "Mac"
        #else
        UIDevice.current.name
        #endif
    }
}

/// Signed-in device: confirm a scanned QR sign-in request.
struct PairingConfirmView: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    let request: PairingRequest
    @State private var info: PairingInfo?
    @State private var error: String?
    @State private var busy = false

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    VStack(alignment: .leading, spacing: 8) {
                        Label(info.map { "Sign in on \($0.deviceName)?" } ?? "Sign in on another device?", systemImage: "desktopcomputer")
                            .font(.headline)
                        Text("Check that this code matches the one on your Mac:").foregroundStyle(.secondary)
                        Text("\(request.code.prefix(3)) \(request.code.suffix(3))").font(.largeTitle.monospacedDigit().bold())
                        Text("Only confirm if you just showed this code on your own computer.").font(.footnote).foregroundStyle(.secondary)
                    }
                    .padding(.vertical, 4)
                }
                if let error { Text(error).foregroundStyle(Theme.critical) }
                Section {
                    Button("Confirm sign-in") { Task { await approve() } }
                        .buttonStyle(.borderedProminent)
                        .disabled(busy || info?.state != "pending")
                    Button("Cancel", role: .cancel) { dismiss() }
                }
            }
            .formStyle(.grouped)
            .navigationTitle("Sign in")
            .task { await load() }
        }
    }

    private func load() async {
        guard let api = app.api else { return }
        do {
            let i = try await api.pairingInfo(request)
            info = i
            if i.state != "pending" { error = "This code has expired. Show a new one on your Mac and scan again." }
        } catch { self.error = (error as? APIError)?.errorDescription ?? error.localizedDescription }
    }

    private func approve() async {
        guard let api = app.api else { return }
        busy = true
        defer { busy = false }
        do {
            try await api.approvePairing(request)
            app.notify("Your Mac is now signed in.")
            dismiss()
        } catch { self.error = (error as? APIError)?.errorDescription ?? error.localizedDescription }
    }
}

enum QRCode {
    static func image(_ text: String) -> Image? {
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(text.utf8)
        filter.correctionLevel = "M"
        guard let output = filter.outputImage?.transformed(by: CGAffineTransform(scaleX: 10, y: 10)),
              let cg = CIContext().createCGImage(output, from: output.extent) else { return nil }
        return Image(decorative: cg, scale: 1)
    }
}
