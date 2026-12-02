import AppKit
import SwiftUI
import UniformTypeIdentifiers

enum WorkspaceMode: String, CaseIterable, Identifiable {
    case review = "Review memories"
    case browse = "Browse sources"
    case scheduleImport = "Import an export"
    var id: Self { self }
}

@MainActor final class Launcher: ObservableObject {
    @Published var file: URL?
    @Published var creating = false
    @Published var mode = WorkspaceMode.review
    @Published var passphrase = ""
    @Published var repeatPassphrase = ""
    @Published var account = "personal"
    @Published var active = false
    @Published var hasBrowser = false
    @Published var status = ""
    @Published var failed = false

    private var task: Process?
    private var remainingOutput = Data()
    private var sessionOrigin: URL?
    private var stopRequested = false

    func selectFile(new: Bool) {
        let panel: NSSavePanel
        if new {
            let save = NSSavePanel()
            save.nameFieldStringValue = "Personal.smvault"
            save.canCreateDirectories = true
            panel = save
        } else {
            let open = NSOpenPanel()
            open.canChooseDirectories = false
            open.allowsMultipleSelection = false
            panel = open
        }
        panel.allowedContentTypes = [UTType(filenameExtension: "smvault") ?? .data]
        panel.title = new ? "Choose a new vault location" : "Choose an encrypted vault"
        guard panel.runModal() == .OK, let selected = panel.url else { return }
        if new && FileManager.default.fileExists(atPath: selected.path) {
            fail("Choose a new filename to create a vault.")
            return
        }
        file = selected
        creating = new
        mode = new ? .scheduleImport : .review
        status = ""
        failed = false
        passphrase = ""
        repeatPassphrase = ""
    }

    func start(demo: Bool = false) {
        guard task == nil else { return }
        if demo {
            launch(arguments: ["demo", "--no-open"], secret: nil)
            return
        }
        guard let file, !passphrase.isEmpty else { return }
        guard !creating || passphrase == repeatPassphrase else {
            fail("Enter the same passphrase in both fields.")
            return
        }
        guard !passphrase.contains("\n") && !passphrase.contains("\r") else {
            fail("Enter a passphrase on a single line.")
            return
        }
        let secret = passphrase
        passphrase = ""
        repeatPassphrase = ""
        let args = ["--vault", file.path, "--passphrase-stdin"]
        let operation: [String]
        switch mode {
        case .review: operation = ["browse", "--review", "--no-open"]
        case .browse: operation = ["browse", "--no-open"]
        case .scheduleImport:
            let label = account.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !label.isEmpty && label.count <= 100 else { fail("Choose an account label of 1–100 characters."); return }
            operation = ["import-ui", "--account", label, "--no-open"]
        }
        if creating {
            launch(arguments: args + ["init"], secret: secret) { [weak self] in
                self?.creating = false
                self?.launch(arguments: args + operation, secret: secret)
            }
        } else {
            launch(arguments: args + operation, secret: secret)
        }
    }

    private func fail(_ message: String) {
        active = false
        failed = true
        status = message
    }

    private func launch(arguments: [String], secret: String?, next: (() -> Void)? = nil) {
        guard let executable = Bundle.main.url(forResource: "sharedmind-engine", withExtension: nil, subdirectory: "engine") else {
            fail("The local engine is missing. Rebuild the SharedMind Vault app.")
            return
        }
        let process = Process()
        process.executableURL = executable
        process.arguments = arguments
        process.environment = [
            "HOME": NSHomeDirectory(),
            "PATH": "/usr/bin:/bin:/usr/sbin:/sbin",
            "TMPDIR": NSTemporaryDirectory(),
            "LANG": "en_US.UTF-8",
            "SHAREDMIND_DESKTOP_PARENT": String(ProcessInfo.processInfo.processIdentifier)
        ]
        let input = Pipe(), output = Pipe()
        process.standardInput = input
        process.standardOutput = output
        process.standardError = FileHandle.nullDevice
        active = true
        failed = false
        status = next == nil ? "Opening your local workspace…" : "Creating the encrypted vault…"
        sessionOrigin = nil
        hasBrowser = false
        stopRequested = false
        remainingOutput.removeAll()
        task = process
        output.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let bytes = handle.availableData
            if bytes.isEmpty { handle.readabilityHandler = nil; return }
            Task { @MainActor [weak self] in self?.accept(bytes, from: process) }
        }
        process.terminationHandler = { [weak self] ended in
            Task { @MainActor [weak self] in
                guard let self, self.task === ended else { return }
                output.fileHandleForReading.readabilityHandler = nil
                ended.terminationHandler = nil
                self.task = nil
                self.active = false
                self.hasBrowser = false
                self.sessionOrigin = nil
                self.remainingOutput.removeAll()
                if self.stopRequested { self.status = "Local session closed."; return }
                if ended.terminationStatus == 0 {
                    if let next { next() } else { self.status = "Local session closed." }
                } else {
                    self.fail("Couldn’t open this vault. Check the passphrase and file location, then try again.")
                }
            }
        }
        do {
            try process.run()
            if let secret { try input.fileHandleForWriting.write(contentsOf: Data((secret + "\n").utf8)) }
            try input.fileHandleForWriting.close()
        } catch {
            if process.isRunning { process.interrupt() }
            output.fileHandleForReading.readabilityHandler = nil
            task = nil
            fail("The local engine could not start.")
        }
    }

    private func accept(_ bytes: Data, from process: Process) {
        guard task === process, sessionOrigin == nil, !stopRequested else { return }
        remainingOutput.append(bytes)
        if remainingOutput.count > 16384 { remainingOutput.removeAll(); return }
        while let end = remainingOutput.firstIndex(of: 10) {
            let line = String(decoding: remainingOutput[..<end], as: UTF8.self)
            remainingOutput.removeSubrange(...end)
            guard let url = URL(string: line), url.scheme == "http", url.host == "127.0.0.1",
                  let port = url.port, port > 0, url.path == "/", url.user == nil, url.password == nil,
                  url.query == nil, let token = url.fragment, token.count >= 32 else { continue }
            sessionOrigin = URL(string: "http://127.0.0.1:\(port)/")
            if NSWorkspace.shared.open(url) {
                hasBrowser = true
                status = "Workspace open in your browser. Keep this window open while you work."
            } else {
                stop()
                fail("Couldn’t open the default browser.")
            }
            remainingOutput.removeAll()
            return
        }
    }

    func reopen() {
        if let sessionOrigin { NSWorkspace.shared.open(sessionOrigin) }
    }

    func stop() {
        stopRequested = true
        hasBrowser = false
        if let task, task.isRunning { task.interrupt() }
        sessionOrigin = nil
        passphrase = ""
        repeatPassphrase = ""
    }
}

struct VaultWindow: View {
    @ObservedObject var app: Launcher
    var body: some View {
        VStack(alignment: .leading, spacing: 18) {
            HStack(spacing: 14) {
                Image(nsImage: NSApplication.shared.applicationIconImage).resizable().frame(width: 54, height: 54)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 3) {
                    Text("SharedMind Vault").font(.largeTitle.weight(.semibold))
                    Text("Your encrypted conversation archive").foregroundStyle(.secondary)
                }
            }
            Divider()
            if app.active {
                Text(app.status).accessibilityLabel(app.status)
                HStack {
                    Button("Return to browser") { app.reopen() }.disabled(!app.hasBrowser)
                    Button("End local session") { app.stop() }
                }
            } else {
                HStack {
                    Button("Open vault…") { app.selectFile(new: false) }
                    Button("Create vault…") { app.selectFile(new: true) }
                    Spacer()
                    Button("Try the demo") { app.start(demo: true) }
                }
                if let file = app.file {
                    Label(file.lastPathComponent, systemImage: "lock.doc").font(.headline)
                    Picker("Workspace", selection: $app.mode) {
                        ForEach(WorkspaceMode.allCases) { Text($0.rawValue).tag($0) }
                    }
                    if app.mode == .scheduleImport { TextField("Source account label", text: $app.account).textFieldStyle(.roundedBorder) }
                    SecureField(app.creating ? "Choose a new vault passphrase" : "Vault passphrase", text: $app.passphrase).textFieldStyle(.roundedBorder)
                    if app.creating {
                        SecureField("Repeat passphrase", text: $app.repeatPassphrase).textFieldStyle(.roundedBorder)
                        Text("Keep this passphrase with your backup. It is required to unlock the file.").font(.callout).foregroundStyle(.secondary)
                    }
                    Button(app.creating ? "Create and open" : "Open workspace") { app.start() }
                        .keyboardShortcut(.defaultAction).disabled(app.passphrase.isEmpty)
                } else {
                    Text("Open a vault you already own, create one for your exports, or explore two fictional chats. The workspace opens in your browser on this Mac.")
                        .foregroundStyle(.secondary)
                }
                if !app.status.isEmpty {
                    Text(app.status).font(.callout).foregroundStyle(app.failed ? Color.red : Color.secondary)
                }
            }
        }
        .frame(width: 470, alignment: .leading).padding(28)
        .onDisappear { app.stop() }
    }
}

final class ApplicationDelegate: NSObject, NSApplicationDelegate {
    static weak var launcher: Launcher?
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
    func applicationWillTerminate(_ notification: Notification) { Self.launcher?.stop() }
}

@main struct VaultApplication: App {
    @NSApplicationDelegateAdaptor(ApplicationDelegate.self) var delegate
    @StateObject private var launcher = Launcher()
    var body: some Scene {
        Window("SharedMind Vault", id: "vault") {
            VaultWindow(app: launcher)
                .onAppear { ApplicationDelegate.launcher = launcher }
                .onOpenURL { url in
                    if ["sharedmind-vault://demo", "sharedmind-vault://demo/"].contains(url.absoluteString) {
                        launcher.start(demo: true)
                    }
                }
        }.windowResizability(.contentSize)
    }
}
