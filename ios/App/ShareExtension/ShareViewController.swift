import UIKit
import UniformTypeIdentifiers

final class ShareViewController: UIViewController {
    private var started = false

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        guard !started else { return }
        started = true
        let providers = (extensionContext?.inputItems as? [NSExtensionItem] ?? []).flatMap { $0.attachments ?? [] }
        Task { @MainActor in
            do {
                for type in [UTType.url, .plainText, .text] {
                    for provider in providers where provider.hasItemConformingToTypeIdentifier(type.identifier) {
                        guard let link = await loadLink(provider, type: type) else { continue }
                        try PendingShares.enqueue(link)
                        extensionContext?.completeRequest(returningItems: nil)
                        return
                    }
                }
                fail("This share did not include a web link.")
            } catch {
                fail("The link could not be saved on this device.")
            }
        }
    }

    private func loadLink(_ provider: NSItemProvider, type: UTType) async -> URL? {
        await withCheckedContinuation { continuation in
            provider.loadItem(forTypeIdentifier: type.identifier, options: nil) { item, _ in
                let text = (item as? URL)?.absoluteString ?? item as? String
                continuation.resume(returning: text.flatMap(PendingShares.link))
            }
        }
    }

    private func fail(_ message: String) {
        let alert = UIAlertController(title: message, message: nil, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Done", style: .default) { [weak self] _ in
            self?.extensionContext?.cancelRequest(withError: CocoaError(.userCancelled))
        })
        present(alert, animated: true)
    }
}
