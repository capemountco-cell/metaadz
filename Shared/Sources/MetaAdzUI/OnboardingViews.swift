import MetaAdzKit
import SwiftUI

/// Chooses between setup, sign-in and the platform's main content.
public struct MetaAdzRoot<Content: View>: View {
    @Environment(AppModel.self) private var app
    let content: () -> Content

    public init(@ViewBuilder content: @escaping () -> Content) { self.content = content }

    public var body: some View {
        Group {
            switch app.phase {
            case .launching: ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
            case .needsServer: ServerSetupView()
            case .signedOut: SignInView()
            case .ready: content()
            }
        }
        .appToasts()
        .sheet(item: Binding(get: { app.pendingPairing }, set: { app.pendingPairing = $0 })) { PairingConfirmView(request: $0) }
        .task { if app.phase == .launching { await app.start() } }
        .onOpenURL { app.handle(url: $0) }
    }
}

public struct ServerSetupView: View {
    @Environment(AppModel.self) private var app
    @State private var url = ""
    @State private var key = ""
    @State private var error: String?

    public init() {}

    public var body: some View {
        NavigationStack {
            Form {
                Section {
                    Text("Connect the app to your MetaAdz backend (your Supabase project). These values identify the project; they are not secret. Stripe, Meta and AI keys stay on the server.")
                        .font(.callout)
                        .foregroundStyle(.secondary)
                }
                Section("Supabase project") {
                    TextField("https://<project-ref>.supabase.co", text: $url)
                        .autocorrectionDisabled()
                        #if os(iOS)
                        .textContentType(.URL)
                        .keyboardType(.URL)
                        .textInputAutocapitalization(.never)
                        #endif
                    TextField("Publishable (anon) key", text: $key, axis: .vertical)
                        .autocorrectionDisabled()
                        #if os(iOS)
                        .textInputAutocapitalization(.never)
                        #endif
                }
                if let error { Text(error).foregroundStyle(Theme.critical).font(.footnote) }
                Button("Continue") {
                    guard let cfg = ServerConfig.parse(urlString: url, key: key) else {
                        error = "Enter an https URL and the full publishable key from Supabase → Project Settings → API."
                        return
                    }
                    Task { await app.configure(cfg) }
                }
                .buttonStyle(.borderedProminent)
                .frame(maxWidth: .infinity, alignment: .center)
            }
            .formStyle(.grouped)
            .navigationTitle("Set up MetaAdz")
        }
    }
}

public struct SignInView: View {
    @Environment(AppModel.self) private var app
    @State private var email = ""
    @State private var password = ""
    @State private var creating = false
    @State private var busy = false
    @State private var message: String?

    public init() {}

    public var body: some View {
        NavigationStack {
            Form {
                Section {
                    VStack(alignment: .leading, spacing: 6) {
                        Text("MetaAdz").font(.largeTitle.bold()).foregroundStyle(Theme.navy)
                        Text("Stripe-confirmed sales next to your Meta ads.").foregroundStyle(.secondary)
                    }
                    .padding(.vertical, 6)
                }
                #if os(macOS)
                if !creating { QRSignInSection() }
                #endif
                Section(creating ? "Create account" : "Sign in with email") {
                    TextField("Email", text: $email)
                        .autocorrectionDisabled()
                        #if os(iOS)
                        .textContentType(.username)
                        .keyboardType(.emailAddress)
                        .textInputAutocapitalization(.never)
                        #endif
                    SecureField("Password", text: $password)
                        #if os(iOS)
                        .textContentType(creating ? .newPassword : .password)
                        #endif
                }
                if let message { Text(message).font(.footnote).foregroundStyle(.secondary) }
                Section {
                    Button(creating ? "Create account" : "Sign in") { Task { await submit() } }
                        .buttonStyle(.borderedProminent)
                        .disabled(busy || email.isEmpty || password.count < 8)
                    Button(creating ? "I already have an account" : "Create an account") { creating.toggle() }
                        .buttonStyle(.borderless)
                    Button("Change server", role: .destructive) { Task { await app.resetServer() } }
                        .buttonStyle(.borderless)
                        .font(.footnote)
                }
            }
            .formStyle(.grouped)
            .navigationTitle(creating ? "Create account" : "Sign in")
            .overlay { if busy { ProgressView() } }
        }
    }

    private func submit() async {
        busy = true
        defer { busy = false }
        do {
            if creating {
                let signedIn = try await app.signUp(email: email, password: password)
                if !signedIn { message = "Check your email to confirm the account, then sign in." ; creating = false }
            } else {
                try await app.signIn(email: email, password: password)
            }
        } catch {
            message = (error as? APIError)?.errorDescription ?? error.localizedDescription
        }
    }
}

public struct AddSiteView: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @State private var name = "Our Christmas Story"
    @State private var domain = "ourchristmasstory.org"
    @State private var busy = false
    @State private var error: String?

    public init() {}

    public var body: some View {
        Form {
            Section {
                Text("Add the website whose Stripe sales and Meta ads you want to track. Our Christmas Story comes with its copy kit, compliance rules and a season end date preloaded.")
                    .font(.callout).foregroundStyle(.secondary)
            }
            Section("Website") {
                TextField("Name", text: $name)
                TextField("Domain", text: $domain)
                    .autocorrectionDisabled()
                    #if os(iOS)
                    .textInputAutocapitalization(.never)
                    .keyboardType(.URL)
                    #endif
            }
            if let error { Text(error).foregroundStyle(Theme.critical).font(.footnote) }
            Button("Add site") { Task { await add() } }
                .buttonStyle(.borderedProminent)
                .disabled(busy || name.isEmpty || domain.isEmpty)
        }
        .formStyle(.grouped)
        .navigationTitle("Add a site")
    }

    private func add() async {
        guard let api = app.api else { return }
        busy = true
        defer { busy = false }
        do {
            let isOCS = domain.lowercased().contains("ourchristmasstory.org")
            let r = try await api.createSite(name: name, domain: domain, preset: isOCS ? "ourchristmasstory" : nil)
            app.selectedSiteId = r.site.id
            await app.reloadBootstrap()
            app.notify(r.seededCreatives > 0 ? "Site added with \(r.seededCreatives) copy-kit ad drafts." : "Site added.")
            dismiss()
        } catch {
            self.error = (error as? APIError)?.errorDescription ?? error.localizedDescription
        }
    }
}
