// FR-1071, part 1: the window of the long-answers proof (apps/desktop/scripts/long-answers-proof.mjs
// compiles and runs it on GitHub's Mac machines; nothing of it is shipped). System frameworks only.
//
// It opens a real WKWebView in a visible window and serves the page in the folder AO_PROOF_PAGE
// (index.html and proof.js) at the app's own origin, the scheme tauri on the host localhost, with the
// content-security policy in AO_PROOF_CSP. Every message of the page goes to standard output as one
// line `late-answers-page: <JSON>`; after the message that says done it quits. It prints the version
// of the WebKit framework first, and gives up by itself after 330 seconds (the longest case answers at 280). It makes no request.
import Cocoa
import WebKit

func say(_ line: String) {
    print(line.replacingOccurrences(of: "\n", with: " "))
    fflush(stdout)
}

final class Proof: NSObject, NSApplicationDelegate, WKURLSchemeHandler, WKScriptMessageHandler, WKNavigationDelegate {
    private let page: URL
    private let csp: String
    private var window: NSWindow?
    private var webView: WKWebView?
    private var awake: NSObjectProtocol?

    init(page: URL, csp: String) {
        self.page = page
        self.csp = csp
        super.init()
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        let version = Bundle(for: WKWebView.self).infoDictionary?["CFBundleVersion"] as? String
        say("late-answers-webkit: \(version ?? "unknown")")
        // A hidden or napping page is slowed down: keep the process awake and the window in front.
        awake = ProcessInfo.processInfo.beginActivity(options: [.userInitiated], reason: "measuring long answers")
        let configuration = WKWebViewConfiguration()
        configuration.setURLSchemeHandler(self, forURLScheme: "tauri")
        configuration.userContentController.add(self, name: "proof")
        let frame = NSRect(x: 0, y: 0, width: 640, height: 400)
        let view = WKWebView(frame: frame, configuration: configuration)
        view.navigationDelegate = self
        let made = NSWindow(contentRect: frame, styleMask: [.titled], backing: .buffered, defer: false)
        made.contentView = view
        made.center()
        made.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        window = made
        webView = view
        DispatchQueue.main.asyncAfter(deadline: .now() + 330) {
            say("late-answers-window: gave up after 330 s")
            exit(3)
        }
        guard let start = URL(string: "tauri://localhost/") else { exit(2) }
        view.load(URLRequest(url: start))
    }

    // The page and its script, from the folder; nothing else is served.
    func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
        let files = ["/": ("index.html", "text/html; charset=utf-8"), "/proof.js": ("proof.js", "text/javascript; charset=utf-8")]
        guard let url = urlSchemeTask.request.url,
              let file = files[url.path.isEmpty ? "/" : url.path],
              let data = try? Data(contentsOf: page.appendingPathComponent(file.0)),
              let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: [
                  "Content-Type": file.1,
                  "Content-Length": String(data.count),
                  "Content-Security-Policy": csp,
              ])
        else {
            say("late-answers-window: not served: \(urlSchemeTask.request.url?.absoluteString ?? "no address")")
            urlSchemeTask.didFailWithError(NSError(domain: NSURLErrorDomain, code: NSURLErrorFileDoesNotExist))
            return
        }
        urlSchemeTask.didReceive(response)
        urlSchemeTask.didReceive(data)
        urlSchemeTask.didFinish()
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {}

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let text = message.body as? String else { return }
        say("late-answers-page: \(text)")
        if let data = text.data(using: .utf8),
           let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
           (object["done"] as? Bool) == true {
            exit(0)
        }
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        say("late-answers-window: the page did not load: \(error.localizedDescription)")
        exit(4)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        say("late-answers-window: the page did not load: \(error.localizedDescription)")
        exit(4)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        say("late-answers-window: the page's process ended")
        exit(5)
    }
}

// The folder and the policy come by the environment: AppKit reads a program's arguments itself.
let environment = ProcessInfo.processInfo.environment
guard let folder = environment["AO_PROOF_PAGE"], let policy = environment["AO_PROOF_CSP"] else {
    say("late-answers-window: AO_PROOF_PAGE and AO_PROOF_CSP are not set")
    exit(2)
}
let application = NSApplication.shared
let proof = Proof(page: URL(fileURLWithPath: folder, isDirectory: true), csp: policy)
application.delegate = proof
application.setActivationPolicy(.regular)
application.run()
