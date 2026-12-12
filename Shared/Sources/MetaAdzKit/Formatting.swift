import Foundation

public enum Fmt {
    /// Minor units -> localized currency string. Zero-decimal currencies handled.
    public static func money(_ minor: Int?, currency: String) -> String {
        guard let minor else { return "–" }
        let code = currency.uppercased()
        let divisor = zeroDecimal.contains(code) ? 1.0 : 100.0
        let f = NumberFormatter()
        f.numberStyle = .currency
        f.currencyCode = code
        f.maximumFractionDigits = divisor == 1 ? 0 : 2
        return f.string(from: NSNumber(value: Double(minor) / divisor)) ?? "\(code) \(Double(minor) / divisor)"
    }

    public static func compactMoney(_ minor: Int?, currency: String) -> String {
        guard let minor else { return "–" }
        let code = currency.uppercased()
        let major = Double(minor) / (zeroDecimal.contains(code) ? 1 : 100)
        if abs(major) >= 10_000 {
            return (major / 1000).formatted(.number.precision(.fractionLength(1))) + "k " + code
        }
        return money(minor, currency: currency)
    }

    static let zeroDecimal: Set<String> = ["BIF", "CLP", "DJF", "GNF", "JPY", "KMF", "KRW", "MGA", "PYG", "RWF", "UGX", "VND", "VUV", "XAF", "XOF", "XPF"]

    public static func cpa(_ r: Ratio, currency: String) -> String {
        if let v = r.value { return money(Int(v.rounded()), currency: currency) }
        return r.label ?? "–"
    }

    public static func roas(_ r: Ratio) -> String {
        if let v = r.value { return v.formatted(.number.precision(.fractionLength(2))) + "×" }
        return r.label ?? "–"
    }

    public static func percent(_ v: Double?) -> String {
        guard let v else { return "–" }
        return v.formatted(.percent.precision(.fractionLength(0)))
    }

    public static func count(_ v: Double) -> String {
        v.rounded() == v ? Int(v).formatted() : v.formatted(.number.precision(.fractionLength(1)))
    }

    public static func count(_ v: Int) -> String { v.formatted() }

    /// Parses Postgres/ISO timestamps, including 6-digit fractional seconds and "+00:00" offsets.
    public static func date(_ s: String?) -> Date? {
        guard var s, !s.isEmpty else { return nil }
        if s.count == 10, let d = dayFormatter.date(from: s) { return d }
        if let dot = s.firstIndex(of: ".") {
            var end = s.index(after: dot)
            while end < s.endIndex, s[end].isNumber { end = s.index(after: end) }
            let frac = s[s.index(after: dot)..<end]
            let trimmed = String(frac.prefix(3)).padding(toLength: 3, withPad: "0", startingAt: 0)
            s.replaceSubrange(s.index(after: dot)..<end, with: trimmed)
            return isoFrac.date(from: s)
        }
        return iso.date(from: s)
    }

    public static func relative(_ s: String?) -> String {
        guard let d = date(s) else { return "never" }
        return RelativeDateTimeFormatter().localizedString(for: d, relativeTo: Date())
    }

    public static func dateTime(_ s: String?) -> String {
        guard let d = date(s) else { return "–" }
        return d.formatted(date: .abbreviated, time: .shortened)
    }

    public static func day(_ s: String?) -> String {
        guard let d = date(s) else { return s ?? "–" }
        return d.formatted(.dateTime.month(.abbreviated).day())
    }

    public static func isoDay(_ d: Date) -> String { dayFormatter.string(from: d) }

    /// YYYY-MM-DD of `now` shifted by `offsetDays` in the given IANA timezone (e.g. the site's), so
    /// "today" and "yesterday" match how the server buckets hours.
    public static func localDay(offsetDays: Int = 0, timeZone: String, now: Date = Date()) -> String {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = TimeZone(identifier: timeZone) ?? .current
        let shifted = cal.date(byAdding: .day, value: offsetDays, to: now) ?? now
        let c = cal.dateComponents([.year, .month, .day], from: shifted)
        return String(format: "%04d-%02d-%02d", c.year ?? 1970, c.month ?? 1, c.day ?? 1)
    }

    /// "9 PM" style label for an hour of the day (0-23).
    public static func hourLabel(_ hour: Int) -> String {
        let h = ((hour % 24) + 24) % 24
        if h == 0 { return "12 AM" }
        if h == 12 { return "12 PM" }
        return h < 12 ? "\(h) AM" : "\(h - 12) PM"
    }

    public static let dayFormatter: DateFormatter = {
        let f = DateFormatter()
        f.calendar = Calendar(identifier: .gregorian)
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = TimeZone(identifier: "UTC")
        f.dateFormat = "yyyy-MM-dd"
        return f
    }()

    nonisolated(unsafe) static let iso: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime]
        return f
    }()

    nonisolated(unsafe) static let isoFrac: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()

    /// "pause_no_purchases" -> "Pause no purchases"; "windowSpendCents" -> "Window spend cents"
    public static func humanize(_ key: String) -> String {
        var out = ""
        for ch in key {
            if ch == "_" { out.append(" ") }
            else if ch.isUppercase { out.append(" "); out.append(Character(ch.lowercased())) }
            else { out.append(ch) }
        }
        let t = out.trimmingCharacters(in: .whitespaces)
        return t.prefix(1).uppercased() + t.dropFirst()
    }

    /// Days remaining until a YYYY-MM-DD date (inclusive of today), nil if past.
    public static func daysUntil(_ day: String?, now: Date = Date()) -> Int? {
        guard let day, let end = dayFormatter.date(from: day) else { return nil }
        let start = dayFormatter.date(from: isoDay(now)) ?? now
        let n = Int((end.timeIntervalSince(start) / 86_400).rounded())
        return n >= 0 ? n : nil
    }
}

/// Date range presets for reports.
public enum DateRangePreset: String, CaseIterable, Identifiable, Sendable {
    case today, last7, last14, last30, season
    public var id: String { rawValue }
    public var title: String {
        switch self {
        case .today: return "Today"
        case .last7: return "7 days"
        case .last14: return "14 days"
        case .last30: return "30 days"
        case .season: return "Season"
        }
    }

    public func range(now: Date = Date(), seasonStart: String = "2026-11-01") -> (from: String, to: String) {
        let to = Fmt.isoDay(now)
        let back: (Int) -> String = { Fmt.isoDay(now.addingTimeInterval(TimeInterval(-86_400 * $0))) }
        switch self {
        case .today: return (to, to)
        case .last7: return (back(6), to)
        case .last14: return (back(13), to)
        case .last30: return (back(29), to)
        case .season: return (seasonStart, to)
        }
    }
}
