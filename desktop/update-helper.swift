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
    var previousBundle: URL?
    var launched: NSRunningApplication?
    var snapshotDirectory: URL?
    var snapshotHash: String?
    var archiveHash: String?
    let label: NSTextField
    init(_ file: String, _ label: NSTextField) throws {
        jobURL = URL(fileURLWithPath: canonical(file)); work = jobURL.deletingLastPathComponent(); job = try json(jobURL)
        guard let dataPath = job["userData"] as? String, let appPath = job["appPath"] as? String, let n = job["nonce"] as? String, let v = job["version"] as? String, let old = job["fromVersion"] as? String, let pid = job["parentPid"] as? Int else { throw Failure("安装任务无效") }
        nonce = n; version = v; previous = old; parent = pid_t(pid); userData = URL(fileURLWithPath: canonical(dataPath)); app = URL(fileURLWithPath: canonical(appPath))
        try require(n.range(of: "^[a-f0-9]{48}$", options: .regularExpression) != nil && work.lastPathComponent == n && work.deletingLastPathComponent().path == userData.appendingPathComponent("Updates/jobs").path, "安装任务路径无效")
        try require(app.pathExtension == "app" && !app.path.contains("/AppTranslocation/") && !app.path.hasPrefix("/Volumes/") && fm.isWritableFile(atPath: app.deletingLastPathComponent().path), "请先把 YYTV 移到可写的 Applications 目录")
        prepared = app.deletingLastPathComponent().appendingPathComponent(".YYTV-update-\(n).app")
        backup = userData.appendingPathComponent("Backups/before-update-\(old)-to-\(v)-\(n.prefix(8)).zip")
        result = userData.appendingPathComponent("Updates/result.json"); self.label = label
    }
    func status(_ text: String) { DispatchQueue.main.async { self.label.stringValue = text } }
    private func profileRevision(_ bundle: URL) throws -> String? {
        let info = try jsonPlist(bundle.appendingPathComponent("Contents/Info.plist"))
        guard let value = info["YYTVProfileRevision"] as? String, value.range(of: "^[1-9][0-9]{0,8}$", options: .regularExpression) != nil else { return nil }
        return value
    }
    private func saveSnapshotIfNeeded() throws {
        let current = try profileRevision(app), target = try profileRevision(prepared)
        var receipt: [String: Any] = ["kind": "none", "fromVersion": previous, "version": version]
        if current == nil || current != target {
            status("正在压缩回滚资料…")
            let temporary = fm.temporaryDirectory.appendingPathComponent("yytv-snapshot-\(UUID().uuidString)")
            try fm.createDirectory(at: temporary, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
            snapshotDirectory = temporary
            let source = temporary.appendingPathComponent("profile"), zip = temporary.appendingPathComponent("snapshot.zip")
            let present = try UpdateProfileSnapshot.create(from: userData, at: source)
            try writeJSON(["items": present, "fromVersion": previous, "version": version], source.appendingPathComponent("backup.json"))
            _ = try command("/usr/bin/ditto", ["-c", "-k", "--norsrc", "--keepParent", source.path, zip.path])
            try fm.setAttributes([.posixPermissions: 0o600], ofItemAtPath: zip.path)
            _ = try command("/usr/bin/unzip", ["-tqq", zip.path])
            let hash = try digest(zip)
            try fm.removeItem(at: source)
            let backups = backup.deletingLastPathComponent()
            try fm.createDirectory(at: backups, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
            try require(canonical(backups.path) == backups.path, "回滚备份目录必须位于当前资料目录")
            let pendingZip = backups.appendingPathComponent(".snapshot-\(nonce).part")
            defer { try? fm.removeItem(at: pendingZip) }
            try fm.copyItem(at: zip, to: pendingZip)
            try require(try digest(pendingZip) == hash, "回滚压缩包校验失败")
            try fm.moveItem(at: pendingZip, to: backup)
            snapshotHash = hash
            receipt["kind"] = "zip"
            receipt["sha256"] = hash
        }
        try writeJSON(receipt, work.appendingPathComponent("snapshot.json"))
    }
    private func restoreSnapshot() throws {
        guard let temporary = snapshotDirectory, let hash = snapshotHash else { return }
        let zip = temporary.appendingPathComponent("snapshot.zip")
        try require(try digest(zip) == hash, "本机回滚压缩包校验失败")
        _ = try command("/usr/bin/ditto", ["-x", "-k", "--norsrc", zip.path, temporary.path])
        let extracted = temporary.appendingPathComponent("profile")
        let snapshot = try json(extracted.appendingPathComponent("backup.json"))
        guard snapshot["fromVersion"] as? String == previous, snapshot["version"] as? String == version,
              let present = snapshot["items"] as? [String] else { throw Failure("回滚快照的清单无效") }
        try UpdateProfileSnapshot.restore(from: extracted, to: userData, present: present, work: work.appendingPathComponent("restore"))
    }
    private func clearLocalSnapshot() {
        if let snapshotDirectory { try? fm.removeItem(at: snapshotDirectory) }
    }
    func verify() throws {
        let envelope = try json(work.appendingPathComponent("manifest.json"))
        guard envelope["schemaVersion"] as? Int == 1, envelope["keyId"] as? String == trustedKeyID, let payload64 = envelope["payload"] as? String, let bytes = Data(base64Encoded: payload64), let sig64 = envelope["signature"] as? String, let signature = Data(base64Encoded: sig64), let rawKey = Data(base64Encoded: trustedPublicKey) else { throw Failure("升级清单无效") }
        let key = try Curve25519.Signing.PublicKey(rawRepresentation: rawKey)
        try require(key.isValidSignature(signature, for: bytes), "升级清单签名无效")
        let payload = try JSONSerialization.jsonObject(with: bytes) as? [String: Any] ?? [:]
        try require(payload["version"] as? String == version && payload["appId"] as? String == appID && payload["arch"] as? String == "arm64" && payload["platform"] as? String == "darwin" && payload["protocol"] as? Int == 1, "升级清单与安装任务不一致")
        let zip: URL
        if let archive = job["archive"] as? String {
            guard let hash = payload["sha256"] as? String, hash.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil else { throw Failure("升级包摘要无效") }
            zip = URL(fileURLWithPath: archive)
            try require(archive.hasPrefix("/") && canonical(archive) == archive &&
                zip.lastPathComponent == "update-\(version)-\(hash).zip" &&
                (try fm.attributesOfItem(atPath: archive)[.type] as? FileAttributeType) == .typeRegular, "升级包缓存路径无效")
            archiveHash = hash
        } else {
            zip = work.appendingPathComponent("update.zip")
        }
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
        try saveSnapshotIfNeeded()
        status("正在安装 YYTV \(version)…")
        try bundleCheck(prepared, version); try swap(app, prepared); previousBundle = prepared
        status("正在启动新版并检查资料…")
        let instance = try open()
        launched = instance
        let healthDeadline = Date().addingTimeInterval(120)
        while Date() < healthDeadline {
            if let health = try? json(work.appendingPathComponent("healthy.json")), health["nonce"] as? String == nonce && health["version"] as? String == version {
                let retained = app.deletingLastPathComponent().appendingPathComponent(".YYTV-previous-\(previous)-\(nonce.prefix(8)).app")
                let oldApp: URL
                do { try fm.moveItem(at: prepared, to: retained); oldApp = retained }
                catch { oldApp = prepared }
                previousBundle = oldApp
                var details: [String: Any] = ["status": "updated", "version": version, "fromVersion": previous, "previousApp": oldApp.path, "appPath": app.path, "pid": instance.processIdentifier, "at": Date().timeIntervalSince1970 * 1000]
                if let archiveHash { details["archiveSHA256"] = archiveHash }
                if let snapshotHash { details["backup"] = backup.path; details["backupSHA256"] = snapshotHash }
                try writeJSON(details, result)
                clearLocalSnapshot()
                try? fm.removeItem(at: work.appendingPathComponent("update.zip"))
                try? fm.removeItem(at: work.appendingPathComponent("payload"))
                return
            }
            try require(!instance.isTerminated, "新版退出，正在恢复旧版")
            Thread.sleep(forTimeInterval: 0.25)
        }
        throw Failure("新版健康检查超时，正在恢复旧版")
    }
    func recover(_ reason: Error) {
        let message = (reason as? LocalizedError)?.errorDescription ?? String(describing: reason)
        if let instance = launched, !instance.isTerminated {
            instance.terminate(); let deadline = Date().addingTimeInterval(10)
            while !instance.isTerminated && Date() < deadline { Thread.sleep(forTimeInterval: 0.2) }
            if !instance.isTerminated { instance.forceTerminate(); Thread.sleep(forTimeInterval: 1) }
        }
        do {
            try require(launched?.isTerminated != false, "新版进程仍在运行，已保留资料和备份")
            if let previousBundle {
                try swap(app, previousBundle)
                try restoreSnapshot()
            }
            var details: [String: Any] = ["status": previousBundle == nil ? "error" : "rolled-back", "version": version, "fromVersion": previous, "message": message, "appPath": app.path, "at": Date().timeIntervalSince1970 * 1000]
            if let snapshotHash { details["backup"] = backup.path; details["backupSHA256"] = snapshotHash }
            if previousBundle == nil && reason is UpdateProfileSnapshot.CloudFileUnavailable {
                details["errorCode"] = "icloud-profile-unavailable"
            }
            try writeJSON(details, result)
            if kill(parent, 0) != 0 { _ = try open(true) }
            try? fm.removeItem(at: previousBundle ?? prepared)
            try? fm.removeItem(at: work.appendingPathComponent("update.zip"))
            try? fm.removeItem(at: work.appendingPathComponent("payload"))
            clearLocalSnapshot()
        } catch {
            var details: [String: Any] = ["status": "error", "version": version, "fromVersion": previous, "appPath": app.path, "message": "\(message)；恢复未完成：\(error)", "at": Date().timeIntervalSince1970 * 1000]
            if snapshotHash != nil { details["backup"] = backup.path; details["localSnapshot"] = snapshotDirectory?.appendingPathComponent("snapshot.zip").path }
            try? writeJSON(details, result)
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
