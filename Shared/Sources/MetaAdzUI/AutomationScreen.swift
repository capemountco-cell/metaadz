import MetaAdzKit
import SwiftUI

/// Rule condition fields the editor exposes per rule kind (server keys are snake_case).
enum RuleCatalog {
    struct Field: Hashable {
        let key: String
        let label: String
        let help: String
        let fallback: Double
    }

    struct Kind: Hashable, Identifiable {
        let id: String
        let title: String
    }

    static let kinds: [Kind] = [
        Kind(id: "pause_no_purchases", title: "Pause: no purchases"),
        Kind(id: "pause_high_cpa", title: "Pause: CPA too high"),
        Kind(id: "scale_winner", title: "Scale a winner"),
        Kind(id: "season_end_pause", title: "Pause at season end"),
    ]

    static func title(_ kind: String) -> String { kinds.first { $0.id == kind }?.title ?? Fmt.humanize(kind) }

    static func explain(_ kind: String) -> String {
        switch kind {
        case "pause_no_purchases": return "Pauses after enough days and spend with zero Stripe-confirmed purchases. Never based on CTR."
        case "pause_high_cpa": return "Pauses when Stripe CPA stays above a multiple of your target CPA."
        case "scale_winner": return "Raises budget in small steps when Stripe purchases beat target CPA and the ad set used nearly all of yesterday's budget, within your caps. Stops before season end."
        case "season_end_pause": return "Pauses everything in scope when the season end date arrives."
        default: return ""
        }
    }

    static func fields(_ kind: String) -> [Field] {
        switch kind {
        case "pause_no_purchases": return [
            Field(key: "min_days", label: "Minimum days delivering", help: "", fallback: 3),
            Field(key: "min_spend_multiple_of_target_cpa", label: "Spend ≥ × target CPA", help: "", fallback: 2),
            Field(key: "min_attribution_coverage", label: "Min attribution coverage (0–1)", help: "Below this, the rule only recommends.", fallback: 0.5),
        ]
        case "pause_high_cpa": return [
            Field(key: "min_days", label: "Minimum days delivering", help: "", fallback: 3),
            Field(key: "cpa_multiple", label: "CPA ≥ × target", help: "", fallback: 2.5),
        ]
        case "scale_winner": return [
            Field(key: "min_purchases", label: "Min Stripe purchases", help: "", fallback: 3),
            Field(key: "window_days", label: "Window (days)", help: "", fallback: 3),
            Field(key: "increase_pct", label: "Increase per step (%)", help: "", fallback: 20),
            Field(key: "stop_scaling_days_before_season_end", label: "Stop scaling N days before season end", help: "", fallback: 1),
        ]
        case "season_end_pause": return [
            Field(key: "pause_at_hour_local", label: "Pause at hour (site time)", help: "", fallback: 0),
        ]
        default: return []
        }
    }

    /// Conditions decode with camelCase keys; accept both spellings.
    static func value(_ conditions: [String: JSONValue], _ snake: String) -> Double? {
        if let v = conditions[snake]?.doubleValue { return v }
        let parts = snake.split(separator: "_")
        let camel = parts.enumerated().map { $0.offset == 0 ? String($0.element) : $0.element.capitalized }.joined()
        return conditions[camel]?.doubleValue
    }
}

public struct AutomationScreen: View {
    @Environment(AppModel.self) private var app
    @State private var rules: LoadState<[Rule]> = .idle
    @State private var actions: [AutomationAction] = []
    @State private var editingRule: Rule?
    @State private var newRule = false
    @State private var evaluating = false
    @State private var lastEval: EvaluateResponse?
    @State private var pendingConfirm: (AutomationAction, String)?
    @State private var showGuardrails = false
    @State private var confirmKill = false

    public init() {}

    public var body: some View {
        RequireSite { site in
            List {
                Section { ModeBanner(showGuardrails: $showGuardrails, confirmKill: $confirmKill) }

                Section {
                    Button {
                        Task { await evaluate(site) }
                    } label: {
                        HStack {
                            Label("Evaluate rules now", systemImage: "wand.and.stars")
                            Spacer()
                            if evaluating { ProgressView() }
                        }
                    }
                    .disabled(evaluating)
                    if let e = lastEval {
                        if let b = e.blocked { Label(b, systemImage: "hand.raised").foregroundStyle(Theme.warning).font(.footnote) }
                        Text("\(e.created.count) new action(s), \(e.skipped.count) skipped.").font(.footnote).foregroundStyle(.secondary)
                        ForEach(Array(e.skipped.prefix(8).enumerated()), id: \.offset) { _, s in
                            Text("• \(s.objectMetaId ?? "rule"): \(s.reason)").font(.caption).foregroundStyle(.secondary)
                        }
                    }
                } footer: {
                    Text("Rules also run automatically every 30 minutes after insights sync.")
                }

                Section("Action queue") {
                    let open = actions.filter(\.isOpen)
                    if open.isEmpty { Text("Nothing waiting.").foregroundStyle(.secondary) }
                    ForEach(open) { a in ActionRow(action: a, currency: site.currency) { decision in handle(site, a, decision) } }
                }

                Section("Rules") {
                    switch rules {
                    case .idle, .loading: ProgressView()
                    case .failed(let e): ErrorStateView(error: e) { await load(site) }
                    case .loaded(let list):
                        if list.isEmpty { Text("No rules yet.").foregroundStyle(.secondary) }
                        ForEach(list) { r in
                            Button { editingRule = r } label: { RuleRow(rule: r, currency: site.currency).contentShape(Rectangle()) }
                                .buttonStyle(.plain)
                        }
                    }
                    Button("Add rule", systemImage: "plus") { newRule = true }
                }

                Section("History") {
                    let done = actions.filter { !$0.isOpen }.prefix(40)
                    if done.isEmpty { Text("No executed actions yet.").foregroundStyle(.secondary) }
                    ForEach(Array(done)) { a in ActionRow(action: a, currency: site.currency) { decision in handle(site, a, decision) } }
                }
            }
            .navigationTitle("Automation")
            .refreshable { await load(site) }
            .task(id: "\(site.id)-\(app.refreshToken)") { await load(site) }
            .sheet(item: $editingRule) { r in
                NavigationStack { RuleEditor(site: site, rule: r) { await load(site) } }
                    #if os(macOS)
                    .frame(minWidth: 520, minHeight: 600)
                    #endif
            }
            .sheet(isPresented: $newRule) {
                NavigationStack { RuleEditor(site: site, rule: nil) { await load(site) } }
                    #if os(macOS)
                    .frame(minWidth: 520, minHeight: 600)
                    #endif
            }
            .sheet(isPresented: $showGuardrails) {
                NavigationStack { GuardrailsEditor() }
                    #if os(macOS)
                    .frame(minWidth: 480, minHeight: 520)
                    #endif
            }
            .confirmationDialog(confirmTitle, isPresented: Binding(get: { pendingConfirm != nil }, set: { if !$0 { pendingConfirm = nil } }), titleVisibility: .visible) {
                Button("Confirm") {
                    if case let (a, d)? = pendingConfirm { Task { await decide(site, a, d, confirm: true) } }
                }
            } message: {
                Text("This changes live spend in Meta. The previous value is recorded so you can roll back.")
            }
            .confirmationDialog("Turn on the kill switch?", isPresented: $confirmKill, titleVisibility: .visible) {
                Button("Stop all automation", role: .destructive) { Task { await setKill(true) } }
            } message: {
                Text("Cancels every queued action and stops rules from changing anything until you turn it off.")
            }
        }
    }

    private var confirmTitle: String {
        guard case let (a, _)? = pendingConfirm else { return "" }
        return "\(Fmt.humanize(a.action)) \(a.objectName ?? a.objectMetaId)?"
    }

    private func handle(_ site: Site, _ a: AutomationAction, _ decision: String) {
        // Budget increases and activations need an explicit second confirmation.
        if decision == "approve", a.action != "pause" { pendingConfirm = (a, decision); return }
        if decision == "rollback" { pendingConfirm = (a, decision); return }
        Task { await decide(site, a, decision, confirm: false) }
    }

    private func load(_ site: Site) async {
        guard let api = app.api else { return }
        if rules.value == nil { rules = .loading }
        do {
            async let r = api.rules(siteId: site.id)
            async let a = api.actions(siteId: site.id)
            let (rr, aa) = try await (r, a)
            rules = .loaded(rr.rules)
            actions = aa
        } catch let e as APIError { rules = .failed(e) } catch { rules = .failed(.network(error.localizedDescription)) }
    }

    private func evaluate(_ site: Site) async {
        guard let api = app.api else { return }
        evaluating = true
        defer { evaluating = false }
        do { lastEval = try await api.evaluate(siteId: site.id) } catch { app.handle(error: error) }
        await load(site)
    }

    private func decide(_ site: Site, _ a: AutomationAction, _ decision: String, confirm: Bool) async {
        guard let api = app.api else { return }
        do {
            let r = try await api.decide(siteId: site.id, actionId: a.id, decision: decision, confirm: confirm)
            app.notify(r.status == "failed" ? "Action failed: \(r.error ?? "unknown error")" : "\(Fmt.humanize(r.status)).")
        } catch APIError.confirmationRequired {
            pendingConfirm = (a, decision)
        } catch { app.handle(error: error) }
        await load(site)
    }

    private func setKill(_ on: Bool) async {
        guard let api = app.api else { return }
        do {
            _ = try await api.updateSettings(["kill_switch": on])
            await app.reloadBootstrap()
            app.notify(on ? "Kill switch on. Automation stopped." : "Kill switch off.")
        } catch { app.handle(error: error) }
    }
}

struct ModeBanner: View {
    @Environment(AppModel.self) private var app
    @Binding var showGuardrails: Bool
    @Binding var confirmKill: Bool

    var body: some View {
        let s = app.settings
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Image(systemName: s?.killSwitch == true ? "stop.circle.fill" : icon(s?.automationMode))
                    .foregroundStyle(s?.killSwitch == true ? Theme.critical : Theme.accent)
                    .font(.title2)
                VStack(alignment: .leading) {
                    Text(s?.killSwitch == true ? "Kill switch is ON" : modeTitle(s?.automationMode)).font(.headline)
                    Text(modeDetail(s)).font(.caption).foregroundStyle(.secondary)
                }
            }
            HStack {
                Button("Guardrails") { showGuardrails = true }
                Spacer()
                if s?.killSwitch == true {
                    Button("Turn off kill switch") {
                        Task {
                            guard let api = app.api else { return }
                            do { _ = try await api.updateSettings(["kill_switch": false]); await app.reloadBootstrap() } catch { app.handle(error: error) }
                        }
                    }
                } else {
                    Button("Kill switch", role: .destructive) { confirmKill = true }.buttonStyle(.borderedProminent).tint(Theme.critical)
                }
            }
            .font(.callout)
        }
        .padding(.vertical, 4)
    }

    private func icon(_ m: String?) -> String {
        switch m { case "auto": return "bolt.circle.fill"; case "approval": return "checkmark.shield.fill"; default: return "eye.circle.fill" }
    }
    private func modeTitle(_ m: String?) -> String {
        switch m { case "auto": return "Bounded auto"; case "approval": return "Approval required"; default: return "Dry run (recommend only)" }
    }
    private func modeDetail(_ s: OwnerSettings?) -> String {
        guard let s else { return "" }
        let cap = s.accountDailyBudgetCapCents.map { "cap \(Fmt.money($0, currency: s.reportingCurrency))/day" } ?? "no account cap"
        var boost = ""
        if let b = s.boostDailyBudgetCapCents, let f = s.boostFrom, let t = s.boostTo {
            boost = " · up to \(Fmt.money(b, currency: s.reportingCurrency))/day \(f)–\(t) if profitable"
        }
        return "Max \(s.maxActionsPerDay) actions/day · \(cap)\(boost) · insights stale after \(s.staleInsightsHours)h"
    }
}

struct ActionRow: View {
    let action: AutomationAction
    let currency: String
    let onDecision: (String) -> Void
    @State private var expanded = false

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .top) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("\(Fmt.humanize(action.action)) · \(action.objectName ?? action.objectMetaId)").font(.subheadline.weight(.semibold))
                    Text("\(action.automationRules?.name ?? "Manual") · \(Fmt.relative(action.createdAt)) · by \(action.actor)").font(.caption2).foregroundStyle(.secondary)
                }
                Spacer()
                StatusBadge(action.status)
            }
            if let reason = action.reason { Text(reason).font(.caption) }
            if let b = action.beforeValue, let a = action.afterValue, change(b, a) != nil {
                Text(change(b, a) ?? "").font(.caption.monospacedDigit()).foregroundStyle(.secondary)
            }
            if let e = action.error { Text(e).font(.caption).foregroundStyle(Theme.critical) }
            if let ev = action.evidence, !ev.displayPairs.isEmpty {
                DisclosureGroup("Evidence", isExpanded: $expanded) {
                    ForEach(Array(ev.displayPairs.enumerated()), id: \.offset) { _, p in KeyValueRow(Fmt.humanize(p.0), p.1) }
                }
                .font(.caption)
            }
            HStack {
                switch action.status {
                case "recommended", "pending_approval":
                    Button("Approve & apply") { onDecision("approve") }.buttonStyle(.borderedProminent)
                    Button("Reject") { onDecision("reject") }
                case "executed":
                    Button("Roll back") { onDecision("rollback") }
                default: EmptyView()
                }
            }
            .font(.caption)
        }
        .padding(.vertical, 4)
    }

    private func change(_ b: JSONValue, _ a: JSONValue) -> String? {
        if let x = b["dailyBudgetCents"]?.doubleValue ?? b["daily_budget_cents"]?.doubleValue,
           let y = a["dailyBudgetCents"]?.doubleValue ?? a["daily_budget_cents"]?.doubleValue {
            return "Budget \(Fmt.money(Int(x), currency: currency)) → \(Fmt.money(Int(y), currency: currency))/day"
        }
        if let x = b["status"]?.stringValue, let y = a["status"]?.stringValue { return "Status \(x) → \(y)" }
        return nil
    }
}

struct RuleRow: View {
    let rule: Rule
    let currency: String

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text(rule.name).font(.subheadline.weight(.semibold))
                Spacer()
                if !rule.enabled { StatusBadge("disabled") }
                else if rule.dryRun { StatusBadge("dry run") }
                else if rule.requireApproval { StatusBadge("approval") }
                else { StatusBadge("auto") }
            }
            Text("\(RuleCatalog.title(rule.kind)) · \(rule.scopeLevel)s\(rule.scopeMetaIds.isEmpty ? "" : " (\(rule.scopeMetaIds.count) selected)")\(rule.targetCpaCents.map { " · target CPA \(Fmt.money($0, currency: currency))" } ?? "")")
                .font(.caption).foregroundStyle(.secondary)
            ForEach(rule.readiness ?? [], id: \.self) { p in
                Label(p, systemImage: "exclamationmark.triangle").font(.caption).foregroundStyle(Theme.warning)
            }
        }
        .padding(.vertical, 2)
    }
}

struct RuleEditor: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    let site: Site
    let rule: Rule?
    let reload: () async -> Void

    @State private var name = ""
    @State private var kind = "pause_no_purchases"
    @State private var level = "ad"
    @State private var scopeIds = ""
    @State private var enabled = true
    @State private var targetCpa = ""
    @State private var budgetCap = ""
    @State private var cooldown = 24
    @State private var requireApproval = true
    @State private var dryRun = true
    @State private var values: [String: String] = [:]
    @State private var loaded = false
    @State private var busy = false
    @State private var confirmDelete = false

    var body: some View {
        Form {
            Section {
                TextField("Name", text: $name)
                Picker("Type", selection: $kind) { ForEach(RuleCatalog.kinds) { Text($0.title).tag($0.id) } }
                    .disabled(rule != nil)
                Text(RuleCatalog.explain(kind)).font(.caption).foregroundStyle(.secondary)
                Toggle("Enabled", isOn: $enabled)
            }
            Section("Scope") {
                Picker("Level", selection: $level) {
                    Text("Ads").tag("ad"); Text("Ad sets").tag("adset"); Text("Campaigns").tag("campaign")
                }
                TextField("Only these Meta IDs (optional, comma separated)", text: $scopeIds)
                    .autocorrectionDisabled()
                    .font(.callout.monospaced())
            }
            Section("Limits") {
                money("Target CPA", $targetCpa)
                if kind == "scale_winner" { money("Budget cap per object / day", $budgetCap) }
                Stepper("Cooldown: \(cooldown)h", value: $cooldown, in: 1...720)
                ForEach(RuleCatalog.fields(kind), id: \.key) { f in
                    HStack {
                        Text(f.label)
                        Spacer()
                        TextField(String(format: "%g", f.fallback), text: Binding(get: { values[f.key] ?? "" }, set: { values[f.key] = $0 }))
                            .multilineTextAlignment(.trailing)
                            .frame(maxWidth: 90)
                    }
                }
            }
            Section {
                Toggle("Dry run (recommend only)", isOn: $dryRun)
                Toggle("Require my approval", isOn: $requireApproval).disabled(dryRun)
            } header: { Text("Execution") } footer: {
                Text("The stricter of this rule's setting and your account-wide mode always wins. New rules start in dry run.")
            }
            if let r = rule, let problems = r.readiness, !problems.isEmpty {
                Section("Before this rule can act") {
                    ForEach(problems, id: \.self) { Label($0, systemImage: "exclamationmark.triangle").foregroundStyle(Theme.warning) }
                }
            }
            Section {
                Button("Save rule") { Task { await save() } }.buttonStyle(.borderedProminent).disabled(busy || name.isEmpty)
                if rule != nil { Button("Delete rule", role: .destructive) { confirmDelete = true } }
            }
        }
        .formStyle(.grouped)
        .navigationTitle(rule == nil ? "New rule" : "Edit rule")
        .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } } }
        .onAppear(perform: fill)
        .confirmationDialog("Delete this rule?", isPresented: $confirmDelete) {
            Button("Delete", role: .destructive) { Task { await delete() } }
        }
    }

    private func money(_ label: String, _ text: Binding<String>) -> some View {
        HStack {
            Text("\(label) (\(site.currency.uppercased()))")
            Spacer()
            TextField("—", text: text)
                .multilineTextAlignment(.trailing)
                .frame(maxWidth: 110)
                #if os(iOS)
                .keyboardType(.decimalPad)
                #endif
        }
    }

    private func fill() {
        guard !loaded else { return }
        loaded = true
        guard let r = rule else {
            name = "New rule"
            if let t = app.sites.first(where: { $0.id == site.id })?.brandProfile?["suggestedTargetCpaCents"]?.doubleValue { targetCpa = String(format: "%.2f", t / 100) }
            return
        }
        name = r.name; kind = r.kind; level = r.scopeLevel; scopeIds = r.scopeMetaIds.joined(separator: ", ")
        enabled = r.enabled; cooldown = r.cooldownHours; requireApproval = r.requireApproval; dryRun = r.dryRun
        targetCpa = r.targetCpaCents.map { String(format: "%.2f", Double($0) / 100) } ?? ""
        budgetCap = r.budgetCapCents.map { String(format: "%.2f", Double($0) / 100) } ?? ""
        for f in RuleCatalog.fields(r.kind) {
            if let v = RuleCatalog.value(r.conditions, f.key) { values[f.key] = String(format: "%g", v) }
        }
    }

    private func cents(_ s: String) -> Int? {
        guard let d = Double(s.replacingOccurrences(of: ",", with: ".")), d > 0 else { return nil }
        return Int((d * 100).rounded())
    }

    private func save() async {
        guard let api = app.api else { return }
        busy = true
        defer { busy = false }
        var conditions: [String: Double] = [:]
        for f in RuleCatalog.fields(kind) {
            if let raw = values[f.key], let d = Double(raw) { conditions[f.key] = d }
        }
        let ids = scopeIds.split(whereSeparator: { $0 == "," || $0 == " " }).map(String.init).filter { !$0.isEmpty }
        let fields: [String: Any?] = [
            "name": name, "kind": kind, "scope_level": level, "scope_meta_ids": ids, "enabled": enabled,
            "target_cpa_cents": cents(targetCpa), "budget_cap_cents": cents(budgetCap), "cooldown_hours": cooldown,
            "require_approval": requireApproval, "dry_run": dryRun, "conditions": conditions,
        ]
        do {
            _ = try await api.saveRule(siteId: site.id, id: rule?.id, fields: fields)
            await reload()
            app.notify("Rule saved.")
            dismiss()
        } catch { app.handle(error: error) }
    }

    private func delete() async {
        guard let api = app.api, let r = rule else { return }
        do { _ = try await api.deleteRule(siteId: site.id, id: r.id); await reload(); dismiss() } catch { app.handle(error: error) }
    }
}

struct GuardrailsEditor: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    @State private var mode = "dry_run"
    @State private var maxActions = 10
    @State private var cap = ""
    @State private var boostCap = ""
    @State private var boostFrom = ""
    @State private var boostTo = ""
    @State private var stale = 6
    @State private var retention = 395
    @State private var notify = true
    @State private var loaded = false
    @State private var busy = false

    var body: some View {
        Form {
            Section {
                Picker("Mode", selection: $mode) {
                    Text("Dry run — recommend only").tag("dry_run")
                    Text("Approval — I approve each change").tag("approval")
                    Text("Bounded auto — within my caps").tag("auto")
                }
                #if os(iOS)
                .pickerStyle(.inline)
                #endif
            } header: { Text("Automation mode") } footer: {
                Text("Bounded auto needs an account daily budget cap. Activations and budget increases from rules always respect the cap, cooldowns and daily action limit.")
            }
            Section("Limits") {
                Stepper("Max actions per day: \(maxActions)", value: $maxActions, in: 0...200)
                HStack {
                    Text("Account daily budget cap (\(app.settings?.reportingCurrency.uppercased() ?? "USD"))")
                    Spacer()
                    TextField("none", text: $cap).multilineTextAlignment(.trailing).frame(maxWidth: 110)
                }
                Stepper("Insights stale after \(stale)h", value: $stale, in: 1...72)
            }
            Section {
                HStack {
                    Text("Boost daily cap")
                    Spacer()
                    TextField("none", text: $boostCap).multilineTextAlignment(.trailing).frame(maxWidth: 110)
                }
                HStack {
                    Text("From")
                    Spacer()
                    TextField("YYYY-MM-DD", text: $boostFrom).multilineTextAlignment(.trailing).frame(maxWidth: 130).autocorrectionDisabled()
                }
                HStack {
                    Text("To")
                    Spacer()
                    TextField("YYYY-MM-DD", text: $boostTo).multilineTextAlignment(.trailing).frame(maxWidth: 130).autocorrectionDisabled()
                }
            } header: { Text("Peak-days boost") } footer: {
                Text("Between these dates the higher cap applies, but only while the last 3 days of Meta-attributed orders made a profit after order costs, card fees and ad spend.")
            }
            Section("Data") {
                Stepper("Keep visitor attribution \(retention) days", value: $retention, in: 30...1825, step: 5)
                Toggle("Alert me when a change fails", isOn: $notify)
            }
            Section { Button("Save guardrails") { Task { await save() } }.buttonStyle(.borderedProminent).disabled(busy) }
        }
        .formStyle(.grouped)
        .navigationTitle("Guardrails")
        .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } } }
        .onAppear {
            guard !loaded, let s = app.settings else { return }
            loaded = true
            mode = s.automationMode; maxActions = s.maxActionsPerDay; stale = s.staleInsightsHours
            retention = s.dataRetentionDays; notify = s.notifyOnFailedActions
            cap = s.accountDailyBudgetCapCents.map { String(format: "%.2f", Double($0) / 100) } ?? ""
            boostCap = s.boostDailyBudgetCapCents.map { String(format: "%.2f", Double($0) / 100) } ?? ""
            boostFrom = s.boostFrom ?? ""; boostTo = s.boostTo ?? ""
        }
    }

    private func save() async {
        guard let api = app.api else { return }
        busy = true
        defer { busy = false }
        var patch: [String: Any?] = [
            "automation_mode": mode, "max_actions_per_day": maxActions, "stale_insights_hours": stale,
            "data_retention_days": retention, "notify_on_failed_actions": notify,
        ]
        if let d = Double(cap), d > 0 { patch["account_daily_budget_cap_cents"] = Int((d * 100).rounded()) }
        if let d = Double(boostCap), d > 0 { patch["boost_daily_budget_cap_cents"] = Int((d * 100).rounded()) }
        let day = #/\d{4}-\d{2}-\d{2}/#
        let f = boostFrom.trimmingCharacters(in: .whitespaces), t = boostTo.trimmingCharacters(in: .whitespaces)
        if f.isEmpty { patch["boost_from"] = NSNull() } else if f.wholeMatch(of: day) != nil { patch["boost_from"] = f }
        if t.isEmpty { patch["boost_to"] = NSNull() } else if t.wholeMatch(of: day) != nil { patch["boost_to"] = t }
        do {
            _ = try await api.updateSettings(patch)
            await app.reloadBootstrap()
            app.notify("Guardrails saved.")
            dismiss()
        } catch { app.handle(error: error) }
    }
}
