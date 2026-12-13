import MetaAdzKit
import SwiftUI

public enum LoadState<T> {
    case idle
    case loading
    case loaded(T)
    case failed(APIError)

    public var value: T? {
        if case .loaded(let v) = self { return v }
        return nil
    }
}

/// Renders loading / error / permission-denied states consistently; never shows placeholder data as real.
public struct AsyncContent<T, Content: View>: View {
    let state: LoadState<T>
    let retry: () async -> Void
    @ViewBuilder let content: (T) -> Content

    public init(_ state: LoadState<T>, retry: @escaping () async -> Void, @ViewBuilder content: @escaping (T) -> Content) {
        self.state = state
        self.retry = retry
        self.content = content
    }

    public var body: some View {
        switch state {
        case .idle, .loading:
            ProgressView("Loading…")
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .padding()
        case .failed(let error):
            ErrorStateView(error: error, retry: retry)
        case .loaded(let value):
            content(value)
        }
    }
}

public struct ErrorStateView: View {
    let error: APIError
    let retry: () async -> Void

    public init(error: APIError, retry: @escaping () async -> Void) {
        self.error = error
        self.retry = retry
    }

    public var body: some View {
        ContentUnavailableView {
            Label(error.isPermissionDenied ? "Permission needed" : "Couldn't load", systemImage: error.isPermissionDenied ? "lock.shield" : "exclamationmark.triangle")
        } description: {
            Text(error.errorDescription ?? "Unknown error")
        } actions: {
            Button("Try again") { Task { await retry() } }
                .buttonStyle(.borderedProminent)
        }
    }
}

public struct EmptyStateView: View {
    let title: String
    let message: String
    let systemImage: String

    public init(_ title: String, message: String, systemImage: String) {
        self.title = title
        self.message = message
        self.systemImage = systemImage
    }

    public var body: some View {
        ContentUnavailableView(title, systemImage: systemImage, description: Text(message))
    }
}

public struct MetricTile: View {
    let title: String
    let value: String
    let caption: String?
    let help: String?

    public init(_ title: String, value: String, caption: String? = nil, help: String? = nil) {
        self.title = title
        self.value = value
        self.caption = caption
        self.help = help
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).font(.caption).foregroundStyle(.secondary)
            Text(value)
                .font(.title3.weight(.semibold).monospacedDigit())
                .foregroundStyle(Theme.navy)
                .minimumScaleFactor(0.6)
                .lineLimit(1)
            if let caption {
                Text(caption).font(.caption2).foregroundStyle(.secondary).lineLimit(2)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .cardStyle()
        .accessibilityElement(children: .combine)
        .accessibilityHint(help ?? "")
        .help(help ?? "")
    }
}

public struct SourceBadge: View {
    public enum Source { case stripe, meta }
    let source: Source

    public init(_ source: Source) { self.source = source }

    public var body: some View {
        Label(source == .stripe ? "Stripe ledger" : "Meta-attributed", systemImage: source == .stripe ? "creditcard" : "megaphone")
            .font(.caption.weight(.semibold))
            .padding(.horizontal, 8)
            .padding(.vertical, 3)
            .background((source == .stripe ? Theme.stripe : Theme.meta).opacity(0.12), in: Capsule())
            .foregroundStyle(source == .stripe ? Theme.stripe : Theme.meta)
    }
}

public struct StatusBadge: View {
    let status: String

    public init(_ status: String?) { self.status = status ?? "unknown" }

    public var body: some View {
        Text(Fmt.humanize(status.lowercased()))
            .font(.caption2.weight(.semibold))
            .padding(.horizontal, 6)
            .padding(.vertical, 2)
            .background(Theme.statusColor(status).opacity(0.15), in: Capsule())
            .foregroundStyle(Theme.statusColor(status))
            .accessibilityLabel("Status \(status)")
    }
}

public struct FreshnessBanner: View {
    let fetchedAt: String?
    let stale: Bool
    let timezone: String
    let window: String

    public init(fetchedAt: String?, stale: Bool, timezone: String, window: String) {
        self.fetchedAt = fetchedAt
        self.stale = stale
        self.timezone = timezone
        self.window = window
    }

    public var body: some View {
        HStack(spacing: 8) {
            Image(systemName: stale ? "clock.badge.exclamationmark" : "clock")
                .foregroundStyle(stale ? Theme.warning : .secondary)
            VStack(alignment: .leading, spacing: 2) {
                Text(fetchedAt == nil ? "Meta Insights not synced yet" : "Meta Insights synced \(Fmt.relative(fetchedAt))\(stale ? " (stale)" : "")")
                    .font(.footnote.weight(stale ? .semibold : .regular))
                Text("Attribution: \(window.replacingOccurrences(of: "_", with: " ")) · Time zone: \(timezone)")
                    .font(.caption2)
                    .foregroundStyle(.secondary)
            }
            Spacer()
        }
        .padding(10)
        .background((stale ? Theme.warning : Color.secondary).opacity(0.08), in: RoundedRectangle(cornerRadius: 10))
        .accessibilityElement(children: .combine)
    }
}

public struct LintList: View {
    let issues: [LintIssue]

    public init(_ issues: [LintIssue]) { self.issues = issues }

    public var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            ForEach(Array(issues.enumerated()), id: \.offset) { _, i in
                HStack(alignment: .top, spacing: 6) {
                    Image(systemName: i.severity == "error" ? "xmark.octagon.fill" : i.severity == "warning" ? "exclamationmark.triangle.fill" : "info.circle")
                        .foregroundStyle(i.severity == "error" ? Theme.critical : i.severity == "warning" ? Theme.warning : .secondary)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(i.message).font(.footnote)
                        if let s = i.suggestion { Text(s).font(.caption).foregroundStyle(.secondary) }
                    }
                }
            }
        }
    }
}

public struct KeyValueRow: View {
    let key: String
    let value: String

    public init(_ key: String, _ value: String) {
        self.key = key
        self.value = value
    }

    public var body: some View {
        LabeledContent(key) {
            Text(value).multilineTextAlignment(.trailing).textSelection(.enabled)
        }
    }
}

/// Site picker shown in toolbars.
public struct SitePicker: View {
    @Environment(AppModel.self) private var app

    public init() {}

    public var body: some View {
        @Bindable var app = app
        if app.sites.count > 1 {
            Picker("Site", selection: Binding(get: { app.site?.id ?? "" }, set: { app.selectedSiteId = $0 })) {
                ForEach(app.sites) { s in Text(s.name).tag(s.id) }
            }
            .pickerStyle(.menu)
        }
    }
}

public struct RangePicker: View {
    @Environment(AppModel.self) private var app

    public init() {}

    public var body: some View {
        @Bindable var app = app
        Picker("Range", selection: $app.range) {
            ForEach(DateRangePreset.allCases) { p in Text(p.title).tag(p) }
        }
        .pickerStyle(.segmented)
        .accessibilityLabel("Date range")
    }
}

/// Wraps a view that needs a selected site.
public struct RequireSite<Content: View>: View {
    @Environment(AppModel.self) private var app
    @ViewBuilder let content: (Site) -> Content

    public init(@ViewBuilder content: @escaping (Site) -> Content) { self.content = content }

    public var body: some View {
        if let site = app.site {
            content(site)
        } else if let e = app.bootstrapError {
            ErrorStateView(error: e) { await app.reloadBootstrap() }
        } else if app.bootstrap == nil {
            ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
        } else {
            AddSiteView()
        }
    }
}

public struct ToastModifier: ViewModifier {
    @Environment(AppModel.self) private var app

    public func body(content: Content) -> some View {
        @Bindable var app = app
        content.overlay(alignment: .bottom) {
            if let t = app.toast {
                Text(t)
                    .font(.footnote)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 10)
                    .background(.regularMaterial, in: Capsule())
                    .padding(.bottom, 24)
                    .transition(.move(edge: .bottom).combined(with: .opacity))
                    .task(id: t) {
                        try? await Task.sleep(nanoseconds: 4_000_000_000)
                        if app.toast == t { app.toast = nil }
                    }
                    .accessibilityAddTraits(.isStaticText)
            }
        }
        .animation(.default, value: app.toast)
    }
}

public extension View {
    func appToasts() -> some View { modifier(ToastModifier()) }
}
