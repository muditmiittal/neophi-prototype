import Capacitor
import UIKit

final class ShareBridgeViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(ShareInboxPlugin())
    }
}

@objc(ShareInboxPlugin)
final class ShareInboxPlugin: CAPPlugin, CAPBridgedPlugin, UIDocumentPickerDelegate {
    private var activeExport: (CAPPluginCall, URL)?

    let identifier = "ShareInboxPlugin"
    let jsName = "ShareInbox"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "exportFile", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "readClipboard", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "pending", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "acknowledge", returnType: CAPPluginReturnPromise)
    ]

    override func load() {
        NotificationCenter.default.addObserver(
            self, selector: #selector(becameActive), name: UIApplication.didBecomeActiveNotification, object: nil
        )
    }

    deinit { NotificationCenter.default.removeObserver(self) }

    @objc private func becameActive() { notifyListeners("sharePending", data: [:]) }

    @objc func exportFile(_ call: CAPPluginCall) {
        guard let name = call.getString("name"),
              name.range(of: #"^[\w.-]+$"#, options: .regularExpression) != nil,
              name != ".", name != "..", let text = call.getString("text") else {
            call.reject("Invalid export")
            return
        }
        DispatchQueue.main.async {
            guard self.activeExport == nil, let presenter = self.bridge?.viewController else {
                call.reject("Export picker unavailable")
                return
            }
            let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
            do {
                try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
                let file = directory.appendingPathComponent(name)
                try Data(text.utf8).write(to: file, options: [.atomic, .completeFileProtection])
                self.activeExport = (call, directory)
                let picker = UIDocumentPickerViewController(forExporting: [file], asCopy: true)
                picker.delegate = self
                presenter.present(picker, animated: true)
            } catch {
                try? FileManager.default.removeItem(at: directory)
                call.reject("Could not prepare the export")
            }
        }
    }

    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) { finishExport() }

    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) { finishExport() }

    private func finishExport() {
        guard let (call, directory) = activeExport else { return }
        activeExport = nil
        try? FileManager.default.removeItem(at: directory)
        call.resolve()
    }

    @objc func readClipboard(_ call: CAPPluginCall) {
        DispatchQueue.main.async { call.resolve(["text": UIPasteboard.general.string ?? ""]) }
    }

    @objc func pending(_ call: CAPPluginCall) {
        do {
            let items = try PendingShares.pending().map { ["id": $0.id, "url": $0.url, "createdAt": $0.createdAt ?? ""] }
            call.resolve(["items": items])
        } catch { call.reject("Could not read the shared links") }
    }

    @objc func acknowledge(_ call: CAPPluginCall) {
        do {
            try PendingShares.acknowledge(call.getArray("ids", String.self) ?? [])
            call.resolve()
        } catch { call.reject("Could not clear the share queue") }
    }
}
