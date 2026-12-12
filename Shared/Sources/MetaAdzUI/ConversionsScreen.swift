import MetaAdzKit
import SwiftUI

public struct ConversionsScreen: View {
    @Environment(AppModel.self) private var app
    @State private var state: LoadState<[Conversion]> = .idle
    @State private var selected: Conversion?
    @State private var testing = false

    public init() {}

    public var body: some View {
        RequireSite { site in
            AsyncContent(state, retry: { await load(site) }) { rows in
                if rows.isEmpty {
                    EmptyStateView("No paid orders yet", message: app.connection("stripe") == nil ? "Connect Stripe in Settings and add the webhook." : "Orders appear here as soon as Stripe confirms payment.", systemImage: "creditcard")
                } else {
                    List(rows) { c in
                        Button { selected = c } label: {
                            ConversionRow(c: c).contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
            .navigationTitle("Conversions")
            .toolbar {
                ToolbarItem(placement: .primaryAction) {
                    Button {
                        Task { await sendTest(site) }
                    } label: {
                        if testing { ProgressView() } else { Label("Send test Purchase", systemImage: "paperplane") }
                    }
                    .help("Sends a test Purchase to Meta using your Events Manager test code")
                    .disabled(testing)
                }
            }
            .sheet(item: $selected) { c in
                NavigationStack {
                    ConversionDetail(c: c, site: site) { await load(site) }
                }
                #if os(macOS)
                .frame(minWidth: 480, minHeight: 520)
                #endif
            }
            .refreshable { await load(site) }
            .task(id: "\(site.id)-\(app.refreshToken)") { await load(site) }
        }
    }

    private func load(_ site: Site) async {
        guard let api = app.api else { return }
        if state.value == nil { state = .loading }
        do { state = .loaded(try await api.conversions(siteId: site.id)) }
        catch let e as APIError { state = .failed(e) } catch { state = .failed(.network(error.localizedDescription)) }
    }

    private func sendTest(_ site: Site) async {
        guard let api = app.api else { return }
        testing = true
        defer { testing = false }
        do {
            let r = try await api.sendTestEvent(siteId: site.id)
            app.notify(r.sent > 0 ? "Test Purchase sent. Check Events Manager → Test events." : "Test event wasn't accepted. Check the Meta connection and test code.")
        } catch { app.handle(error: error) }
    }
}

struct ConversionRow: View {
    let c: Conversion

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text(Fmt.money(c.amountCents, currency: c.currency)).font(.headline.monospacedDigit())
                if !c.livemode { Text("TEST").font(.caption2.bold()).foregroundStyle(Theme.warning) }
                Spacer()
                StatusBadge(c.status)
            }
            HStack(spacing: 8) {
                Text(Fmt.dateTime(c.paidAt))
                Text("·")
                Text(c.kind == "one_time" ? "One-time" : c.kind == "subscription_first" ? "First subscription payment" : "Renewal")
            }
            .font(.caption).foregroundStyle(.secondary)
            HStack(spacing: 10) {
                Label(c.capiStatus == "none" ? "Not sent to Meta" : "Meta: \(c.capiStatus)", systemImage: "arrow.up.forward.circle")
                    .foregroundStyle(Theme.statusColor(c.capiStatus))
                Label(c.attributionFields == nil ? "No site visit matched" : (c.attributionFields!.fbc || c.attributionFields!.fbp) ? "Meta IDs present" : "Visit matched", systemImage: "link")
                    .foregroundStyle(c.attributionFields == nil ? Theme.warning : .secondary)
                if c.metaAdId != nil { Label("Ad", systemImage: "megaphone").foregroundStyle(Theme.meta) }
            }
            .font(.caption2)
        }
        .padding(.vertical, 2)
        .accessibilityElement(children: .combine)
    }
}

struct ConversionDetail: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var dismiss
    let c: Conversion
    let site: Site
    let reload: () async -> Void
    @State private var busy = false

    var body: some View {
        Form {
            Section("Stripe payment") {
                KeyValueRow("Amount", Fmt.money(c.amountCents, currency: c.currency))
                KeyValueRow("Paid", Fmt.dateTime(c.paidAt))
                KeyValueRow("Type", Fmt.humanize(c.kind))
                KeyValueRow("Counts as new order", c.isAcquisition ? "Yes" : "No")
                KeyValueRow("Mode", c.livemode ? "Live" : "Test")
                if let s = c.stripeCheckoutSessionId { KeyValueRow("Checkout session", s) }
                if let s = c.stripeInvoiceId { KeyValueRow("Invoice", s) }
            }
            Section("Refunds & disputes") {
                if (c.paymentAdjustments ?? []).isEmpty { Text("None").foregroundStyle(.secondary) }
                ForEach(Array((c.paymentAdjustments ?? []).enumerated()), id: \.offset) { _, a in
                    KeyValueRow("\(Fmt.humanize(a.kind)) · \(Fmt.dateTime(a.occurredAt))", Fmt.money(a.amountCents, currency: c.currency))
                }
            }
            Section("Attribution (first-party)") {
                if let a = c.attributionFields {
                    KeyValueRow("Meta browser ID (fbp)", a.fbp ? "Present" : "Missing")
                    KeyValueRow("Meta click ID (fbc)", a.fbc ? "Present" : "Missing")
                    KeyValueRow("UTM source", a.utmSource ?? "–")
                    KeyValueRow("UTM campaign", a.utmCampaign ?? "–")
                    KeyValueRow("UTM content (ad)", a.utmContent ?? "–")
                    KeyValueRow("Consent", a.consent ?? "unknown")
                    KeyValueRow("First visit", Fmt.dateTime(a.firstTouchAt))
                } else {
                    Text("No site visit was linked to this checkout. Make sure the tracker is installed and the checkout passes attribution_id in Stripe metadata.")
                        .font(.footnote).foregroundStyle(.secondary)
                }
            }
            Section("Meta Conversions API") {
                if let e = c.metaEvents?.first {
                    KeyValueRow("Status", e.status)
                    KeyValueRow("Event", "\(e.eventName) · \(e.eventId)")
                    KeyValueRow("Attempts", "\(e.attempts)")
                    if let s = e.sentAt { KeyValueRow("Sent", Fmt.dateTime(s)) }
                    if let code = e.testEventCode { KeyValueRow("Test code", code) }
                    if let err = e.error { Text(err).font(.footnote).foregroundStyle(Theme.critical) }
                    if e.status != "sent" {
                        Button("Retry delivery") { Task { await resend() } }.disabled(busy)
                    }
                } else {
                    Text(c.isAcquisition ? "Not queued (CAPI may be off for this site)." : "Not sent: doesn't count as a new order under your conversion definition.")
                        .font(.footnote).foregroundStyle(.secondary)
                }
            }
        }
        .formStyle(.grouped)
        .navigationTitle("Order")
        .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Done") { dismiss() } } }
    }

    private func resend() async {
        guard let api = app.api else { return }
        busy = true
        defer { busy = false }
        do {
            let r = try await api.resendConversion(siteId: site.id, paymentId: c.id)
            app.notify(r.sent > 0 ? "Delivered to Meta." : "Still failing; see the error.")
            await reload()
            dismiss()
        } catch { app.handle(error: error) }
    }
}
