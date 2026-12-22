import Foundation

struct PendingShares {
    static let appGroup = "group.com.neophi.prototype"
    static let limit = 8192

    struct Share: Codable {
        let id: String
        let url: String
        let createdAt: String?
    }

    private static func directory() throws -> URL {
        let manager = FileManager.default
        guard let container = manager.containerURL(forSecurityApplicationGroupIdentifier: appGroup) else {
            throw CocoaError(.fileNoSuchFile)
        }
        var queue = container.appendingPathComponent("pending-shares", isDirectory: true)
        try manager.createDirectory(at: queue, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try queue.setResourceValues(values)
        return queue
    }

    static func link(from text: String) -> URL? {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.rangeOfCharacter(from: .whitespacesAndNewlines) == nil,
           let url = URL(string: trimmed), accepts(url) { return url }
        let detector = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.link.rawValue)
        return detector?.matches(in: text, range: NSRange(text.startIndex..., in: text)).compactMap(\.url).first(where: accepts)
    }

    private static func accepts(_ url: URL) -> Bool {
        ["http", "https"].contains(url.scheme?.lowercased() ?? "") &&
        url.host?.isEmpty == false && url.user == nil && url.password == nil && url.absoluteString.count <= limit
    }

    static func enqueue(_ url: URL) throws {
        let entry = Share(id: UUID().uuidString, url: url.absoluteString, createdAt: ISO8601DateFormatter().string(from: Date()))
        let destination = try directory().appendingPathComponent(entry.id).appendingPathExtension("json")
        try JSONEncoder().encode(entry).write(to: destination, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }

    static func pending() throws -> [Share] {
        let files = try FileManager.default.contentsOfDirectory(
            at: directory(), includingPropertiesForKeys: [.creationDateKey], options: [.skipsHiddenFiles]
        )
        let dated = files.filter { $0.pathExtension == "json" }.map { file in
            (file, (try? file.resourceValues(forKeys: [.creationDateKey]).creationDate) ?? .distantPast)
        }
        return try dated.sorted { $0.1 < $1.1 }.map { file, _ in
            try JSONDecoder().decode(Share.self, from: Data(contentsOf: file))
        }
    }

    static func acknowledge(_ ids: [String]) throws {
        let queue = try directory()
        for id in ids {
            guard let entry = UUID(uuidString: id) else { continue }
            let file = queue.appendingPathComponent(entry.uuidString).appendingPathExtension("json")
            do { try FileManager.default.removeItem(at: file) }
            catch CocoaError.fileNoSuchFile { continue }
        }
    }
}
