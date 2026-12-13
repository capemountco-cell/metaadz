import MetaAdzKit
import SwiftUI

public struct AdDraftsScreen: View {
    @Environment(AppModel.self) private var app
    @State private var state: LoadState<[AdDraft]> = .idle
    @State private var editing: AdDraft?
    @State private var confirmPublish: AdDraft?
    @State private var busyId: String?

    public init() {}

    public var body: some View {
        RequireSite { site in
            AsyncContent(state, retry: { await load(site) }) { rows in
                if rows.isEmpty {
                    EmptyStateView("No ad drafts", message: "Approve a creative, then choose “Create ad draft”. New campaigns are always created PAUSED.", systemImage: "rectangle.stack.badge.plus")
                } else {
                    List(rows) { d in
                        VStack(alignment: .leading, spacing: 6) {
                            HStack {
                                Text(d.name).font(.subheadline.weight(.semibold))
                                Spacer()
                                if busyId == d.id { ProgressView() } else { StatusBadge(d.status) }
                            }
                            Text(d.creativeDrafts?.headline ?? "No creative").font(.caption).foregroundStyle(.secondary)
                            Text("\(Fmt.money(d.dailyBudgetCents, currency: site.currency))/day · \(d.countries.joined(separator: ", ")) · ages \(d.ageMin)-\(d.ageMax)\(d.endTime.map { " · ends \(Fmt.day($0))" } ?? "")")
                                .font(.caption2).foregroundStyle(.secondary)
                            let errors = d.validation.filter { $0.severity == "error" }
                            if !errors.isEmpty {
                                ForEach(Array(errors.enumerated()), id: \.offset) { _, e in
                                    Label(e.message, systemImage: "xmark.octagon").font(.caption).foregroundStyle(Theme.critical)
                                }
                            }
                            if let err = d.publishError { Text(err).font(.caption).foregroundStyle(Theme.critical) }
                            if let ad = d.metaAdId {
                                NavigationLink(value: ObjectRoute(metaId: ad, name: d.name)) {
                                    Text("Published (paused). Review and activate →").font(.caption.weight(.semibold))
                                }
                            } else {
                                HStack {
                                    Button("Edit") { editing = d }
                                    Button("Publish paused") { confirmPublish = d }
                                        .buttonStyle(.borderedProminent)
                                        .disabled(!errors.isEmpty || busyId != nil)
                                }
                                .font(.caption)
                            }
                        }
                        .padding(.vertical, 4)
                    }
                }
            }
            .navigationTitle("Ad drafts")
            .navigationDestination(for: ObjectRoute.self) { ObjectDetailScreen(route: $0) }
            .sheet(item: $editing) { d in
                NavigationStack { AdDraftEditor(site: site, draft: d, creative: nil) { await load(site) } }
                    #if os(macOS)
                    .frame(minWidth: 520, minHeight: 600)
                    #endif
            }
            .confirmationDialog("Publish \(confirmPublish?.name ?? "")?", isPresented: Binding(get: { confirmPublish != nil }, set: { if !$0 { confirmPublish = nil } }), titleVisibility: .visible) {
                Button("Create on Meta (paused)") { if let d = confirmPublish { Task { await publish(site, d) } } }
            } message: {
                Text("Creates the campaign, ad set, creative and ad in Meta with status PAUSED. Nothing spends until you activate it.")
            }
            .refreshable { await load(site) }
            .task(id: "\(site.id)-\(app.refreshToken)") { await load(site) }
        }
    }

    private func load(_ site: Site) async {
        guard let api = app.api else { return }
        if state.value == nil { state = .loading }
        do { state = .loaded(try await api.adDrafts(siteId: site.id)) }
        catch let e as APIError { state = .failed(e) } catch { state = .failed(.network(error.localizedDescription)) }
    }

    private func publish(_ site: Site, _ d: AdDraft) async {
        guard let api = app.api else { return }
        busyId = d.id
        defer { busyId = nil }
        do {
            _ = try await api.publishAdDraft(siteId: site.id, id: d.id)
            app.notify("Published to Meta as PAUSED.")
        } catch { app.handle(error: error) }
        await load(site)
    }
}

struct AdDraftEditor: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    let site: Site
    let draft: AdDraft?
    let creative: Creative?
    let reload: () async -> Void

    @State private var name = ""
    @State private var objective = "OUTCOME_SALES"
    @State private var budget = "50"
    @State private var countries = "US"
    @State private var ageMin = 30
    @State private var ageMax = 65
    @State private var placements = "facebook_instagram_feeds"
    @State private var hasEnd = true
    @State private var endDate = Date()
    @State private var validation: [ValidationIssue] = []
    @State private var busy = false
    @State private var loaded = false

    var body: some View {
        Form {
            if let c = creative {
                Section("Creative") { Text(c.headline).font(.subheadline.weight(.semibold)) }
            }
            Section("Campaign") {
                TextField("Name", text: $name)
                Picker("Objective", selection: $objective) {
                    Text("Sales (Purchase)").tag("OUTCOME_SALES")
                    Text("Leads").tag("OUTCOME_LEADS")
                    Text("Traffic").tag("OUTCOME_TRAFFIC")
                }
                HStack {
                    Text("Daily budget (\(site.currency.uppercased()))")
                    TextField("30", text: $budget)
                        .multilineTextAlignment(.trailing)
                        #if os(iOS)
                        .keyboardType(.decimalPad)
                        #endif
                }
                if let cap = app.settings?.accountDailyBudgetCapCents {
                    Text("Account cap: \(Fmt.money(cap, currency: site.currency))/day").font(.caption).foregroundStyle(.secondary)
                }
            }
            Section("Audience") {
                TextField("Countries (comma separated, e.g. US, CA)", text: $countries)
                    .autocorrectionDisabled()
                    #if os(iOS)
                    .textInputAutocapitalization(.characters)
                    #endif
                Stepper("Min age: \(ageMin)", value: $ageMin, in: 18...65)
                Stepper("Max age: \(ageMax)", value: $ageMax, in: 18...65)
                Picker("Placements", selection: $placements) {
                    Text("Facebook & Instagram feeds").tag("facebook_instagram_feeds")
                    if !site.requiresFeedsOnly { Text("Advantage+ (includes Audience Network)").tag("advantage_plus") }
                }
                if !site.allowedCountries.isEmpty {
                    Text("This site sells in \(site.allowedCountries.joined(separator: ", ")). Other countries are blocked.")
                        .font(.caption).foregroundStyle(.secondary)
                }
            }
            Section("Schedule") {
                Toggle("End date", isOn: $hasEnd)
                if hasEnd { DatePicker("Ends", selection: $endDate, displayedComponents: [.date, .hourAndMinute]) }
                if site.seasonEndDate != nil { Text("Season ends \(Fmt.day(site.seasonEndDate)).").font(.caption).foregroundStyle(.secondary) }
            }
            if !validation.isEmpty {
                Section("Checks") {
                    ForEach(Array(validation.enumerated()), id: \.offset) { _, v in
                        Label(v.message, systemImage: v.severity == "error" ? "xmark.octagon" : "exclamationmark.triangle")
                            .foregroundStyle(v.severity == "error" ? Theme.critical : Theme.warning)
                            .font(.footnote)
                    }
                }
            }
            Section {
                Button("Save draft") { Task { await save() } }
                    .buttonStyle(.borderedProminent)
                    .disabled(busy || name.isEmpty || Double(budget) == nil)
                Text("Saving doesn't touch Meta. Publishing creates everything PAUSED.").font(.caption).foregroundStyle(.secondary)
            }
        }
        .formStyle(.grouped)
        .navigationTitle(draft == nil ? "New ad draft" : "Edit ad draft")
        .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } } }
        .onAppear(perform: fill)
    }

    private func fill() {
        guard !loaded else { return }
        loaded = true
        if let s = site.seasonEndDate, let d = Fmt.date(s) { endDate = d.addingTimeInterval(8 * 3600) } else { endDate = Date().addingTimeInterval(14 * 86_400) }
        countries = site.defaultCountries.joined(separator: ", ")
        ageMin = site.defaultAgeMin; ageMax = site.defaultAgeMax; placements = site.defaultPlacements
        if let c = creative { name = "\(site.name) - \(Fmt.humanize(c.angle ?? "ad"))" }
        guard let d = draft else { return }
        name = d.name; objective = d.objective; budget = String(format: "%.2f", Double(d.dailyBudgetCents) / 100)
        countries = d.countries.joined(separator: ", "); ageMin = d.ageMin; ageMax = d.ageMax; placements = d.placements
        if let e = d.endTime, let date = Fmt.date(e) { endDate = date; hasEnd = true } else { hasEnd = false }
        validation = d.validation
    }

    private func save() async {
        guard let api = app.api, let major = Double(budget) else { return }
        busy = true
        defer { busy = false }
        let codes = countries.uppercased().split(whereSeparator: { $0 == "," || $0 == " " }).map(String.init).filter { $0.count == 2 }
        var fields: [String: Any?] = [
            "name": name, "objective": objective, "daily_budget_cents": Int((major * 100).rounded()), "countries": codes,
            "age_min": ageMin, "age_max": ageMax, "placements": placements,
            "end_time": hasEnd ? ISO8601DateFormatter().string(from: endDate) : nil,
        ]
        if let c = creative { fields["creative_id"] = c.id }
        do {
            let saved = try await api.saveAdDraft(siteId: site.id, id: draft?.id, fields: fields)
            validation = saved.validation
            await reload()
            if !saved.validation.contains(where: { $0.severity == "error" }) {
                app.notify("Draft saved.")
                dismiss()
            }
        } catch { app.handle(error: error) }
    }
}
