import Cocoa
import WebKit

private let loginURL = URL(string: "https://javdb.com/login")!
private let loginHost = "javdb.com"

private func isLoginCookie(_ name: String) -> Bool {
    name == "_jdb_session" || name.range(of: #"^_?remember(?:[_-][A-Za-z0-9_-]*)?$"#, options: [.regularExpression, .caseInsensitive]) != nil
}

private func isCookieValue(_ value: String) -> Bool {
    !value.isEmpty && value.utf8.count <= 4096 &&
        value.utf8.allSatisfy { $0 == 0x21 || (0x23...0x2b).contains($0) || (0x2d...0x3a).contains($0) ||
            (0x3c...0x5b).contains($0) || (0x5d...0x7e).contains($0) }
}

private struct SiteCookie: Codable {
    var name: String
    var value: String
    var path: String
    var secure: Bool
    var httpOnly: Bool
    var sameSite: String?
    var expirationDate: TimeInterval?
    var domain: String?
    var session: Bool?

    init(cookie: HTTPCookie) {
        name = cookie.name
        value = cookie.value
        path = cookie.path
        secure = cookie.isSecure
        httpOnly = cookie.isHTTPOnly
        sameSite = cookie.sameSitePolicy?.rawValue.lowercased()
        expirationDate = cookie.expiresDate?.timeIntervalSince1970
        domain = loginHost
        session = cookie.expiresDate == nil
    }

    func restored() -> HTTPCookie? {
        guard isLoginCookie(name), isCookieValue(value), path.hasPrefix("/"), path.utf8.count <= 2048,
              path.utf8.allSatisfy({ $0 >= 0x21 && $0 <= 0x7e && $0 != 0x3b }) else { return nil }
        var header = "\(name)=\(value); Path=\(path); Secure"
        if httpOnly { header += "; HttpOnly" }
        if let expirationDate {
            guard expirationDate.isFinite && expirationDate > Date().timeIntervalSince1970 else { return nil }
            let format = DateFormatter()
            format.locale = Locale(identifier: "en_US_POSIX")
            format.timeZone = TimeZone(secondsFromGMT: 0)
            format.dateFormat = "EEE, dd MMM yyyy HH:mm:ss 'GMT'"
            header += "; Expires=" + format.string(from: Date(timeIntervalSince1970: expirationDate))
        }
        switch sameSite {
        case "strict": header += "; SameSite=Strict"
        case "lax": header += "; SameSite=Lax"
        case "none", "no_restriction": header += "; SameSite=None"
        default: break
        }
        return HTTPCookie.cookies(withResponseHeaderFields: ["Set-Cookie": header], for: loginURL).first
    }
}

private struct LoginPrefill: Decodable, Sendable {
    var username: String
    var password: String
}

private struct HostMessage: Decodable, Sendable {
    var type: String
    var cookies: [SiteCookie]?
    var saved: Bool?
    var prefill: LoginPrefill?
}

private struct WindowMessage: Encodable {
    var type: String
    var cookies: [SiteCookie]? = nil
    var status: Int? = nil
}

@MainActor
private final class LoginWindow: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate {
    private var window: NSWindow?
    private var webView: WKWebView?
    private var saving = false
    private var prepared = false
    private var status: Int?
    private var didPrefill = false
    private var prefill: LoginPrefill?
    private let message = NSTextField(labelWithString: "正在打开 JavDB…")
    private lazy var save: NSButton = {
        let button = NSButton(title: "保存到会话", target: self, action: #selector(saveSession))
        button.controlSize = .large
        button.bezelStyle = .rounded
        button.font = .systemFont(ofSize: 15, weight: .semibold)
        button.translatesAutoresizingMaskIntoConstraints = false
        button.widthAnchor.constraint(greaterThanOrEqualToConstant: 280).isActive = true
        button.heightAnchor.constraint(equalToConstant: 40).isActive = true
        return button
    }()
    private lazy var cancel = NSButton(title: "取消", target: self, action: #selector(close))

    private static let networkRules = """
        [
          {"trigger":{"url-filter":"^https?://"},"action":{"type":"block"}},
          {"trigger":{"url-filter":"^wss?://"},"action":{"type":"block"}},
          {"trigger":{"url-filter":"^https://javdb[.]com/"},"action":{"type":"ignore-previous-rules"}},
          {"trigger":{"url-filter":"^https://c0[.]jdbstatic[.]com/"},"action":{"type":"ignore-previous-rules"}}
        ]
        """

    func applicationDidFinishLaunching(_ notification: Notification) {
        // Only the host's private pipe carries the initial cookies and verification result.
        DispatchQueue.global(qos: .utility).async { [weak self] in
            while let line = readLine() {
                guard line.utf8.count <= 128 * 1024,
                      let input = try? JSONDecoder().decode(HostMessage.self, from: Data(line.utf8)) else { break }
                DispatchQueue.main.async { self?.receive(input) }
            }
            DispatchQueue.main.async { self?.close() }
        }
    }

    private func receive(_ input: HostMessage) {
        if input.type == "open", !prepared, let cookies = input.cookies, cookies.count <= 64 {
            prepared = true
            prefill = input.prefill
            Task { await prepare(cookies) }
        } else if input.type == "save-result", saving {
            if input.saved == true {
                close()
            } else {
                saving = false
                save.isEnabled = true
                message.stringValue = "尚未确认 JavDB 登录。请完成网页登录后重试。"
            }
        }
    }

    private func prepare(_ cookies: [SiteCookie]) async {
        let settings = WKWebViewConfiguration()
        settings.websiteDataStore = .nonPersistent()
        do {
            let rules = try await WKContentRuleListStore.default().compileContentRuleList(
                forIdentifier: "YYTV-JavDB-Login-1", encodedContentRuleList: Self.networkRules)
            guard let rules else { throw CocoaError(.fileReadCorruptFile) }
            settings.userContentController.add(rules)
        } catch {
            send(WindowMessage(type: "failed"))
            close()
            return
        }
        for cookie in cookies.compactMap({ $0.restored() }) {
            await settings.websiteDataStore.httpCookieStore.setCookie(cookie)
        }
        let browser = WKWebView(frame: .zero, configuration: settings)
        browser.navigationDelegate = self
        webView = browser
        makeWindow(browser)
        browser.load(URLRequest(url: loginURL))
    }

    private func makeWindow(_ browser: WKWebView) {
        let panel = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 960, height: 750),
                             styleMask: [.titled, .closable, .resizable, .miniaturizable],
                             backing: .buffered, defer: false)
        panel.title = "YYTV · JavDB 登录"
        panel.minSize = NSSize(width: 580, height: 540)
        panel.delegate = self
        panel.isReleasedWhenClosed = false
        window = panel
        save.isEnabled = false
        cancel.keyEquivalent = "\u{1b}"
        message.lineBreakMode = .byTruncatingTail
        message.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)

        message.alignment = .center
        let footer = NSStackView(views: [message, save, cancel])
        footer.orientation = .vertical
        footer.alignment = .centerX
        footer.spacing = 8
        footer.setCustomSpacing(12, after: message)
        let separator = NSBox()
        separator.boxType = .separator
        let container = NSView()
        panel.contentView = container
        for view in [browser, separator, footer] {
            view.translatesAutoresizingMaskIntoConstraints = false
            container.addSubview(view)
        }
        NSLayoutConstraint.activate([
            browser.topAnchor.constraint(equalTo: container.topAnchor),
            browser.leadingAnchor.constraint(equalTo: container.leadingAnchor),
            browser.trailingAnchor.constraint(equalTo: container.trailingAnchor),
            browser.bottomAnchor.constraint(equalTo: separator.topAnchor),
            separator.leadingAnchor.constraint(equalTo: container.leadingAnchor),
            separator.trailingAnchor.constraint(equalTo: container.trailingAnchor),
            footer.topAnchor.constraint(equalTo: separator.bottomAnchor, constant: 10),
            footer.leadingAnchor.constraint(equalTo: container.leadingAnchor, constant: 14),
            footer.trailingAnchor.constraint(equalTo: container.trailingAnchor, constant: -14),
            footer.bottomAnchor.constraint(equalTo: container.bottomAnchor, constant: -10)
        ])
        panel.level = .floating
        panel.center()
        panel.makeKeyAndOrderFront(nil)
        NSApplication.shared.activate(ignoringOtherApps: true)
        send(WindowMessage(type: "opened"))
    }

    @objc private func saveSession() {
        guard !saving, let browser = webView else { return }
        saving = true
        save.isEnabled = false
        message.stringValue = "正在验证登录…"
        Task {
            let storage = browser.configuration.websiteDataStore.httpCookieStore
            let cookies = await storage.allCookies()
            let siteCookies = cookies.filter {
                ($0.domain.lowercased() == loginHost || $0.domain.lowercased() == "." + loginHost) &&
                    isLoginCookie($0.name) && isCookieValue($0.value)
            }.map(SiteCookie.init)
            if siteCookies.isEmpty || siteCookies.count > 64 {
                saving = false
                save.isEnabled = true
                message.stringValue = "请先在上方完成 JavDB 登录。"
                return
            }
            if !send(WindowMessage(type: "save", cookies: siteCookies)) {
                saving = false
                save.isEnabled = true
                message.stringValue = "会话资料过大，请重新登录后重试。"
            }
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
        let url = navigationAction.request.url
        let allowed = navigationAction.targetFrame != nil && !navigationAction.shouldPerformDownload &&
            url?.scheme == "https" && url?.host?.lowercased() == loginHost &&
            (url?.port == nil || url?.port == 443) && url?.user == nil && url?.password == nil
        decisionHandler(allowed ? .allow : .cancel)
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse,
                 decisionHandler: @escaping @MainActor (WKNavigationResponsePolicy) -> Void) {
        if navigationResponse.isForMainFrame {
            status = (navigationResponse.response as? HTTPURLResponse)?.statusCode
        }
        decisionHandler(navigationResponse.canShowMIMEType ? .allow : .cancel)
    }

    private func prefillLogin(_ browser: WKWebView) {
        guard !didPrefill, let url = browser.url, url.scheme == "https", url.host == loginHost,
              url.path == "/login", url.port == nil || url.port == 443 else { return }
        didPrefill = true
        // Fill only the official sign-in form. CAPTCHA and submission are handled by the user.
        browser.callAsyncJavaScript("""
            if (location.origin !== 'https://javdb.com' || location.pathname !== '/login') return false;
            const form = document.querySelector('form[action="/auth/signin"]');
            const user = form?.querySelector('input[name="email"]');
            const secret = form?.querySelector('input[name="password"][type="password"]');
            const remember = form?.querySelector('input[name="remember"][type="checkbox"]');
            if (!user || !secret || !remember) return false;
            if (!user.value) user.value = username;
            if (!secret.value) secret.value = password;
            remember.checked = true;
            return true;
            """, arguments: ["username": prefill?.username ?? "", "password": prefill?.password ?? ""],
            in: nil, in: .defaultClient) { [weak self] result in
                if case .success(let filled) = result, filled as? Bool == true { return }
                self?.didPrefill = false
            }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        send(WindowMessage(type: "page", status: status))
        guard !saving else { return }
        let ready = status.map { (200..<400).contains($0) } ?? false
        save.isEnabled = ready
        if ready { prefillLogin(webView) }
        message.stringValue = ready ? "完成网页登录后，点击「保存会话」。" : "JavDB 暂时无法打开，可取消后在系统浏览器登录。"
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        guard (error as NSError).code != NSURLErrorCancelled else { return }
        message.stringValue = "JavDB 连接失败，可取消后在系统浏览器登录。"
    }

    func windowWillClose(_ notification: Notification) {
        close()
    }

    @objc private func close() {
        NSApplication.shared.terminate(nil)
    }

    @discardableResult
    private func send(_ value: WindowMessage) -> Bool {
        guard let data = try? JSONEncoder().encode(value), data.count < 128 * 1024 else { return false }
        do {
            try FileHandle.standardOutput.write(contentsOf: data + Data([0x0a]))
            return true
        } catch {
            close()
            return false
        }
    }
}

@main
struct JavDbLogin {
    @MainActor static func main() {
        let application = NSApplication.shared
        let delegate = LoginWindow()
        application.setActivationPolicy(.accessory)
        application.delegate = delegate
        application.run()
    }
}
