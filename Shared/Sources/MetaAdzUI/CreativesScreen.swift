import MetaAdzKit
import SwiftUI

public struct CreativesScreen: View {
    @Environment(AppModel.self) private var app
    @State private var state: LoadState<[Creative]> = .idle
    @State private var editing: Creative?
    @State private var creatingNew = false
    @State private var generating = false
    @State private var draftFrom: Creative?

    public init() {}

    public var body: some View {
        RequireSite { site in
            AsyncContent(state, retry: { await load(site) }) { rows in
                if rows.isEmpty {
                    EmptyStateView("No creatives yet", message: "Add copy manually, load the site's copy kit, or draft variations with AI.", systemImage: "text.badge.plus")
                } else {
                    List(rows) { c in
                        Button { editing = c } label: { CreativeRow(c: c).contentShape(Rectangle()) }
                            .buttonStyle(.plain)
                            .swipeActions {
                                if c.status == "approved" { Button("Ad draft") { draftFrom = c }.tint(Theme.accent) }
                            }
                            .contextMenu {
                                if c.status == "approved" { Button("Create ad draft") { draftFrom = c } }
                                Button("Archive", role: .destructive) { Task { await archive(site, c) } }
                            }
                    }
                }
            }
            .navigationTitle("Creatives")
            .toolbar {
                ToolbarItem(placement: .primaryAction) {
                    Menu {
                        Button("New creative", systemImage: "square.and.pencil") { creatingNew = true }
                        Button("Draft with AI", systemImage: "sparkles") { generating = true }
                        Button("Load copy kit", systemImage: "doc.text") { Task { await seed(site) } }
                    } label: { Label("Add", systemImage: "plus") }
                }
            }
            .sheet(item: $editing) { c in
                NavigationStack { CreativeEditor(site: site, creative: c) { await load(site) } }
                    #if os(macOS)
                    .frame(minWidth: 560, minHeight: 640)
                    #endif
            }
            .sheet(isPresented: $creatingNew) {
                NavigationStack { CreativeEditor(site: site, creative: nil) { await load(site) } }
                    #if os(macOS)
                    .frame(minWidth: 560, minHeight: 640)
                    #endif
            }
            .sheet(isPresented: $generating) {
                NavigationStack { GenerateSheet(site: site) { await load(site) } }
                    #if os(macOS)
                    .frame(minWidth: 480, minHeight: 420)
                    #endif
            }
            .sheet(item: $draftFrom) { c in
                NavigationStack { AdDraftEditor(site: site, draft: nil, creative: c) { app.bump() } }
                    #if os(macOS)
                    .frame(minWidth: 520, minHeight: 600)
                    #endif
            }
            .refreshable { await load(site) }
            .task(id: "\(site.id)-\(app.refreshToken)") { await load(site) }
        }
    }

    private func load(_ site: Site) async {
        guard let api = app.api else { return }
        if state.value == nil { state = .loading }
        do { state = .loaded(try await api.creatives(siteId: site.id)) }
        catch let e as APIError { state = .failed(e) } catch { state = .failed(.network(error.localizedDescription)) }
    }

    private func seed(_ site: Site) async {
        guard let api = app.api else { return }
        do {
            _ = try await api.seedCopyKit(siteId: site.id)
            app.notify("Copy kit loaded as drafts.")
            await load(site)
        } catch { app.handle(error: error) }
    }

    private func archive(_ site: Site, _ c: Creative) async {
        guard let api = app.api else { return }
        do { _ = try await api.archiveCreative(siteId: site.id, id: c.id); await load(site) } catch { app.handle(error: error) }
    }
}

struct CreativeRow: View {
    let c: Creative

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text(c.headline).font(.subheadline.weight(.semibold)).lineLimit(1)
                Spacer()
                StatusBadge(c.status)
            }
            Text(c.primaryText).font(.caption).foregroundStyle(.secondary).lineLimit(2)
            HStack(spacing: 10) {
                Text(c.source == "copy_kit" ? "Copy kit" : c.source == "ai" ? "AI draft" : "Manual").font(.caption2).foregroundStyle(.secondary)
                if let a = c.angle { Text(Fmt.humanize(a)).font(.caption2).foregroundStyle(.secondary) }
                if c.errorCount > 0 { Label("\(c.errorCount)", systemImage: "xmark.octagon.fill").font(.caption2).foregroundStyle(Theme.critical) }
                if c.warningCount > 0 { Label("\(c.warningCount)", systemImage: "exclamationmark.triangle.fill").font(.caption2).foregroundStyle(Theme.warning) }
            }
        }
        .padding(.vertical, 2)
    }
}

let ctaTypes = ["LEARN_MORE", "SIGN_UP", "SHOP_NOW", "GET_OFFER", "ORDER_NOW", "BUY_NOW", "WATCH_MORE", "SUBSCRIBE", "BOOK_NOW", "CONTACT_US"]

struct CreativeEditor: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    let site: Site
    let creative: Creative?
    let reload: () async -> Void

    @State private var headline = ""
    @State private var primary = ""
    @State private var desc = ""
    @State private var cta = "LEARN_MORE"
    @State private var ctaLabel = ""
    @State private var url = ""
    @State private var image = ""
    @State private var brief = ""
    @State private var lint: [LintIssue] = []
    @State private var status = "draft"
    @State private var busy = false
    @State private var loaded = false

    var body: some View {
        Form {
            Section("Preview") {
                CreativePreview(headline: headline, primary: primary, description: desc.isEmpty ? nil : desc, imageURL: image.isEmpty ? nil : image, link: url, cta: cta)
            }
            if !lint.isEmpty { Section("Checks") { LintList(lint) } }
            Section("Copy") {
                TextField("Headline (under 40 characters)", text: $headline)
                Text("\(headline.count)/40").font(.caption2).foregroundStyle(headline.count > 40 ? Theme.critical : .secondary)
                TextField("Primary text", text: $primary, axis: .vertical).lineLimit(3...8)
                TextField("Description (optional)", text: $desc)
            }
            Section("Call to action & destination") {
                Picker("Button", selection: $cta) { ForEach(ctaTypes, id: \.self) { Text(Fmt.humanize($0.lowercased())).tag($0) } }
                TextField("CTA phrase (e.g. Start my free preview)", text: $ctaLabel)
                TextField("https://\(site.domain)/", text: $url)
                    .autocorrectionDisabled()
                    #if os(iOS)
                    .textInputAutocapitalization(.never)
                    .keyboardType(.URL)
                    #endif
                Text("UTM tags with campaign, ad set and ad IDs are added automatically at publish.").font(.caption).foregroundStyle(.secondary)
            }
            Section("Media") {
                TextField("Image URL (optional; uploaded to Meta at publish)", text: $image)
                    .autocorrectionDisabled()
                    #if os(iOS)
                    .textInputAutocapitalization(.never)
                    #endif
                TextField("Video brief (for your editor)", text: $brief, axis: .vertical).lineLimit(2...6)
            }
            Section {
                Button("Save draft") { Task { await save(approve: false) } }.disabled(busy || headline.isEmpty || primary.isEmpty || url.isEmpty)
                Button("Save & approve") { Task { await save(approve: true) } }
                    .buttonStyle(.borderedProminent)
                    .disabled(busy || headline.isEmpty || primary.isEmpty || url.isEmpty)
                Text("Approval is required before a creative can be published. Edits send it back to draft.").font(.caption).foregroundStyle(.secondary)
            }
        }
        .formStyle(.grouped)
        .navigationTitle(creative == nil ? "New creative" : "Edit creative")
        .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } } }
        .onAppear(perform: fill)
    }

    private func fill() {
        guard !loaded else { return }
        loaded = true
        url = "https://\(site.domain)/"
        guard let c = creative else { return }
        headline = c.headline; primary = c.primaryText; desc = c.description ?? ""; cta = c.callToAction
        ctaLabel = c.ctaLabel ?? ""; url = c.destinationUrl; image = c.imageUrl ?? ""; brief = c.videoBrief ?? ""
        lint = c.lint; status = c.status
    }

    private func save(approve: Bool) async {
        guard let api = app.api else { return }
        busy = true
        defer { busy = false }
        do {
            var saved = try await api.saveCreative(siteId: site.id, id: creative?.id, fields: [
                "headline": headline, "primary_text": primary, "description": desc.isEmpty ? nil : desc, "call_to_action": cta,
                "cta_label": ctaLabel.isEmpty ? nil : ctaLabel, "destination_url": url, "image_url": image.isEmpty ? nil : image,
                "video_brief": brief.isEmpty ? nil : brief,
            ])
            lint = saved.lint
            if approve {
                if saved.errorCount > 0 {
                    app.notify("Fix the errors before approving.")
                    await reload()
                    return
                }
                saved = try await api.approveCreative(siteId: site.id, id: saved.id)
            }
            status = saved.status
            await reload()
            dismiss()
        } catch { app.handle(error: error) }
    }
}

struct GenerateSheet: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    let site: Site
    let reload: () async -> Void
    @State private var angle = "gift_giver"
    @State private var count = 3
    @State private var notes = ""
    @State private var busy = false

    private let angles = ["emotional", "direct", "gift_giver", "grandparents", "last_minute_gift", "free_preview"]

    var body: some View {
        Form {
            Section {
                Text("Drafts are written only from the site's product facts and are checked against its rules (no fake testimonials, correct prices, delivery wording). Nothing is published until you approve it.")
                    .font(.footnote).foregroundStyle(.secondary)
            }
            Picker("Angle", selection: $angle) { ForEach(angles, id: \.self) { Text(Fmt.humanize($0)).tag($0) } }
            Stepper("Variants: \(count)", value: $count, in: 1...6)
            TextField("Direction (optional), e.g. lean into grandparents", text: $notes, axis: .vertical).lineLimit(2...4)
            Button {
                Task { await go() }
            } label: {
                if busy { ProgressView() } else { Label("Draft with AI", systemImage: "sparkles") }
            }
            .buttonStyle(.borderedProminent)
            .disabled(busy)
        }
        .formStyle(.grouped)
        .navigationTitle("Draft with AI")
        .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } } }
    }

    private func go() async {
        guard let api = app.api else { return }
        busy = true
        defer { busy = false }
        do {
            let made = try await api.generateCreatives(siteId: site.id, angle: angle, count: count, notes: notes.isEmpty ? nil : notes)
            app.notify("\(made.count) AI drafts added for review.")
            await reload()
            dismiss()
        } catch { app.handle(error: error) }
    }
}
