import AuthenticationServices
import MetaAdzKit
import SwiftUI
import UniformTypeIdentifiers

public struct SettingsScreen: View {
    @Environment(AppModel.self) private var app
    @State private var addingSite = false
    @State private var confirmSignOut = false

    public init() {}

    public var body: some View {
        List {
            if let site = app.site {
                Section("Site · \(site.domain)") {
                    NavigationLink { SiteSettingsView(site: site) } label: { Label("Site & conversion", systemImage: "globe") }
                    NavigationLink { TrackerView(site: site) } label: { Label("Website tracker", systemImage: "chevron.left.forwardslash.chevron.right") }
                }
                Section("Connections") {
                    NavigationLink { StripeConnectView(site: site) } label: {
                        HStack { Label("Stripe", systemImage: "creditcard"); Spacer(); StatusBadge(app.connection("stripe")?.status ?? "not connected") }
                    }
                    NavigationLink { MetaConnectView(site: site) } label: {
                        HStack { Label("Meta", systemImage: "megaphone"); Spacer(); StatusBadge(app.connection("meta")?.status ?? "not connected") }
                    }
                }
                Section("Data") {
                    NavigationLink { ExportView(site: site) } label: { Label("Export CSV", systemImage: "square.and.arrow.up") }
                    NavigationLink { AuditLogScreen() } label: { Label("Audit log", systemImage: "list.bullet.rectangle") }
                    NavigationLink { PrivacyView(site: site) } label: { Label("Visitor data deletion", systemImage: "hand.raised") }
                }
            }
            Section("Account") {
                NavigationLink { GuardrailsEditor() } label: { Label("Automation guardrails", systemImage: "shield.lefthalf.filled") }
                Button { addingSite = true } label: { Label("Add a site", systemImage: "plus.circle") }
                Button("Sign out", role: .destructive) { confirmSignOut = true }
                Button("Change server…") { Task { await app.resetServer() } }
            }
            Section {
                Text("Stripe, Meta and AI keys are stored encrypted on your server and never kept on this device.")
                    .font(.footnote).foregroundStyle(.secondary)
            }
        }
        .navigationTitle("Settings")
        .sheet(isPresented: $addingSite) {
            NavigationStack { AddSiteView() }
                #if os(macOS)
                .frame(minWidth: 460, minHeight: 360)
                #endif
        }
        .confirmationDialog("Sign out?", isPresented: $confirmSignOut) {
            Button("Sign out", role: .destructive) { Task { await app.signOut() } }
        }
    }
}

struct SiteSettingsView: View {
    @Environment(AppModel.self) private var app
    let site: Site
    @State private var name = ""
    @State private var definition = "one_time_purchase"
    @State private var renewals = false
    @State private var capi = true
    @State private var testCode = ""
    @State private var hasSeasonEnd = false
    @State private var seasonEnd = Date()
    @State private var loaded = false
    @State private var busy = false

    var body: some View {
        Form {
            Section("Site") {
                TextField("Name", text: $name)
                KeyValueRow("Domain", site.domain)
                KeyValueRow("Currency", site.currency.uppercased())
                KeyValueRow("Timezone", site.timezone)
                KeyValueRow("Attribution window", site.attributionWindow)
            }
            Section {
                Picker("Counts as a purchase", selection: $definition) {
                    Text("One-time purchase").tag("one_time_purchase")
                    Text("First subscription payment").tag("first_subscription_payment")
                    Text("Any paid checkout").tag("any_paid_checkout")
                }
                Toggle("Send renewals to Meta (as RecurringPayment)", isOn: $renewals)
            } header: { Text("Conversion definition") } footer: {
                Text("Only Stripe-confirmed payments count. Renewals never count as new purchases in CPA or ROAS.")
            }
            Section {
                Toggle("Send purchases with Conversions API", isOn: $capi)
                TextField("Test event code (optional)", text: $testCode).autocorrectionDisabled()
            } header: { Text("Meta Conversions API") } footer: {
                Text("While a test event code is set, events appear in Events Manager → Test events. Clear it before going live.")
            }
            Section {
                Toggle("Season ends", isOn: $hasSeasonEnd)
                if hasSeasonEnd { DatePicker("End date", selection: $seasonEnd, displayedComponents: .date) }
            } header: { Text("Season") } footer: {
                Text("Scaling stops before this date and the season-end rule can pause everything when it arrives.")
            }
            Section { Button("Save") { Task { await save() } }.buttonStyle(.borderedProminent).disabled(busy) }
        }
        .formStyle(.grouped)
        .navigationTitle("Site & conversion")
        .onAppear {
            guard !loaded else { return }
            loaded = true
            name = site.name; definition = site.conversionDefinition; renewals = site.sendCapiForRenewals
            capi = site.capiEnabled; testCode = site.capiTestEventCode ?? ""
            if let s = site.seasonEndDate, let d = Fmt.date(s) { hasSeasonEnd = true; seasonEnd = d }
        }
    }

    private func save() async {
        guard let api = app.api else { return }
        busy = true
        defer { busy = false }
        let patch: [String: Any?] = [
            "name": name, "conversion_definition": definition, "send_capi_for_renewals": renewals, "capi_enabled": capi,
            "capi_test_event_code": testCode.trimmingCharacters(in: .whitespaces), "season_end_date": hasSeasonEnd ? Fmt.isoDay(seasonEnd) : "",
        ]
        do {
            _ = try await api.updateSite(site.id, patch)
            await app.reloadBootstrap()
            app.notify("Saved.")
        } catch { app.handle(error: error) }
    }
}

struct TrackerView: View {
    @Environment(AppModel.self) private var app
    let site: Site
    @State private var info: ConnectionsResponse?

    var snippet: String {
        let endpoint = info?.tracker.endpoint ?? "https://<project-ref>.supabase.co/functions/v1/metaadz-track"
        return """
        <script async src="https://\(site.domain)/metaadz-tracker.js"
                data-site-key="\(site.publicKey)"
                data-endpoint="\(endpoint)"
                data-consent="unknown"></script>
        """
    }

    var body: some View {
        Form {
            Section {
                Text(snippet).font(.caption.monospaced()).textSelection(.enabled)
                Button("Copy snippet", systemImage: "doc.on.doc") { Clipboard.copy(snippet); app.notify("Copied.") }
            } header: { Text("1 · Add to every page") } footer: {
                Text("Place after the Meta Pixel base code and host metaadz-tracker.js on the site (see web/INTEGRATION.md).")
            }
            Section {
                Text("const meta = window.MetaAdz ? window.MetaAdz.checkoutMetadata() : {};").font(.caption.monospaced()).textSelection(.enabled)
                Text("Send it to your server and put it in the Checkout Session's metadata and client_reference_id.").font(.caption)
            } header: { Text("2 · Pass attribution into Stripe Checkout") }
            Section {
                Text("MetaAdz.trackPurchase({ value, currency, checkoutSessionId })").font(.caption.monospaced()).textSelection(.enabled)
                Text("Fires the browser Pixel Purchase with the same event_id the server sends, so Meta deduplicates.").font(.caption)
            } header: { Text("3 · On the success page") }
            Section("Site key") { KeyValueRow("Public key", site.publicKey) }
        }
        .formStyle(.grouped)
        .navigationTitle("Website tracker")
        .task { info = try? await app.api?.connections(siteId: site.id) }
    }
}

struct StripeConnectView: View {
    @Environment(AppModel.self) private var app
    let site: Site
    @State private var info: ConnectionsResponse?
    @State private var webhookSecret = ""
    @State private var restrictedKey = ""
    @State private var busy = false
    @State private var testResult: String?

    var body: some View {
        Form {
            if let i = info {
                Section {
                    Text(i.stripeWebhook.url).font(.caption.monospaced()).textSelection(.enabled)
                    Button("Copy webhook URL", systemImage: "doc.on.doc") { Clipboard.copy(i.stripeWebhook.url); app.notify("Copied.") }
                    Text("Events: " + i.stripeWebhook.events.joined(separator: ", ")).font(.caption).foregroundStyle(.secondary)
                } header: { Text("1 · Create a webhook endpoint in Stripe") } footer: {
                    Text("Stripe Dashboard → Developers → Webhooks → Add endpoint. Use this URL and select these events.")
                }
            }
            Section {
                SecureField("Signing secret (whsec_…)", text: $webhookSecret)
                SecureField("Restricted key, read-only (rk_…) — optional", text: $restrictedKey)
                Button("Save securely") { Task { await connect() } }
                    .buttonStyle(.borderedProminent)
                    .disabled(busy || !webhookSecret.hasPrefix("whsec_"))
            } header: { Text("2 · Paste the signing secret") } footer: {
                Text("Sent once over HTTPS to your server, encrypted there, and never stored on this device. The optional restricted key lets the server look up line items and refunds.")
            }
            if let c = app.connection("stripe") {
                Section("Status") {
                    KeyValueRow("Status", c.status)
                    if let d = c.statusDetail { Text(d).font(.caption).foregroundStyle(.secondary) }
                    if let last = info?.stripeWebhook.lastEvent, let t = last["receivedAt"]?.stringValue {
                        KeyValueRow("Last event", "\(last["type"]?.stringValue ?? "") · \(Fmt.relative(t))")
                    }
                    Button("Test connection") { Task { await test() } }
                    if let r = testResult { Text(r).font(.caption) }
                }
            }
        }
        .formStyle(.grouped)
        .navigationTitle("Stripe")
        .task { await load() }
    }

    private func load() async { info = try? await app.api?.connections(siteId: site.id) }

    private func connect() async {
        guard let api = app.api else { return }
        busy = true
        defer { busy = false }
        do {
            let r = try await api.connectStripe(siteId: site.id, webhookSecret: webhookSecret, secretKey: restrictedKey.isEmpty ? nil : restrictedKey)
            webhookSecret = ""; restrictedKey = ""
            app.notify(r.livemode ? "Stripe connected (live)." : "Stripe connected (test mode).")
            await app.reloadBootstrap()
            await load()
        } catch { app.handle(error: error) }
    }

    private func test() async {
        guard let api = app.api else { return }
        do {
            let r = try await api.testStripe(siteId: site.id)
            testResult = r.displayPairs.map { "\(Fmt.humanize($0.0)): \($0.1)" }.joined(separator: "\n")
        } catch { app.handle(error: error) }
    }
}

struct MetaConnectView: View {
    @Environment(AppModel.self) private var app
    @Environment(\.webAuthenticationSession) private var webAuth
    let site: Site
    @State private var token = ""
    @State private var capiToken = ""
    @State private var assets: MetaAssetsResponse?
    @State private var account = ""
    @State private var pixel = ""
    @State private var page = ""
    @State private var busy = false
    @State private var confirmDisconnect = false
    @State private var info: ConnectionsResponse?

    var body: some View {
        Form {
            Section {
                Button("Connect with Facebook", systemImage: "person.badge.key") { Task { await startOAuth() } }
                    .buttonStyle(.borderedProminent)
                    .disabled(busy)
            } header: { Text("Sign in with Meta") } footer: {
                Text("Opens Meta's own login page. Grants ads_management, ads_read and business_management. You never type your Facebook password into this app.")
            }
            Section {
                SecureField("System user access token", text: $token)
                Button("Save token securely") { Task { await saveToken() } }.disabled(busy || token.count < 20)
            } header: { Text("Or: Business Manager system user") } footer: {
                Text("For long-lived server access. Stored encrypted on your server only.")
            }
            if let c = app.connection("meta") {
                Section("Connected") {
                    KeyValueRow("Status", c.status)
                    if let n = c.displayName { KeyValueRow("Account", n) }
                    KeyValueRow("Ad account", c.adAccountId ?? "not selected")
                    KeyValueRow("Pixel", c.pixelId ?? "not selected")
                    KeyValueRow("Page", c.pageId ?? "not selected")
                    if let ig = c.instagramActorId { KeyValueRow("Instagram", ig) }
                    if let exp = c.tokenExpiresAt { KeyValueRow("Token expires", Fmt.day(exp)) }
                    if let v = info?.graphApiVersion { KeyValueRow("Graph API", v) }
                    if let d = c.statusDetail { Text(d).font(.caption).foregroundStyle(Theme.warning) }
                }
                Section("Choose assets") {
                    if let a = assets {
                        Picker("Ad account", selection: $account) {
                            Text("Select…").tag("")
                            ForEach(a.adAccounts) { Text("\($0.name ?? $0.id) (\($0.currency ?? "?"))").tag($0.id) }
                        }
                        let pixels = a.adAccounts.first { $0.id == account }?.pixels ?? []
                        Picker("Pixel / dataset", selection: $pixel) {
                            Text("Select…").tag("")
                            ForEach(pixels) { Text($0.name ?? $0.id).tag($0.id) }
                        }
                        Picker("Facebook Page", selection: $page) {
                            Text("Select…").tag("")
                            ForEach(a.pages) { Text($0.name ?? $0.id).tag($0.id) }
                        }
                        Button("Use these") { Task { await select(a) } }.disabled(account.isEmpty || busy)
                    } else {
                        Button("Load ad accounts, Pixels and Pages") { Task { await loadAssets() } }
                    }
                }
                Section {
                    SecureField("Conversions API access token (optional)", text: $capiToken)
                    Button("Save CAPI token securely") { Task { await saveCapi() } }.disabled(busy || capiToken.count < 20)
                } header: { Text("Conversions API token") } footer: {
                    Text("Generate it in Events Manager → your Pixel → Settings. If unset, the connected Meta token is used.")
                }
                Section {
                    Button("Send a test Purchase event") { Task { await testEvent() } }
                    Button("Disconnect Meta", role: .destructive) { confirmDisconnect = true }
                }
            }
        }
        .formStyle(.grouped)
        .navigationTitle("Meta")
        .task { info = try? await app.api?.connections(siteId: site.id) }
        .confirmationDialog("Disconnect Meta?", isPresented: $confirmDisconnect, titleVisibility: .visible) {
            Button("Disconnect and revoke", role: .destructive) { Task { await disconnect() } }
        } message: { Text("Stops syncing and automation for this site. Existing ads keep running in Meta.") }
    }

    private func startOAuth() async {
        guard let api = app.api else { return }
        busy = true
        defer { busy = false }
        do {
            // Meta's login opens in a sheet that shares Safari's Facebook login (one tap if you're signed in there)
            // and closes by itself when the server sends it back to metaadz://meta-connected.
            let start = try await api.metaLoginURL(siteId: site.id)
            let back = try await webAuth.authenticate(using: start, callbackURLScheme: "metaadz", preferredBrowserSession: .shared)
            app.handle(url: back)
        } catch let e as ASWebAuthenticationSessionError where e.code == .canceledLogin {
            app.notify("Facebook login was closed before it finished.")
        } catch { app.handle(error: error) }
    }

    private func saveToken() async {
        guard let api = app.api else { return }
        busy = true
        defer { busy = false }
        do { _ = try await api.connectMetaToken(siteId: site.id, token: token); token = ""; await app.reloadBootstrap(); await loadAssets() }
        catch { app.handle(error: error) }
    }

    private func loadAssets() async {
        guard let api = app.api else { return }
        do {
            let a = try await api.metaAssets(siteId: site.id)
            assets = a
            let c = app.connection("meta")
            account = c?.adAccountId ?? a.adAccounts.first?.id ?? ""
            pixel = c?.pixelId ?? ""
            page = c?.pageId ?? ""
        } catch { app.handle(error: error) }
    }

    private func select(_ a: MetaAssetsResponse) async {
        guard let api = app.api else { return }
        busy = true
        defer { busy = false }
        let ig = a.pages.first { $0.id == page }?.instagram?.id
        do {
            _ = try await api.selectMetaAssets(siteId: site.id, adAccountId: account, pixelId: pixel.isEmpty ? nil : pixel, pageId: page.isEmpty ? nil : page, instagramId: ig)
            await app.reloadBootstrap()
            app.notify("Meta assets saved. First sync starts now.")
            _ = try? await api.sync(siteId: site.id)
            app.bump()
        } catch { app.handle(error: error) }
    }

    private func saveCapi() async {
        guard let api = app.api else { return }
        do { _ = try await api.setCapiToken(siteId: site.id, token: capiToken); capiToken = ""; app.notify("CAPI token saved.") } catch { app.handle(error: error) }
    }

    private func testEvent() async {
        guard let api = app.api else { return }
        do {
            let r = try await api.sendTestEvent(siteId: site.id)
            app.notify(r.hint ?? (r.sent > 0 ? "Test event sent." : "Test event not sent."))
        } catch { app.handle(error: error) }
    }

    private func disconnect() async {
        guard let api = app.api, let c = app.connection("meta") else { return }
        do { _ = try await api.disconnect(connectionId: c.id, revoke: true); await app.reloadBootstrap() } catch { app.handle(error: error) }
    }
}

struct CSVDocument: FileDocument {
    static var readableContentTypes: [UTType] { [.commaSeparatedText] }
    var data: Data
    init(data: Data) { self.data = data }
    init(configuration: ReadConfiguration) throws { data = configuration.file.regularFileContents ?? Data() }
    func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper { FileWrapper(regularFileWithContents: data) }
}

struct ExportView: View {
    @Environment(AppModel.self) private var app
    let site: Site
    @State private var document: CSVDocument?
    @State private var filename = "export.csv"
    @State private var exporting = false
    @State private var busy: String?

    private struct Kind: Identifiable {
        let id: String
        let title: String
        let detail: String
    }

    private let kinds = [
        Kind(id: "conversions.csv", title: "Stripe conversions", detail: "Ledger with CAPI delivery status and attribution."),
        Kind(id: "insights.csv", title: "Meta daily insights", detail: "Spend, impressions, clicks and Meta-attributed purchases by ad and day."),
        Kind(id: "actions.csv", title: "Automation actions", detail: "Every recommended, approved, executed and rolled-back change."),
    ]

    var body: some View {
        Form {
            Section { RangePicker() } footer: { Text("Dates use the site's timezone (\(site.timezone)).") }
            Section {
                ForEach(kinds) { k in
                    Button {
                        Task { await export(k.id) }
                    } label: {
                        HStack {
                            VStack(alignment: .leading) {
                                Text(k.title)
                                Text(k.detail).font(.caption).foregroundStyle(.secondary)
                            }
                            Spacer()
                            if busy == k.id { ProgressView() } else { Image(systemName: "square.and.arrow.down") }
                        }
                    }
                    .disabled(busy != nil)
                }
            }
        }
        .formStyle(.grouped)
        .navigationTitle("Export")
        .fileExporter(isPresented: $exporting, document: document, contentType: .commaSeparatedText, defaultFilename: filename) { result in
            if case .failure(let e) = result { app.handle(error: e) }
        }
    }

    private func export(_ kind: String) async {
        guard let api = app.api else { return }
        busy = kind
        defer { busy = nil }
        do {
            let (from, to) = app.dates
            let data = try await api.export(siteId: site.id, kind: kind, from: from, to: to)
            filename = "\(site.domain)-\(kind.replacingOccurrences(of: ".csv", with: ""))-\(from)-to-\(to).csv"
            document = CSVDocument(data: data)
            exporting = true
        } catch { app.handle(error: error) }
    }
}

struct PrivacyView: View {
    @Environment(AppModel.self) private var app
    let site: Site
    @State private var anonymousId = ""
    @State private var userId = ""
    @State private var confirm = false

    var body: some View {
        Form {
            Section {
                TextField("Visitor anonymous ID (optional)", text: $anonymousId).autocorrectionDisabled()
                TextField("Your user ID passed to identify() (optional)", text: $userId).autocorrectionDisabled()
                Button("Delete visitor data", role: .destructive) { confirm = true }
                    .disabled(anonymousId.isEmpty && userId.isEmpty)
            } footer: {
                Text("Removes stored attribution (fbp/fbc, UTMs, hashed identifiers) for that visitor. Stripe payment records stay for accounting.")
            }
        }
        .formStyle(.grouped)
        .navigationTitle("Visitor data")
        .confirmationDialog("Delete this visitor's attribution data?", isPresented: $confirm, titleVisibility: .visible) {
            Button("Delete", role: .destructive) { Task { await delete() } }
        }
    }

    private func delete() async {
        guard let api = app.api else { return }
        do {
            let r: JSONValue = try await api.send("POST", "privacy/delete-visitor", body: [
                "site_id": site.id, "anonymous_id": anonymousId.isEmpty ? nil : anonymousId, "user_id": userId.isEmpty ? nil : userId,
            ])
            app.notify("Deleted \(r["deleted"]?.stringValue ?? "0") record(s).")
            anonymousId = ""; userId = ""
        } catch { app.handle(error: error) }
    }
}
