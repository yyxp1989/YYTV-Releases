import Darwin
import Foundation

enum UpdateProfileSnapshot {
    static let items = ["Local Storage", "IndexedDB", "Sync", "Server", "Metadata", "Preferences", "WebStorage", "Session Storage", "Network", "Cookies"]
    private static let fm = FileManager.default

    struct CloudFileUnavailable: LocalizedError {
        var errorDescription: String? { "iCloud 资料未能下载。请在 Finder 下载 YYTV 资料目录后重试。" }
    }

    private static func fileInfo(_ url: URL) throws -> stat? {
        var info = stat()
        if lstat(url.path, &info) == 0 { return info }
        if errno == ENOENT { return nil }
        throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno))
    }

    private static func isDiagnosticLog(_ components: [String]) -> Bool {
        let parent = Array(components.dropLast())
        let isLevelDB = parent == ["Local Storage", "leveldb"] || parent == ["Session Storage"] ||
            (parent.count == 2 && parent[0] == "IndexedDB" && parent[1].hasSuffix(".indexeddb.leveldb"))
        guard isLevelDB, let name = components.last else { return false }
        return name.range(of: #"^LOG(?: [0-9]+)?(?:\.old)?$|^LOG\.old [0-9]+$"#, options: .regularExpression) != nil
    }

    private static func copyItem(_ source: URL, to target: URL, components: [String]) throws {
        if isDiagnosticLog(components) { return }
        guard let info = try fileInfo(source) else { throw CocoaError(.fileReadNoSuchFile) }
        let type = info.st_mode & S_IFMT
        if components.count == 1 && type == S_IFLNK { throw CocoaError(.fileReadInvalidFileName) }
        do {
            switch type {
            case S_IFDIR:
                try fm.createDirectory(at: target, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
                for name in try fm.contentsOfDirectory(atPath: source.path) {
                    try copyItem(source.appendingPathComponent(name), to: target.appendingPathComponent(name), components: components + [name])
                }
            case S_IFREG, S_IFLNK:
                try fm.copyItem(at: source, to: target)
                guard let copied = try fileInfo(target) else { throw CocoaError(.fileReadNoSuchFile) }
                if copied.st_flags & UInt32(SF_DATALESS) != 0 { throw CloudFileUnavailable() }
            default:
                throw CocoaError(.fileReadUnsupportedScheme)
            }
        } catch {
            if info.st_flags & UInt32(SF_DATALESS) != 0 {
                var underlying: NSError? = error as NSError
                while let cause = underlying {
                    if cause.domain == NSPOSIXErrorDomain && cause.code == Int(ETIMEDOUT) { throw CloudFileUnavailable() }
                    underlying = cause.userInfo[NSUnderlyingErrorKey] as? NSError
                }
            }
            throw error
        }
    }

    static func create(from profile: URL, at backup: URL) throws -> [String] {
        try fm.createDirectory(at: backup, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        var present = [String]()
        for name in items {
            let source = profile.appendingPathComponent(name)
            if try fileInfo(source) != nil {
                try copyItem(source, to: backup.appendingPathComponent(name), components: [name])
                present.append(name)
            }
        }
        return present
    }

    static func restore(from backup: URL, to profile: URL, present: [String], work: URL) throws {
        let saved = Set(present)
        guard saved.isSubset(of: items), saved.count == present.count else { throw CocoaError(.fileReadCorruptFile) }
        let incoming = work.appendingPathComponent("incoming")
        let displaced = work.appendingPathComponent("displaced")
        try fm.createDirectory(at: work, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        try fm.createDirectory(at: incoming, withIntermediateDirectories: false)
        try fm.createDirectory(at: displaced, withIntermediateDirectories: false)
        // Read the complete snapshot before moving any live data.
        for name in present {
            try copyItem(backup.appendingPathComponent(name), to: incoming.appendingPathComponent(name), components: [name])
        }
        var moves: [(from: URL, to: URL)] = []
        do {
            for name in items {
                let current = profile.appendingPathComponent(name)
                if try fileInfo(current) != nil {
                    let preserved = displaced.appendingPathComponent(name)
                    try fm.moveItem(at: current, to: preserved)
                    moves.append((current, preserved))
                }
                if saved.contains(name) {
                    let replacement = incoming.appendingPathComponent(name)
                    try fm.moveItem(at: replacement, to: current)
                    moves.append((replacement, current))
                }
            }
        } catch {
            for move in moves.reversed() { try? fm.moveItem(at: move.to, to: move.from) }
            throw error
        }
        try? fm.removeItem(at: work)
    }
}
