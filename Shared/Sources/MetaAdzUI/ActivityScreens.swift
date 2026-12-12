import MetaAdzKit
import SwiftUI

public struct AlertsScreen: View {
    @Environment(AppModel.self) private var app
    @State private var state: LoadState<[AlertItem]> = .idle

    public init() {}

    public var body: some View {
        AsyncContent(state, retry: { await load() }) { rows in
            if rows.isEmpty {
                EmptyStateView("No alerts", message: "Failed changes, disconnected accounts, stale insights and CAPI delivery problems show up here.", systemImage: "bell.slash")
            } else {
                List(rows) { a in
                    HStack(alignment: .top, spacing: 10) {
                        Image(systemName: icon(a.severity)).foregroundStyle(color(a.severity))
                        VStack(alignment: .leading, spacing: 3) {
                            Text(a.title).font(.subheadline.weight(a.acknowledgedAt == nil ? .semibold : .regular))
                            if let b = a.body { Text(b).font(.caption).foregroundStyle(.secondary) }
                            Text(Fmt.relative(a.createdAt)).font(.caption2).foregroundStyle(.tertiary)
                        }
                        Spacer()
                        if a.acknowledgedAt == nil {
                            Button("Dismiss") { Task { await ack(a) } }.font(.caption)
                        }
                    }
                    .opacity(a.acknowledgedAt == nil ? 1 : 0.6)
                }
            }
        }
        .navigationTitle("Alerts")
        .refreshable { await load() }
        .task(id: app.refreshToken) { await load() }
    }

    private func icon(_ s: String) -> String {
        switch s { case "critical": return "exclamationmark.octagon.fill"; case "warning": return "exclamationmark.triangle.fill"; default: return "info.circle.fill" }
    }
    private func color(_ s: String) -> Color {
        switch s { case "critical": return Theme.critical; case "warning": return Theme.warning; default: return Theme.accent }
    }

    private func load() async {
        guard let api = app.api else { return }
        if state.value == nil { state = .loading }
        do { state = .loaded(try await api.alerts()) }
        catch let e as APIError { state = .failed(e) } catch { state = .failed(.network(error.localizedDescription)) }
    }

    private func ack(_ a: AlertItem) async {
        guard let api = app.api else { return }
        do { _ = try await api.ackAlert(a.id); await load(); await app.reloadBootstrap() } catch { app.handle(error: error) }
    }
}

public struct AuditLogScreen: View {
    @Environment(AppModel.self) private var app
    @State private var state: LoadState<[AuditEntry]> = .idle
    @State private var search = ""

    public init() {}

    public var body: some View {
        AsyncContent(state, retry: { await load() }) { rows in
            let filtered = search.isEmpty ? rows : rows.filter {
                $0.action.localizedCaseInsensitiveContains(search) || $0.route.localizedCaseInsensitiveContains(search) || ($0.target ?? "").contains(search)
            }
            if filtered.isEmpty {
                EmptyStateView("Nothing logged", message: "Every change made by you, a rule or the server is recorded here.", systemImage: "list.bullet.rectangle")
            } else {
                List(filtered) { e in AuditRow(entry: e) }
            }
        }
        .searchable(text: $search)
        .navigationTitle("Audit log")
        .refreshable { await load() }
        .task(id: "\(app.selectedSiteId ?? "")-\(app.refreshToken)") { await load() }
    }

    private func load() async {
        guard let api = app.api else { return }
        if state.value == nil { state = .loading }
        do { state = .loaded(try await api.audit(siteId: app.selectedSiteId)) }
        catch let e as APIError { state = .failed(e) } catch { state = .failed(.network(error.localizedDescription)) }
    }
}

struct AuditRow: View {
    let entry: AuditEntry
    @State private var open = false

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack {
                Text(Fmt.humanize(entry.action)).font(.subheadline.weight(.semibold))
                Spacer()
                Text(Fmt.dateTime(entry.createdAt)).font(.caption2).foregroundStyle(.secondary)
            }
            Text("\(entry.actor) · \(entry.route)\(entry.target.map { " · \($0)" } ?? "")").font(.caption).foregroundStyle(.secondary).lineLimit(2)
            if let d = entry.detail, !d.displayPairs.isEmpty {
                DisclosureGroup("Details", isExpanded: $open) {
                    ForEach(Array(d.displayPairs.enumerated()), id: \.offset) { _, p in KeyValueRow(Fmt.humanize(p.0), p.1) }
                }
                .font(.caption)
            }
        }
        .padding(.vertical, 2)
    }
}
