# Foundation status

## Works

- The Inbox, bookmarks import, Today, projects and platform views from PR #14 are on the foundation branch. Bookmark imports use the existing Netscape HTML parser, preserve usable dates and deduplicate links without fetching them during the import.
- The library writes to IndexedDB first. The v1 localStorage migration runs once and preserves notes, IDs, projects and the Inbox's legacy triage rules. A stale tab cannot overwrite a more recent transaction. It can export its in-memory changes before reloading.
- The Android native app receives shared URLs and text through ACTION_SEND. The installed Android web app also has a web share target. iOS has an App Group-backed Share extension, which queues the link when the share is accepted and transfers it to the library when the app opens or returns to the foreground. Clipboard capture works on demand. Shares do not become notes.
- The preview fetcher reads Open Graph and JSON oEmbed, coalesces requests, times out, and caches metadata with a shorter retry window after failure. Native builds can use fixed HTTPS oEmbed providers even when the endpoint does not allow browser cross-origin reads. Direct Open Graph still depends on the source's CORS policy. A plain card appears when a preview is unavailable, when its image cannot load, or when a remote image needs a connection. The cache stores metadata and image URLs, while screenshot files stay local. Instagram and Facebook saves keep the link, user notes and any user screenshot. Official embeds load from the detail screen on request.
- Indexed local search covers titles, original and later notes, tags and URLs. Platform filters work without a query. Settings exports all save fields as JSON or CSV. JSON also includes the complete library state. CSV includes an exact serialized record alongside the spreadsheet columns.
- Settings restores a JSON export. The file is checked field by field and only ever adds: a save already in the library stays, and notes found only in the file are added under it. Words from a private save make the save that receives them private. Settings, the waitlist email and expired key frames are not restored. A save deleted after the export comes back.
- The displayed name comes from `app.config.json`. The neutral palette and shared theme tokens are in `src/styles/theme.css`. Native builds generate their display names from the same app config.

## Stubbed or limited

- Free is the default entitlement. Settings opens a Pro screen with no purchase action. The cloud adapter returns unavailable and the cloud-sync flag is off.
- There is no account, remote storage or cross-device transfer. The browser and each native installation start with independent libraries.
- Shares capture web links. For photos or screenshots, attach your own file in the app. WhatsApp message text can contain a link from any source. Platform detection uses the destination URL when the OS provides no sender metadata.
- Private saves skip preview fetching. A generic site's Open Graph can be blocked by CORS or a redirect. Some oEmbed providers only return HTML or may decline a request. The preview fetcher uses the plain card in those cases.
- No live Meta delivery or external billing was exercised.

## Build and device checks

Run `npm ci`, then `npm run typecheck`, `npm run lint`, `npm test`, and `npm run build`. To stage the web assets and synchronize both native projects, run `npm run mobile:sync`.

For Android, use JDK 21 and Android SDK 35 with Android Studio or run `./gradlew :app:assembleDebug` from `android/`. To check the real share sheet on a device, install a local debug build, share a page and a message with a URL to the app while it is closed and again while it is open, then check Inbox, restart and airplane mode. Test exporting through the Files picker.

For iOS, run `npm run mobile:sync` on macOS and open `ios/App/App.xcodeproj` in Xcode. Both targets need the same development team and the App Group entitlement. The prototype identifiers are `com.neophi.prototype`, `com.neophi.prototype.ShareExtension`, and `group.com.neophi.prototype`. Use identifiers registered to your team and update the entitlement and PendingShares constant together if they change. Install a signed development build. Share from Safari and from an app that supplies text, confirm the extension returns to the source app, and open the app to verify the link arrives once. Check the same flow with the app already running and the device offline. Test exports through the Files picker.

## Verified in this workspace

TypeScript, ESLint, 160 tests and the production web build passed. Chromium covered the 390, 768 and 1440 px layouts, online and offline sharing, clipboard paste, working preview and fallback behavior, indexed search, bookmarks import, both exports and the Pro placeholder. The Android debug build and lint passed, and the APK contains the share-target intent and offline web bundle. The iOS project parsed successfully with its extension embedded, and Capacitor synchronized its assets. Xcode compilation, device signing and physical share-sheet checks remain open.

## Next

Verify the actual Android and iOS share sheets on devices. Add a remote sync implementation with durable deletion records, conflict resolution and an account model. If previews need greater coverage, evaluate a first-party metadata service with publisher controls and a reviewed network boundary. Store subscription options and the billing rollout are documented separately. [Subscriptions](SUBSCRIPTIONS.md)
