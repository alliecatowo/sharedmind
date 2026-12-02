import AppKit
import SwiftUI
import UniformTypeIdentifiers

enum WorkspaceMode: String, CaseIterable, Identifiable {
    case review = "Review memories"
    case browse = "Browse sources"
    case scheduleImport = "Import an export"
    case verify = "Verify a vault"
    case backup = "Back up a vault"
    var id: Self { self }
    var isRecovery: Bool { self == .verify || self == .backup }
}

private struct BackupPublication: Sendable {
    let destination: URL
    let workspace: URL
    var stagedVault: URL { workspace.appendingPathComponent("verified.smvault") }

    init(destination: URL) throws {
        self.destination = destination
        self.workspace = destination.deletingLastPathComponent()
            .appendingPathComponent(".sharedmind-backup-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(
            at: workspace, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700]
        )
    }

    func publish() throws { try FileManager.default.linkItem(at: stagedVault, to: destination) }
    func discard() { try? FileManager.default.removeItem(at: workspace) }
}

private enum RecoveryOperation: Sendable {
    case verify
    case backup(BackupPublication)

    var publication: BackupPublication? {
        if case let .backup(publication) = self { return publication }
        return nil
    }
    var inProgress: String {
        switch self {
        case .verify: return "Verifying the vault…"
        case .backup: return "Creating and verifying an encrypted backup…"
        }
    }
}

private struct VerificationReport: Decodable {
    let ok: Bool
    let counts: [String: Int]
    let issues: [String: Int]

    var summary: String {
        let originals = counts["original_files", default: 0], turns = counts["nodes", default: 0]
        return "\(originals) original \(originals == 1 ? "file" : "files") and \(turns) indexed \(turns == 1 ? "turn" : "turns")."
    }
}

private struct BackupReceipt: Decodable {
    let created: Bool
    let verification: VerificationReport
}

@MainActor final class Launcher: ObservableObject {
    @Published var file: URL?
    @Published var creating = false
    @Published var mode = WorkspaceMode.review
    @Published var passphrase = ""
    @Published var repeatPassphrase = ""
    @Published private(set) var backupDestination: URL?
    @Published var verifyDeep = true
    @Published var useNewBackupPassphrase = false {
        didSet { if !useNewBackupPassphrase { clearBackupPassphrase() } }
    }
    @Published var backupPassphrase = ""
    @Published var repeatBackupPassphrase = ""
    @Published var account = "personal"
    @Published var active = false
    @Published private(set) var recovering = false
    @Published var hasBrowser = false
    @Published var status = ""
    @Published var failed = false

    private var task: Process?
    private var remainingOutput = Data()
    private var sessionOrigin: URL?
    private var stopRequested = false
    private var pendingBackup: BackupPublication?

    var canStart: Bool {
        guard !passphrase.isEmpty else { return false }
        if mode == .backup {
            return backupDestination != nil && (!useNewBackupPassphrase
                || (!backupPassphrase.isEmpty && !repeatBackupPassphrase.isEmpty))
        }
        return true
    }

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
        backupDestination = nil
        useNewBackupPassphrase = false
    }

    func selectBackupDestination() {
        guard let file else { return }
        let panel = NSSavePanel()
        panel.title = "Choose a location for the encrypted backup"
        panel.nameFieldStringValue = file.deletingPathExtension().lastPathComponent + "-backup.smvault"
        panel.allowedContentTypes = [UTType(filenameExtension: "smvault") ?? .data]
        panel.canCreateDirectories = true
        guard panel.runModal() == .OK, let selected = panel.url else { return }
        if FileManager.default.fileExists(atPath: selected.path) {
            backupDestination = nil
            fail("Choose a new filename for the encrypted backup.")
            return
        }
        backupDestination = selected
        status = ""
        failed = false
    }

    func start(demo: Bool = false) {
        guard task == nil else { return }
        if demo {
            launch(arguments: ["demo", "--no-open"], secret: nil)
            return
        }
        guard let file, canStart else { return }
        guard !creating || passphrase == repeatPassphrase else {
            fail("Enter the same passphrase in both fields.")
            return
        }
        guard !passphrase.contains("\n") && !passphrase.contains("\r") else {
            fail("Enter a passphrase on a single line.")
            return
        }
        let args = ["--vault", file.path, "--passphrase-stdin"]
        if mode == .backup {
            startBackup(arguments: args, sourcePassphrase: passphrase)
            return
        }
        let secret = passphrase
        passphrase = ""
        repeatPassphrase = ""
        if mode == .verify {
            launch(arguments: args + ["verify"] + (verifyDeep ? ["--deep"] : []),
                   secret: secret, recovery: .verify)
            return
        }
        let operation: [String]
        switch mode {
        case .review: operation = ["browse", "--review", "--no-open"]
        case .browse: operation = ["browse", "--no-open"]
        case .scheduleImport:
            let label = account.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !label.isEmpty && label.count <= 100 else { fail("Choose an account label of 1–100 characters."); return }
            operation = ["import-ui", "--account", label, "--no-open"]
        case .verify, .backup: return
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

    private func clearBackupPassphrase() {
        backupPassphrase = ""
        repeatBackupPassphrase = ""
    }

    private func startBackup(arguments: [String], sourcePassphrase: String) {
        guard let backupDestination else { return }
        var credentials = sourcePassphrase
        var options: [String] = []
        if useNewBackupPassphrase {
            guard !backupPassphrase.isEmpty, backupPassphrase == repeatBackupPassphrase else {
                fail("Enter the same new backup passphrase in both fields.")
                return
            }
            guard !backupPassphrase.contains("\n"), !backupPassphrase.contains("\r") else {
                fail("Enter the new backup passphrase on a single line.")
                return
            }
            options.append("--new-passphrase-stdin")
            credentials += "\n" + backupPassphrase + "\n" + repeatBackupPassphrase
        }
        clearBackupPassphrase()
        passphrase = ""
        do {
            // Only the launcher publishes the final name after the engine exits. Cancel can discard
            // a completed staged backup until that decision runs on the main actor.
            let publication = try BackupPublication(destination: backupDestination)
            launch(arguments: arguments + ["backup", publication.stagedVault.path] + options,
                   secret: credentials, recovery: .backup(publication))
        } catch {
            fail("Couldn’t create a private backup in that folder. Choose a writable destination.")
        }
    }

    private func fail(_ message: String) {
        active = false
        failed = true
        status = message
    }

    private func launch(arguments: [String], secret: String?, recovery: RecoveryOperation? = nil,
                        next: (() -> Void)? = nil) {
        guard let executable = Bundle.main.url(forResource: "sharedmind-engine", withExtension: nil, subdirectory: "engine") else {
            recovery?.publication?.discard()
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
        recovering = recovery != nil
        failed = false
        status = recovery?.inProgress ?? (next == nil ? "Opening your local workspace…" : "Creating the encrypted vault…")
        sessionOrigin = nil
        hasBrowser = false
        stopRequested = false
        remainingOutput.removeAll()
        task = process
        pendingBackup = recovery?.publication
        if recovery == nil {
            output.fileHandleForReading.readabilityHandler = { [weak self] handle in
                let bytes = handle.availableData
                if bytes.isEmpty { handle.readabilityHandler = nil; return }
                Task { @MainActor [weak self] in self?.accept(bytes, from: process) }
            }
        }
        process.terminationHandler = { [weak self] ended in
            // Recovery produces one small, fixed-field JSON receipt. Browser sessions stream URLs.
            let receipt = recovery == nil ? nil : try? output.fileHandleForReading.readToEnd()
            Task { @MainActor [weak self] in
                defer { recovery?.publication?.discard() }
                guard let self, self.task === ended else { return }
                output.fileHandleForReading.readabilityHandler = nil
                ended.terminationHandler = nil
                self.task = nil
                self.pendingBackup = nil
                self.active = false
                self.recovering = false
                self.hasBrowser = false
                self.sessionOrigin = nil
                self.remainingOutput.removeAll()
                if self.stopRequested {
                    self.status = recovery == nil ? "Local session closed." : "Operation canceled."
                    return
                }
                if let recovery {
                    self.finishRecovery(recovery, exitStatus: ended.terminationStatus, receipt: receipt ?? Data())
                    return
                }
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
            pendingBackup = nil
            recovering = false
            recovery?.publication?.discard()
            fail("The local engine could not start.")
        }
    }

    private func finishRecovery(_ recovery: RecoveryOperation, exitStatus: Int32, receipt: Data) {
        let decoder = JSONDecoder()
        switch recovery {
        case .verify:
            guard let report = try? decoder.decode(VerificationReport.self, from: receipt) else {
                fail("Couldn’t verify this vault. Check the passphrase and file location, then try again.")
                return
            }
            if report.ok && exitStatus == 0 {
                status = "Verification passed. \(report.summary)"
            } else {
                let issues = max(1, report.issues.values.reduce(0, +))
                fail("Verification found \(issues) \(issues == 1 ? "issue" : "issues"). Keep this vault and use vault verify --deep in the terminal for details, or open an earlier backup.")
            }
        case let .backup(publication):
            guard exitStatus == 0, let saved = try? decoder.decode(BackupReceipt.self, from: receipt),
                  saved.created, saved.verification.ok else {
                fail("Couldn’t complete the encrypted backup. Check the passphrase, available space, and destination. Use Verify a vault to check the source.")
                return
            }
            do {
                try publication.publish()
                backupDestination = nil
                status = "Verified backup saved. \(saved.verification.summary) Keep the backup passphrase."
            } catch {
                fail("Couldn’t save the backup at that destination. Choose a new filename and a compatible filesystem.")
            }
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
        pendingBackup?.discard()
        pendingBackup = nil
        sessionOrigin = nil
        passphrase = ""
        repeatPassphrase = ""
        clearBackupPassphrase()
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
                if app.recovering {
                    Button("Cancel") { app.stop() }
                } else {
                    HStack {
                        Button("Return to browser") { app.reopen() }.disabled(!app.hasBrowser)
                        Button("End local session") { app.stop() }
                    }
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
                        ForEach(WorkspaceMode.allCases.filter { !app.creating || !$0.isRecovery }) {
                            Text($0.rawValue).tag($0)
                        }
                    }
                    if app.mode == .scheduleImport { TextField("Source account label", text: $app.account).textFieldStyle(.roundedBorder) }
                    if app.mode == .verify {
                        Toggle("Check original bytes and evidence", isOn: $app.verifyDeep)
                    }
                    SecureField(app.creating ? "Choose a new vault passphrase" : "Vault passphrase", text: $app.passphrase).textFieldStyle(.roundedBorder)
                    if app.creating {
                        SecureField("Repeat passphrase", text: $app.repeatPassphrase).textFieldStyle(.roundedBorder)
                        Text("Keep this passphrase with your backup. It is required to unlock the file.").font(.callout).foregroundStyle(.secondary)
                    }
                    if app.mode == .backup {
                        HStack {
                            Button("Choose backup location…") { app.selectBackupDestination() }
                            if let destination = app.backupDestination {
                                Text(destination.lastPathComponent).lineLimit(1).truncationMode(.middle)
                            }
                        }
                        Toggle("Use a new passphrase for this copy", isOn: $app.useNewBackupPassphrase)
                        if app.useNewBackupPassphrase {
                            SecureField("New backup passphrase", text: $app.backupPassphrase).textFieldStyle(.roundedBorder)
                            SecureField("Repeat new backup passphrase", text: $app.repeatBackupPassphrase).textFieldStyle(.roundedBorder)
                        }
                    }
                    Button(actionTitle) { app.start() }
                        .keyboardShortcut(.defaultAction).disabled(!app.canStart)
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

    private var actionTitle: String {
        if app.creating { return "Create and open" }
        switch app.mode {
        case .verify: return "Verify vault"
        case .backup: return "Create encrypted backup"
        default: return "Open workspace"
        }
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
