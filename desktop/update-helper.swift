import AppKit
import Foundation
import CryptoKit
import Darwin

// Replaced at build time from the committed public trust file; never from a job.
let trustedPublicKey = "__YYTV_UPDATE_PUBLIC_KEY__"
let trustedKeyID = "__YYTV_UPDATE_KEY_ID__"
let appID = "org.librespark.libretv.desktop"
let fm = FileManager.default
struct Failure: Error, CustomStringConvertible { let description: String; init(_ text: String) { description = text } }
func require(_ condition: Bool, _ message: String) throws { if !condition { throw Failure(message) } }
func canonical(_ path: String) -> String {
    if let pointer = realpath(path, nil) { defer { free(pointer) }; return String(cString: pointer) }
    return URL(fileURLWithPath: path).standardizedFileURL.path
}
func json(_ url: URL) throws -> [String: Any] { try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any] ?? [:] }
func writeJSON(_ data: [String: Any], _ url: URL) throws { try JSONSerialization.data(withJSONObject: data, options: [.sortedKeys]).write(to: url, options: [.atomic]); try fm.setAttributes([.posixPermissions: 0o600], ofItemAtPath: url.path) }
func command(_ executable: String, _ args: [String]) throws -> String {
    let p = Process(), pipe = Pipe(); p.executableURL = URL(fileURLWithPath: executable); p.arguments = args
    p.standardOutput = pipe; p.standardError = pipe; try p.run()
    let data = pipe.fileHandleForReading.readDataToEndOfFile(); p.waitUntilExit()
    try require(p.terminationStatus == 0, "系统校验或文件操作失败：\(URL(fileURLWithPath: executable).lastPathComponent)")
    return String(data: data, encoding: .utf8) ?? ""
}
func digest(_ url: URL) throws -> String {
    let handle = try FileHandle(forReadingFrom: url); defer { try? handle.close() }
    var hasher = SHA256()
    while let bytes = try handle.read(upToCount: 1024 * 1024), !bytes.isEmpty { hasher.update(data: bytes) }
    return hasher.finalize().map { String(format: "%02x", $0) }.joined()
}
func bundleCheck(_ app: URL, _ version: String) throws {
    let info = try jsonPlist(app.appendingPathComponent("Contents/Info.plist"))
    try require(info["CFBundleIdentifier"] as? String == appID && info["CFBundleShortVersionString"] as? String == version && info["CFBundleVersion"] as? String == version && info["CFBundleExecutable"] as? String == "YYTV", "应用身份或版本校验失败")
    _ = try command("/usr/bin/codesign", ["--verify", "--deep", "--strict", app.path])
    let architectures = try command("/usr/bin/lipo", ["-archs", app.appendingPathComponent("Contents/MacOS/YYTV").path]).trimmingCharacters(in: .whitespacesAndNewlines)
    try require(architectures == "arm64", "更新包不是 Apple Silicon 专用版本")
}
func jsonPlist(_ url: URL) throws -> [String: Any] { try PropertyListSerialization.propertyList(from: Data(contentsOf: url), options: [], format: nil) as? [String: Any] ?? [:] }
func swap(_ a: URL, _ b: URL) throws {
    if renameatx_np(AT_FDCWD, a.path, AT_FDCWD, b.path, UInt32(RENAME_SWAP)) != 0 { throw Failure("无法原子替换应用（\(errno)），旧版仍保留") }
}

final class Installer {
    let jobURL: URL, work: URL, app: URL, prepared: URL, userData: URL, backup: URL, result: URL
    let job: [String: Any], nonce: String, version: String, previous: String, parent: pid_t
    var swapped = false, launched: NSRunningApplication?, backupComplete = false
    let profileItems = ["Local Storage", "IndexedDB", "Sync", "Server", "Metadata", "Preferences", "WebStorage", "Session Storage", "Network", "Cookies"]
    let label: NSTextField
    init(_ file: String, _ label: NSTextField) throws {
        jobURL = URL(fileURLWithPath: canonical(file)); work = jobURL.deletingLastPathComponent(); job = try json(jobURL)
        guard let dataPath = job["userData"] as? String, let appPath = job["appPath"] as? String, let n = job["nonce"] as? String, let v = job["version"] as? String, let old = job["fromVersion"] as? String, let pid = job["parentPid"] as? Int else { throw Failure("安装任务无效") }
        nonce = n; version = v; previous = old; parent = pid_t(pid); userData = URL(fileURLWithPath: canonical(dataPath)); app = URL(fileURLWithPath: canonical(appPath))
        try require(n.range(of: "^[a-f0-9]{48}$", options: .regularExpression) != nil && work.lastPathComponent == n && work.deletingLastPathComponent().path == userData.appendingPathComponent("Updates/jobs").path, "安装任务路径无效")
        try require(app.pathExtension == "app" && !app.path.contains("/AppTranslocation/") && !app.path.hasPrefix("/Volumes/") && fm.isWritableFile(atPath: app.deletingLastPathComponent().path), "请先把 YYTV 移到可写的 Applications 目录")
        prepared = app.deletingLastPathComponent().appendingPathComponent(".YYTV-update-\(n).app")
        backup = userData.appendingPathComponent("Backups/before-update-\(old)-to-\(v)-\(n.prefix(8))")
        result = userData.appendingPathComponent("Updates/result.json"); self.label = label
    }
    func status(_ text: String) { DispatchQueue.main.async { self.label.stringValue = text } }
    func verify() throws {
        let envelope = try json(work.appendingPathComponent("manifest.json"))
        guard envelope["schemaVersion"] as? Int == 1, envelope["keyId"] as? String == trustedKeyID, let payload64 = envelope["payload"] as? String, let bytes = Data(base64Encoded: payload64), let sig64 = envelope["signature"] as? String, let signature = Data(base64Encoded: sig64), let rawKey = Data(base64Encoded: trustedPublicKey) else { throw Failure("升级清单无效") }
        let key = try Curve25519.Signing.PublicKey(rawRepresentation: rawKey)
        try require(key.isValidSignature(signature, for: bytes), "升级清单签名无效")
        let payload = try JSONSerialization.jsonObject(with: bytes) as? [String: Any] ?? [:]
        try require(payload["version"] as? String == version && payload["appId"] as? String == appID && payload["arch"] as? String == "arm64" && payload["platform"] as? String == "darwin" && payload["protocol"] as? Int == 1, "升级清单与安装任务不一致")
        let zip = work.appendingPathComponent("update.zip")
        let size = try fm.attributesOfItem(atPath: zip.path)[.size] as? NSNumber
        try require(size?.intValue == payload["size"] as? Int && (try digest(zip)) == payload["sha256"] as? String, "升级包摘要或大小不匹配")
        try bundleCheck(app, previous); try bundleCheck(prepared, version)
        try require(canonical(prepared.path) == prepared.path && canonical(app.path) == app.path, "不能通过符号链接替换应用")
    }
    func open(_ recovery: Bool = false) throws -> NSRunningApplication {
        let config = NSWorkspace.OpenConfiguration(); config.createsNewApplicationInstance = true
        config.arguments = ["--yytv-update-job=\(jobURL.path)"]
        if recovery { config.arguments.append("--yytv-update-recovery") }
        if job["isolatedProfile"] as? Bool == true { config.environment = ["LIBRETV_DESKTOP_DATA_DIR": userData.path] }
        let semaphore = DispatchSemaphore(value: 0); var opened: NSRunningApplication?, failure: Error?
        DispatchQueue.main.async { NSWorkspace.shared.openApplication(at: self.app, configuration: config) { instance, error in opened = instance; failure = error; semaphore.signal() } }
        try require(semaphore.wait(timeout: .now() + 30) == .success, "启动新版超时")
        if let failure { throw failure }; guard let opened else { throw Failure("无法启动应用") }; return opened
    }
    func install() throws {
        try verify(); try writeJSON(["ready": true, "nonce": nonce], work.appendingPathComponent("helper-ready.json"))
        status("正在保存观看进度并退出 YYTV…")
        let deadline = Date().addingTimeInterval(90)
        while kill(parent, 0) == 0 {
            if fm.fileExists(atPath: work.appendingPathComponent("cancel").path) { throw Failure("更新已取消，旧版保持不变") }
            try require(Date() < deadline, "旧版未能退出，已取消安装")
            Thread.sleep(forTimeInterval: 0.2)
        }
        status("正在备份配置、关注和观看记录…")
        try fm.createDirectory(at: backup, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        var present = [String]()
        for name in profileItems {
            let source = userData.appendingPathComponent(name)
            if fm.fileExists(atPath: source.path) {
                try require((try fm.attributesOfItem(atPath: source.path)[.type] as? FileAttributeType) != .typeSymbolicLink, "资料目录不可为外部链接")
                try fm.copyItem(at: source, to: backup.appendingPathComponent(name)); present.append(name)
            }
        }
        try writeJSON(["items": present, "fromVersion": previous, "version": version], backup.appendingPathComponent("backup.json")); backupComplete = true
        status("正在安装 YYTV \(version)…")
        try bundleCheck(prepared, version); try swap(app, prepared); swapped = true
        status("正在启动新版并检查资料…"); launched = try open()
        let healthDeadline = Date().addingTimeInterval(120)
        while Date() < healthDeadline {
            if let health = try? json(work.appendingPathComponent("healthy.json")), health["nonce"] as? String == nonce && health["version"] as? String == version {
                let retained = app.deletingLastPathComponent().appendingPathComponent(".YYTV-previous-\(previous)-\(nonce.prefix(8)).app")
                try? fm.moveItem(at: prepared, to: retained)
                try writeJSON(["status": "updated", "version": version, "fromVersion": previous, "backup": backup.path, "previousApp": fm.fileExists(atPath: retained.path) ? retained.path : prepared.path, "appPath": app.path, "pid": launched!.processIdentifier, "at": Date().timeIntervalSince1970 * 1000], result)
                try? fm.removeItem(at: work.appendingPathComponent("update.zip"))
                try? fm.removeItem(at: work.appendingPathComponent("payload"))
                return
            }
            try require(launched?.isTerminated == false, "新版退出，正在恢复旧版")
            Thread.sleep(forTimeInterval: 0.25)
        }
        throw Failure("新版健康检查超时，正在恢复旧版")
    }
    func recover(_ reason: Error) {
        let message = String(describing: reason)
        if let instance = launched, !instance.isTerminated {
            instance.terminate(); let deadline = Date().addingTimeInterval(10)
            while !instance.isTerminated && Date() < deadline { Thread.sleep(forTimeInterval: 0.2) }
            if !instance.isTerminated { instance.forceTerminate(); Thread.sleep(forTimeInterval: 1) }
        }
        do {
            if swapped {
                try swap(app, prepared)
                if backupComplete {
                    let present = try json(backup.appendingPathComponent("backup.json"))["items"] as? [String] ?? []
                    for name in profileItems {
                        let destination = userData.appendingPathComponent(name)
                        if fm.fileExists(atPath: destination.path) { try fm.removeItem(at: destination) }
                        if present.contains(name) { try fm.copyItem(at: backup.appendingPathComponent(name), to: destination) }
                    }
                }
            }
            try writeJSON(["status": swapped ? "rolled-back" : "error", "version": version, "fromVersion": previous, "message": message, "backup": backup.path, "appPath": app.path, "at": Date().timeIntervalSince1970 * 1000], result)
            if kill(parent, 0) != 0 { _ = try open(true) }
            if swapped { try? fm.removeItem(at: prepared) }
            try? fm.removeItem(at: work.appendingPathComponent("update.zip"))
            try? fm.removeItem(at: work.appendingPathComponent("payload"))
        } catch {
            try? writeJSON(["status": "error", "version": version, "fromVersion": previous, "appPath": app.path, "message": "\(message)；恢复未完成：\(error)", "backup": backup.path, "at": Date().timeIntervalSince1970 * 1000], result)
        }
    }
}

let application = NSApplication.shared; application.setActivationPolicy(.accessory)
let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 440, height: 150), styleMask: [.titled], backing: .buffered, defer: false)
window.title = "YYTV 更新"; window.center()
let title = NSTextField(labelWithString: "正在更新 YYTV")
title.font = .boldSystemFont(ofSize: 20); title.frame = NSRect(x: 24, y: 94, width: 392, height: 28)
let label = NSTextField(wrappingLabelWithString: "正在校验更新包…")
label.frame = NSRect(x: 24, y: 28, width: 392, height: 54)
window.contentView?.addSubview(title); window.contentView?.addSubview(label); window.makeKeyAndOrderFront(nil)
DispatchQueue.global().async {
    do {
        try require(CommandLine.arguments.count == 2, "缺少安装任务")
        let installer = try Installer(CommandLine.arguments[1], label)
        do { try installer.install() } catch { installer.recover(error) }
    } catch { fputs("YYTV installer: \(error)\n", stderr) }
    DispatchQueue.main.async { application.terminate(nil) }
}
application.run()
