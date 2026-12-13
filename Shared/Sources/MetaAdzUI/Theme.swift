import MetaAdzKit
import SwiftUI

/// Restrained native analytics style: neutral background, navy type, blue accent.
public enum Theme {
    public static let navy = Color(red: 15 / 255, green: 31 / 255, blue: 61 / 255)
    public static let accent = Color(red: 31 / 255, green: 94 / 255, blue: 255 / 255)
    public static let stripe = Color(red: 99 / 255, green: 91 / 255, blue: 255 / 255)
    public static let meta = Color(red: 8 / 255, green: 102 / 255, blue: 255 / 255)
    public static let positive = Color.green
    public static let warning = Color.orange
    public static let critical = Color.red

    public static var cardBackground: Color {
        #if os(iOS)
        Color(uiColor: .secondarySystemGroupedBackground)
        #else
        Color(nsColor: .controlBackgroundColor)
        #endif
    }

    public static var pageBackground: Color {
        #if os(iOS)
        Color(uiColor: .systemGroupedBackground)
        #else
        Color(nsColor: .windowBackgroundColor)
        #endif
    }

    public static func statusColor(_ status: String?) -> Color {
        switch (status ?? "").uppercased() {
        case "ACTIVE", "SENT", "PAID", "EXECUTED", "CONNECTED", "APPROVED", "OK": return .green
        case "PAUSED", "QUEUED", "PENDING", "PENDING_APPROVAL", "RECOMMENDED", "DRAFT", "VALIDATED", "PUBLISHED_PAUSED", "CAMPAIGN_PAUSED", "ADSET_PAUSED": return .orange
        case "FAILED", "ERROR", "DISAPPROVED", "REJECTED", "REFUNDED", "DISPUTED", "REVOKED", "WITH_ISSUES": return .red
        default: return .secondary
        }
    }
}

public extension View {
    func cardStyle() -> some View {
        padding(14)
            .background(Theme.cardBackground, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    }

    @ViewBuilder func inlineNavigationTitle() -> some View {
        #if os(iOS)
        navigationBarTitleDisplayMode(.inline)
        #else
        self
        #endif
    }
}

public enum Clipboard {
    public static func copy(_ s: String) {
        #if os(iOS)
        UIPasteboard.general.string = s
        #else
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(s, forType: .string)
        #endif
    }
}
